#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { appendEvent, listEvents, repoRoot } from "./agent-inbox.mjs";
import { classifyChecks, requiredReady } from "./delivery-gates.mjs";

const defaultRepo = "isuyee88/keitaro-benchmark-cf";
const shaPattern = /^[a-f0-9]{40}$/i;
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
    nonempty(event.version) &&
    nonempty(event.releaseId) &&
    ["strict", "bypass"].includes(event.evidenceMode) &&
    typeof event.active === "boolean" &&
    typeof event.health === "boolean"
  );
}

function validDeploymentObservation(event) {
  return (
    shaPattern.test(event.baseline) &&
    Number.isSafeInteger(event.runId) &&
    event.runId > 0 &&
    event.originalConclusion === "failure" &&
    nonempty(event.version) &&
    nonempty(event.deploymentId) &&
    nonempty(event.releaseId) &&
    ["strict", "bypass"].includes(event.evidenceMode) &&
    event.tag === `gh-${event.baseline}` &&
    event.active === true &&
    event.activePercentage === 100 &&
    event.health === true &&
    nonempty(event.scope) &&
    event.samples &&
    ["health", "deployment", "version"].every(
      (key) => Number.isSafeInteger(event.samples[key]) && event.samples[key] > 0,
    ) &&
    event.ok === true &&
    typeof event.strictReaderFloor === "boolean" &&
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
    Object.keys(samples).every(nonempty) &&
    Object.keys(samples).length > 0 &&
    Object.values(samples).every((count) => Number.isSafeInteger(count) && count > 0)
  );
}

function recordRun(runs, event) {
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
  const previous = runs[key];
  if (previous && (runId < previous.runId || (runId === previous.runId && attempt < previous.attempt))) {
    return true;
  }
  const sameAttempt = previous?.runId === runId && previous.attempt === attempt;
  const run = sameAttempt ? previous : { sha, workflow, kind, runId, attempt, jobs: {} };
  const jobs = { ...run.jobs };
  for (const job of Array.isArray(event.jobs) ? event.jobs : []) {
    if (!nonempty(job?.name)) continue;
    const jobKey = JSON.stringify(job.name);
    const row = {
      name: job.name,
      conclusion: job.conclusion ?? job.status ?? "",
      at: job.updatedAt ?? event.updatedAt ?? event.at,
    };
    const priorJob = jobs[jobKey];
    if (isNewer(row, priorJob) || (timeOf(row) === timeOf(priorJob) && job.conclusion && !priorJob?.completed)) {
      jobs[jobKey] = { ...row, completed: nonempty(job.conclusion) };
    }
  }
  const summary =
    nonempty(event.conclusion) && isNewer(event, run.summary)
      ? { conclusion: event.conclusion, at: event.updatedAt ?? event.at }
      : run.summary;
  runs[key] = { ...run, jobs, summary: summary ?? null };
  return true;
}

/** Keep observations separate from the coordinator's authored tasks and historical records. */
export function reduceRound(state, events) {
  validateState(state);
  const repo = state.repo ?? defaultRepo;
  const prior = state.observations ?? {};
  const prs = { ...prior.prs };
  const runs = { ...prior.runs };
  const receipts = { ...prior.receipts };
  const business = { ...prior.business };
  const deploymentObservations = { ...prior.deploymentObservations };
  const local = { ...prior.local };
  const processed = new Set(state.processed ?? []);
  const taskIds = new Set(state.tasks.map((task) => task.id));
  const prNumbers = new Set(state.tasks.map((task) => Number(task.pr)).filter(Boolean));
  const ordered = [...events].filter(Boolean).sort((a, b) => timeOf(a) - timeOf(b));

  for (const event of ordered) {
    const key = event.delivery ? `github:${event.delivery}` : event.id == null ? null : String(event.id);
    if (!key || processed.has(key)) continue;
    const taskId = event.taskId ?? event.stage;
    const headSha = event.headSha ?? event.sha;
    const pr = Number(event.pr);
    if (
      event.source === "local" &&
      taskIds.has(taskId) &&
      (typeof event.ok === "boolean" || ["interrupted", "unknown"].includes(event.status))
    ) {
      const key = JSON.stringify([taskId, headSha ?? null]);
      if (isNewer(event, local[key])) {
        local[key] = {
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
      }
    } else if (event.repo !== repo) {
      continue;
    } else if (event.kind === "pull_request" && prNumbers.has(pr) && shaPattern.test(headSha)) {
      if (!["opened", "reopened", "synchronize", "closed"].includes(event.action)) continue;
      const previous = prs[pr];
      const sameTime = previous && timeOf(event) === timeOf(previous);
      const advances =
        sameTime &&
        (event.previousHeadSha === previous.headSha ||
          (headSha === previous.headSha && ["closed", "reopened"].includes(event.action)));
      const fillsMergeSha =
        previous?.merged === true &&
        !previous.mergeSha &&
        headSha === previous.headSha &&
        event.merged === true &&
        shaPattern.test(event.mergeSha);
      if (fillsMergeSha || (previous?.merged !== true && (isNewer(event, previous) || advances))) {
        const merged = event.action === "closed" ? (event.merged ?? null) : null;
        prs[pr] = {
          headSha,
          action: event.action,
          merged,
          mergeSha: merged === true && shaPattern.test(event.mergeSha) ? event.mergeSha : null,
          at: event.updatedAt ?? event.at,
        };
      }
    } else if (["ci", "deploy", "workflow_run", "workflow_job"].includes(event.kind)) {
      if (!recordRun(runs, event)) continue;
    } else if (event.source === "round-evidence" && event.kind === "release-receipt" && validReceipt(event)) {
      if (isNewer(event, receipts[event.mergeSha])) receipts[event.mergeSha] = { ...event };
    } else if (
      event.source === "round-evidence" &&
      event.kind === "deployment-observation" &&
      validDeploymentObservation(event)
    ) {
      const key = JSON.stringify([event.baseline, event.runId]);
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
  }
  return {
    ...state,
    processed: [...processed].sort(),
    observations: { prs, runs, receipts, business, deploymentObservations, local },
  };
}

const line = (value) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();

function taskSummary(state, task) {
  const observations = state.observations ?? {};
  const pr = observations.prs?.[task.pr];
  const head = pr?.headSha ?? task.headSha;
  const merge = pr?.mergeSha;
  const check = observations.local?.[JSON.stringify([task.id, head ?? null])];
  const receipt = observations.receipts?.[merge];
  const acceptance = observations.business?.[JSON.stringify([task.id, merge ?? head ?? state.baseline])];
  const details = [];
  let failed = check ? check.status === "failed" : task.status === "failed";
  if (check) {
    const status = check.status === "interrupted" ? "interrupted/unknown" : check.status;
    details.push(`local ${status}${check.summary ? ` · ${line(check.summary)}` : ""}`);
  }
  if (task.pr) {
    const status = !pr
      ? "PR evidence pending"
      : pr.merged
        ? "merged"
        : pr.action !== "closed"
          ? "open"
          : pr.merged === false
            ? "closed without merge"
            : "closed, merge unknown";
    details.push(`PR #${task.pr} ${status}${head ? ` · head ${head}` : ""}${merge ? ` · merge ${merge}` : ""}`);
    failed ||= pr?.action === "closed" && pr.merged === false;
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
      details.push(
        `original workflow failure retained · readonly_reverified · run ${recheck.runId} · ${recheck.evidenceMode} · active ${line(recheck.version)} at ${recheck.activePercentage}% · health ok · ${line(recheck.tag)} · release ${line(recheck.releaseId)} · ${line(recheck.at)}`,
      );
      if (recheck.evidenceMode === "bypass" || !recheck.strictReaderFloor) {
        details.push("strict reader floor not verified");
      }
    }
    const deployed = receipt?.active && receipt.health;
    details.push(
      deployed
        ? `deployment verified · ${receipt.evidenceMode} · version ${line(receipt.version)} · release ${line(receipt.releaseId)}`
        : "deployment evidence pending",
    );
    failed ||= Boolean(receipt && !deployed);
  }
  if (task.pr || acceptance)
    details.push(acceptance ? `business ${acceptance.ok ? "verified" : "failed"}` : "business evidence pending");
  failed ||= acceptance?.ok === false;
  const status = task.status === "failed" && check?.ok ? "local recovered" : task.status;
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
