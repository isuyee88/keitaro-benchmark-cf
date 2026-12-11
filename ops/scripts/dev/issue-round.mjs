#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { appendEvent, listEvents, repoRoot } from "./agent-inbox.mjs";
import { classifyChecks, requiredReady } from "./delivery-gates.mjs";

const defaultRepo = "isuyee88/keitaro-benchmark-cf";
const shaPattern = /^[a-f0-9]{40}$/i;
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const failures = new Set(["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE"]);
const nonempty = (value) => typeof value === "string" && value.trim().length > 0;

function validateState(state) {
  if (
    state?.schema !== 1 ||
    !Array.isArray(state.tasks) ||
    state.tasks.some((task) => !nonempty(task?.id)) ||
    new Set(state.tasks.map((task) => task.id)).size !== state.tasks.length
  ) {
    throw new Error("Expected a schema 1 round state with unique task IDs");
  }
}

function timeOf(event) {
  return Date.parse(event?.updatedAt ?? event?.at ?? "") || 0;
}

function isNewer(event, previous) {
  return !previous || timeOf(event) > timeOf(previous);
}

function validReceipt(event) {
  return (
    shaPattern.test(event.mergeSha) &&
    event.tag === `gh-${event.mergeSha}` &&
    uuidPattern.test(event.version) &&
    uuidPattern.test(event.deploymentId) &&
    uuidPattern.test(event.releaseId) &&
    ["strict", "bypass"].includes(event.evidenceMode) &&
    typeof event.active === "boolean" &&
    typeof event.health === "boolean" &&
    event.activePercentage === 100 &&
    nonempty(event.scope) &&
    validDeploymentSamples(event.samples) &&
    !(event.evidenceMode === "bypass" && event.strictReaderFloor !== false)
  );
}

function validDeploymentSamples(samples) {
  return (
    samples &&
    ["health", "deployment", "version"].every((key) => Number.isSafeInteger(samples[key]) && samples[key] > 0)
  );
}

function validDeploymentObservation(event) {
  return (
    shaPattern.test(event.baseline) &&
    Number.isSafeInteger(event.runId) &&
    event.runId > 0 &&
    Number.isSafeInteger(event.attempt) &&
    event.attempt > 0 &&
    event.originalConclusion === "failure" &&
    uuidPattern.test(event.version) &&
    uuidPattern.test(event.deploymentId) &&
    uuidPattern.test(event.releaseId) &&
    ["strict", "bypass"].includes(event.evidenceMode) &&
    event.tag === `gh-${event.baseline}` &&
    event.active === true &&
    event.activePercentage === 100 &&
    event.health === true &&
    nonempty(event.scope) &&
    validDeploymentSamples(event.samples) &&
    event.ok === true &&
    typeof event.strictReaderFloor === "boolean" &&
    !(event.evidenceMode === "bypass" && event.strictReaderFloor) &&
    nonempty(event.businessAcceptance)
  );
}

function validBusiness(event) {
  const samples = event.samples;
  const validDate =
    /^\d{4}-\d{2}-\d{2}$/.test(event.date) &&
    Number.isFinite(Date.parse(event.date)) &&
    new Date(event.date).toISOString().slice(0, 10) === event.date;
  return (
    nonempty(event.taskId) &&
    shaPattern.test(event.baseline) &&
    typeof event.ok === "boolean" &&
    validDate &&
    nonempty(event.observation) &&
    samples &&
    typeof samples === "object" &&
    !Array.isArray(samples) &&
    ["cold", "warm"].every(
      (group) =>
        Number.isSafeInteger(samples[group]) &&
        (samples[group] > 0 || (samples[group] === 0 && nonempty(event.groupingReasons?.[group]))),
    ) &&
    Object.values(samples).every((count) => Number.isSafeInteger(count) && count >= 0) &&
    ["cold", "warm"].some((group) => samples[group] > 0)
  );
}

function newerJob(row, prior) {
  return (
    !prior ||
    row.attempt > (prior.attempt ?? 0) ||
    (row.attempt === prior.attempt &&
      (isNewer(row, prior) || (timeOf(row) === timeOf(prior) && nonempty(row.conclusion) && !prior.completed)))
  );
}

function recordRun(runs, history, event) {
  const { sha, workflow, runId, attempt, kind } = event;
  if (
    !shaPattern.test(sha) ||
    !nonempty(workflow) ||
    !Number.isSafeInteger(runId) ||
    runId < 1 ||
    !Number.isSafeInteger(attempt) ||
    attempt < 1
  )
    return false;
  const key = JSON.stringify([sha, workflow]);
  const historyKey = JSON.stringify([sha, workflow, runId, attempt]);
  const current = runs[key];
  const previous = history[historyKey] ?? (current?.runId === runId ? current : null);
  const sameAttempt = previous?.runId === runId && previous.attempt === attempt;
  const inherited = previous && previous.attempt < attempt ? previous.jobs : {};
  const run = sameAttempt ? previous : { sha, workflow, kind, runId, attempt, jobs: inherited };
  const jobs = { ...run.jobs };
  for (const job of Array.isArray(event.jobs) ? event.jobs : []) {
    if (!nonempty(job?.name)) continue;
    const jobKey = JSON.stringify(job.name);
    const row = {
      name: job.name,
      conclusion: job.conclusion ?? job.status ?? "",
      at: job.updatedAt ?? event.updatedAt ?? event.at,
      attempt,
    };
    const priorJob = jobs[jobKey];
    if (newerJob({ ...row, conclusion: job.conclusion ?? "" }, priorJob)) {
      jobs[jobKey] = { ...row, completed: nonempty(job.conclusion) };
    }
  }
  const summary =
    nonempty(event.conclusion) && isNewer(event, run.summary)
      ? { conclusion: event.conclusion, at: event.updatedAt ?? event.at }
      : run.summary;
  const next = { ...run, jobs, summary: summary ?? null };
  history[historyKey] = next;
  if (!current || runId > current.runId || (runId === current.runId && attempt >= current.attempt)) {
    runs[key] = next;
  } else if (current.runId === runId) {
    // A partial rerun can arrive before the untouched jobs from its earlier attempt.
    const inheritedJobs = { ...current.jobs };
    for (const [jobKey, row] of Object.entries(next.jobs)) {
      const currentJob = inheritedJobs[jobKey];
      if (newerJob(row, currentJob)) inheritedJobs[jobKey] = row;
    }
    runs[key] = { ...current, jobs: inheritedJobs };
    history[JSON.stringify([sha, workflow, current.runId, current.attempt])] = runs[key];
  }
  return true;
}

function validLocal(event) {
  if (event.status == null) return typeof event.ok === "boolean";
  return (
    (event.status === "passed" && event.ok === true) ||
    (event.status === "failed" && event.ok === false) ||
    (["interrupted", "unknown"].includes(event.status) && event.ok === null)
  );
}

function taskPr(prs, task) {
  const observed = prs?.[task.pr];
  if (!shaPattern.test(task.headSha)) return null;
  if (observed?.authorHeadSha === task.headSha || observed?.headSha === task.headSha) {
    return { ...observed, authorHeadSha: task.headSha };
  }
  return { headSha: task.headSha, authorHeadSha: task.headSha, action: "snapshot" };
}

/** Keep observations separate from the coordinator's authored tasks and historical records. */
export function reduceRound(state, events) {
  validateState(state);
  const repo = state.repo ?? defaultRepo;
  const prior = state.observations ?? {};
  const prs = { ...prior.prs };
  for (const task of state.tasks.filter((row) => row.pr)) {
    const anchored = taskPr(prs, task);
    if (anchored) prs[task.pr] = anchored;
    else delete prs[task.pr];
  }
  const runs = { ...prior.runs };
  const runHistory = { ...prior.runHistory };
  const rejectedEvidence = { ...prior.rejectedEvidence };
  const validated = (records, kind, validate) =>
    Object.fromEntries(
      Object.entries(records ?? {}).filter(([key, value]) => {
        if (validate(value)) return true;
        rejectedEvidence[JSON.stringify([kind, key])] = {
          ...value,
          rejection: "Evidence schema invalid; independent verification pending",
        };
        return false;
      }),
    );
  const receipts = validated(prior.receipts, "release-receipt", validReceipt);
  const business = validated(prior.business, "business-evidence", validBusiness);
  const deploymentObservations = validated(
    prior.deploymentObservations,
    "deployment-observation",
    validDeploymentObservation,
  );
  const local = { ...prior.local };
  const processed = new Set(state.processed ?? []);
  const taskIds = new Set(state.tasks.map((task) => task.id));
  const prNumbers = new Set(state.tasks.map((task) => Number(task.pr)).filter(Boolean));
  const ordered = [...events].filter(Boolean).sort((a, b) => timeOf(a) - timeOf(b));

  let progressed;
  do {
    progressed = false;
    for (const event of ordered) {
      const key = event.delivery ? `github:${event.delivery}` : event.id == null ? null : String(event.id);
      if (!key || processed.has(key) || !timeOf(event)) continue;
      const taskId = event.taskId ?? event.stage;
      const headSha = event.headSha ?? event.sha;
      const pr = Number(event.pr);
      if (event.source === "local") {
        const task = state.tasks.find((row) => row.id === taskId);
        if (
          !task ||
          !validLocal(event) ||
          event.project !== (state.project ?? "track") ||
          (event.repo != null && event.repo !== repo) ||
          (task.pr && Number(event.pr) !== Number(task.pr)) ||
          ((task.pr || task.headSha) && !shaPattern.test(headSha))
        )
          continue;
        const check = event.stage ?? event.kind;
        if (!nonempty(check)) continue;
        const localKey = JSON.stringify([taskId, headSha ?? null, check]);
        const previous = local[localKey];
        const interrupted = ["interrupted", "unknown"].includes(event.status);
        const assertion =
          interrupted || !isNewer(event, previous?.assertion)
            ? previous?.assertion
            : {
                ok: event.ok,
                at: event.updatedAt ?? event.at,
                summary: [event.summary, event.ok ? null : event.error].filter(nonempty).join(" · "),
              };
        if (isNewer(event, previous)) {
          local[localKey] = {
            taskId,
            headSha: headSha ?? null,
            check,
            assertion: assertion ?? null,
            status: ["interrupted", "unknown"].includes(event.status)
              ? "interrupted"
              : (event.status ?? (event.ok ? "passed" : "failed")),
            ok: ["interrupted", "unknown"].includes(event.status) ? null : event.ok,
            summary: [
              event.summary,
              ["interrupted", "unknown"].includes(event.status) ? null : event.ok ? null : event.error,
            ]
              .filter(nonempty)
              .join(" · "),
            at: event.updatedAt ?? event.at,
          };
        } else if (assertion !== previous?.assertion) {
          local[localKey] = { ...previous, assertion };
        }
      } else if (event.repo !== repo) {
        continue;
      } else if (event.kind === "pull_request" && prNumbers.has(pr) && shaPattern.test(headSha)) {
        if (!["opened", "reopened", "synchronize", "closed"].includes(event.action)) continue;
        const taskHead = state.tasks.find((task) => Number(task.pr) === pr && shaPattern.test(task.headSha))?.headSha;
        const previous = prs[pr];
        if (!previous) continue;
        const advances = event.previousHeadSha === previous.headSha;
        const sameHead = headSha === previous.headSha;
        const fillsMergeSha =
          previous?.merged === true &&
          !previous.mergeSha &&
          headSha === previous.headSha &&
          event.merged === true &&
          shaPattern.test(event.mergeSha);
        const conflicts =
          sameHead &&
          timeOf(event) === timeOf(previous) &&
          previous.merged !== true &&
          event.merged !== true &&
          ((previous.action === "closed" && event.action === "reopened") ||
            (previous.action === "reopened" && event.action === "closed") ||
            previous.action === "conflict");
        if (conflicts) {
          prs[pr] = { ...previous, action: "conflict", merged: null, mergeSha: null };
        } else if (
          fillsMergeSha ||
          (previous.merged !== true &&
            ((sameHead &&
              (isNewer(event, previous) || (timeOf(event) === timeOf(previous) && event.action === "closed"))) ||
              (!sameHead && advances && timeOf(event) >= timeOf(previous))))
        ) {
          const merged = event.action === "closed" ? (event.merged ?? null) : null;
          prs[pr] = {
            headSha,
            authorHeadSha: taskHead,
            action: event.action,
            merged,
            mergeSha: merged === true && shaPattern.test(event.mergeSha) ? event.mergeSha : null,
            at: event.updatedAt ?? event.at,
          };
        } else if (!sameHead) continue;
      } else if (["ci", "deploy", "workflow_run", "workflow_job"].includes(event.kind)) {
        if (!recordRun(runs, runHistory, event)) continue;
      } else if (event.source === "round-evidence" && event.kind === "release-receipt" && validReceipt(event)) {
        if (isNewer(event, receipts[event.mergeSha])) receipts[event.mergeSha] = { ...event };
      } else if (
        event.source === "round-evidence" &&
        event.kind === "deployment-observation" &&
        validDeploymentObservation(event)
      ) {
        const key = JSON.stringify([event.baseline, event.runId, event.attempt]);
        if (isNewer(event, deploymentObservations[key])) deploymentObservations[key] = { ...event };
      } else if (
        event.source === "round-evidence" &&
        event.kind === "business-evidence" &&
        taskIds.has(event.taskId) &&
        validBusiness(event)
      ) {
        const key = JSON.stringify([taskId, event.baseline]);
        if (isNewer(event, business[key])) business[key] = { ...event };
      } else {
        continue;
      }
      processed.add(key);
      progressed = true;
    }
  } while (progressed);
  return {
    ...state,
    processed: [...processed].sort(),
    observations: { prs, runs, runHistory, receipts, business, deploymentObservations, rejectedEvidence, local },
  };
}

const line = (value) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();

function taskSummary(state, task) {
  const observations = state.observations ?? {};
  const pr = taskPr(observations.prs, task);
  const head = pr?.headSha ?? task.headSha;
  const merge = pr?.mergeSha;
  const checks = Object.values(observations.local ?? {}).filter(
    (row) => row.taskId === task.id && row.headSha === (head ?? null),
  );
  const receipt = observations.receipts?.[merge];
  const acceptance = observations.business?.[JSON.stringify([task.id, merge ?? head ?? state.baseline])];
  const details = [];
  let failed =
    task.status === "failed" || checks.some((check) => check.assertion?.ok === false || check.status === "failed");
  for (const check of checks) {
    const status = check.status === "interrupted" ? "interrupted/unknown" : check.status;
    details.push(`local ${status} · ${line(check.check)}${check.summary ? ` · ${line(check.summary)}` : ""}`);
    if (check.status === "interrupted" && check.assertion?.ok === false) {
      details.push(`prior local failure retained · ${line(check.assertion.summary)}`);
    }
  }
  if (task.pr) {
    const status =
      !pr || pr.action === "snapshot"
        ? "PR evidence pending"
        : pr.action === "conflict"
          ? "PR state conflict, reconciliation pending"
          : pr.merged
            ? "merged"
            : pr.action !== "closed"
              ? "open"
              : pr.merged === false
                ? "closed without merge"
                : "closed, merge unknown";
    details.push(`PR #${task.pr} ${status}${head ? ` · head ${head}` : ""}${merge ? ` · merge ${merge}` : ""}`);
    failed ||= (pr?.action === "closed" && pr.merged === false) || pr?.action === "conflict";
  }
  const runs = Object.values(observations.runs ?? {}).sort((a, b) => a.workflow.localeCompare(b.workflow));
  for (const run of runs) {
    const deployment = run.kind === "deploy" || run.workflow.toLowerCase() === "deploy";
    if (run.sha !== (deployment ? merge : head)) continue;
    const jobs = classifyChecks(Object.values(run.jobs)).rows;
    const bad = jobs.filter((job) => failures.has(job.conclusion));
    failed ||= bad.length > 0 || failures.has(run.summary?.conclusion.toUpperCase());
    const checks = deployment ? "" : requiredReady(jobs) ? " · required checks passed" : " · checks incomplete";
    details.push(
      `${line(run.workflow)} run ${run.runId} attempt ${run.attempt}${run.summary ? ` · workflow ${line(run.summary.conclusion)}` : ""}${checks}`,
    );
    for (const job of bad) details.push(`${line(job.name)} · ${job.conclusion} · ${job.gate ?? "unmapped"}`);
  }
  if (pr?.merged) {
    const rechecks = Object.values(observations.deploymentObservations ?? {})
      .filter((observation) => observation.baseline === merge)
      .sort((a, b) => a.runId - b.runId);
    for (const recheck of rechecks) {
      const original = Object.values(observations.runHistory ?? {}).some(
        (run) =>
          run.sha === merge &&
          run.runId === recheck.runId &&
          run.attempt === recheck.attempt &&
          (run.kind === "deploy" || run.workflow.toLowerCase() === "deploy") &&
          run.summary?.conclusion?.toLowerCase() === recheck.originalConclusion,
      );
      details.push(
        `${original ? "original workflow failure retained" : "original workflow failure not linked"} · readonly_reverified · imported, independent verification pending · run ${recheck.runId} attempt ${recheck.attempt} · ${recheck.evidenceMode} · active ${line(recheck.version)} at ${recheck.activePercentage}% · health ok · ${line(recheck.tag)} · release ${line(recheck.releaseId)} · ${line(recheck.at)}`,
      );
      if (recheck.evidenceMode === "bypass" || !recheck.strictReaderFloor) {
        details.push("strict reader floor not verified");
      }
    }
    const deployed = receipt?.active && receipt.health;
    details.push(
      deployed
        ? `deployment evidence imported · independent verification pending · ${receipt.evidenceMode} · version ${line(receipt.version)} · release ${line(receipt.releaseId)}`
        : "deployment evidence pending",
    );
    failed ||= Boolean(receipt && !deployed);
  }
  if (task.pr || acceptance)
    details.push(
      acceptance
        ? `business evidence imported · reported ${acceptance.ok ? "passed" : "failed"} · independent verification pending`
        : "business evidence pending",
    );
  failed ||= acceptance?.ok === false;
  const status = task.status;
  return { task, status, details, failed };
}

export function renderRound(state) {
  validateState(state);
  const rows = state.tasks.map((task) => taskSummary(state, task));
  const categories = new Map();
  for (const row of rows.filter((row) => !row.failed)) {
    const category = line(row.task.category) || "Other";
    categories.set(category, [...(categories.get(category) ?? []), row]);
  }
  const result = [`# Issue round ${line(state.round)} TODO`, ""];
  const sections = [["Failures", rows.filter((row) => row.failed)], ...categories];
  for (const [title, items] of sections) {
    if (!items.length) continue;
    result.push(`## ${title}`, "");
    for (const { task, status, details } of items) {
      result.push(
        `- **${line(task.id)}** · ${line(status) || "todo"}${task.issue ? ` · #${line(task.issue)}` : ""} · ${line(task.summary)}`,
      );
      for (const detail of details) result.push(`  - ${detail}`);
    }
    result.push("");
  }
  return result.join("\n");
}

function paths(root) {
  const directory = join(root, ".gstack", "issue-round");
  return {
    state: join(directory, "round-state.json"),
    lock: join(directory, "apply.lock"),
    todo: join(directory, "TODO.md"),
  };
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

function writeAtomic(file, content) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, content, { encoding: "utf8", flag: "wx" });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function applyRound({ root = repoRoot(), evidence, optional = false } = {}) {
  const files = paths(root);
  if (optional && !existsSync(files.state)) return null;
  try {
    mkdirSync(files.lock);
  } catch (error) {
    if (error.code === "EEXIST") {
      throw new Error(`Round writer lock already exists: ${files.lock}`, { cause: error });
    }
    throw error;
  }
  try {
    const state = readJson(files.state);
    validateState(state);
    if (evidence) {
      const valid =
        evidence.kind === "release-receipt"
          ? validReceipt(evidence)
          : evidence.kind === "deployment-observation"
            ? validDeploymentObservation(evidence)
            : evidence.kind === "business-evidence" &&
              validBusiness(evidence) &&
              state.tasks.some((task) => task.id === evidence.taskId);
      if (!nonempty(evidence.id) || !timeOf(evidence) || evidence.repo !== (state.repo ?? defaultRepo) || !valid) {
        throw new Error("Invalid round evidence");
      }
      appendEvent({ ...evidence, source: "round-evidence", delivery: null }, root);
    }
    const next = reduceRound(state, listEvents(root));
    const report = renderRound(next);
    writeAtomic(files.state, JSON.stringify(next, null, 2) + "\n");
    writeAtomic(files.todo, report);
    return report;
  } finally {
    rmdirSync(files.lock);
  }
}

function main(args) {
  const [command, ...options] = args;
  const evidence = options.length === 2 && options[0] === "--evidence" ? options[1] : null;
  const root = repoRoot();
  if (command === "report" && !options.length) return renderRound(readJson(paths(root).state));
  if (command === "apply" && (!options.length || evidence)) {
    return applyRound({ root, evidence: evidence ? readJson(resolve(evidence)) : undefined });
  }
  throw new Error("Usage: node ops/scripts/dev/issue-round.mjs <apply [--evidence file.json]|report>");
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  try {
    process.stdout.write(main(process.argv.slice(2)));
  } catch (error) {
    console.error(`[issue-round] ${error.message}`);
    process.exitCode = 1;
  }
}
