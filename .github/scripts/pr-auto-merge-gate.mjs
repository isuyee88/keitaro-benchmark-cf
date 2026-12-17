#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyDeployGate } from "../../ops/scripts/dev/deploy-gate.mjs";

const DOCS_ONLY_RE = /^(docs\/|\.github\/(ISSUE_TEMPLATE|pull_request_template)|.*\.md$)/;
const ALWAYS_REQUIRED_JOBS = ["detect changes", "lint + typecheck", "ci summary gate"];
const CODE_BLOCKING_JOBS = [
  "unit (vitest)",
  "ops release-gate self-tests",
  "unit (qa receiver)",
  "cloudflare-ops + bundle",
];
const HOLD_LABELS = new Set(["do-not-merge", "hold"]);

export function isDocsOnlyFiles(files) {
  if (!Array.isArray(files) || files.length === 0) return false;
  return files.every((f) => DOCS_ONLY_RE.test(String(f?.filename ?? f ?? "")));
}

export function evaluateAutoMerge({ workflowRun, jobs, pr, prFiles, repoFullName }) {
  if (!workflowRun || workflowRun.event !== "pull_request") {
    return { allow: false, skip: true, reason: "not a pull_request workflow_run" };
  }
  if (!pr || pr.state !== "open") {
    return { allow: false, skip: true, reason: "no open PR found for workflow_run" };
  }
  if (pr.draft) {
    return { allow: false, skip: true, reason: `PR #${pr.number} is draft` };
  }
  if (pr.base?.ref !== "main") {
    return { allow: false, skip: true, reason: `PR #${pr.number} base is ${pr.base?.ref}, not main` };
  }
  if (pr.head?.repo?.full_name !== repoFullName) {
    return { allow: false, skip: true, reason: `PR #${pr.number} is from fork (${pr.head?.repo?.full_name})` };
  }
  if (pr.head?.sha !== workflowRun.head_sha) {
    return { allow: false, skip: true, reason: `stale CI run (${workflowRun.head_sha} != ${pr.head?.sha})` };
  }
  const labels = (pr.labels ?? []).map((l) => String(l?.name ?? l ?? "").toLowerCase());
  const holdLabel = labels.find((l) => HOLD_LABELS.has(l));
  if (holdLabel) {
    return { allow: false, skip: true, reason: `PR #${pr.number} has hold label '${holdLabel}'` };
  }

  const jobMap = new Map((jobs ?? []).map((j) => [j.name, j]));
  const badJobs = (jobs ?? [])
    .filter((j) => j.conclusion === "failure" || j.conclusion === "cancelled")
    .map((j) => j.name);
  const gateCheck = classifyDeployGate(badJobs);
  if (gateCheck.blocking.length > 0 || gateCheck.unknown.length > 0) {
    return {
      allow: false,
      skip: false,
      reason: `blocking/unknown failed or cancelled jobs: ${[...gateCheck.blocking, ...gateCheck.unknown].join(", ")}`,
    };
  }

  for (const name of ALWAYS_REQUIRED_JOBS) {
    const job = jobMap.get(name);
    if (!job || job.conclusion !== "success") {
      return {
        allow: false,
        skip: false,
        reason: `false-success guard: required job '${name}' conclusion is '${job?.conclusion ?? "missing"}'`,
      };
    }
  }

  const docsOnly = isDocsOnlyFiles(prFiles);
  for (const name of CODE_BLOCKING_JOBS) {
    const job = jobMap.get(name);
    const conclusion = job?.conclusion ?? "missing";
    if (conclusion === "success") continue;
    if (conclusion === "skipped" && docsOnly) continue;
    return {
      allow: false,
      skip: false,
      reason: `false-success guard: blocking job '${name}' is '${conclusion}' (docsOnly=${docsOnly})`,
    };
  }

  return {
    allow: true,
    skip: false,
    reason: `verified all blocking gates passed (non-blocking allowed: ${gateCheck.allowed.join(", ") || "none"})`,
  };
}

export function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--payload-file" || token === "--jobs-file" || token === "--pr-file" || token === "--files-file") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`Missing value for ${token}`);
      }
      args[token] = value;
      i += 1;
    }
  }
  return args;
}

export function loadCliInput(argv = process.argv.slice(2), env = process.env) {
  const args = parseCliArgs(argv);
  if (args["--payload-file"]) {
    return JSON.parse(readFileSync(args["--payload-file"], "utf8"));
  }
  if (args["--jobs-file"] || args["--pr-file"] || args["--files-file"]) {
    if (!args["--jobs-file"] || !args["--pr-file"] || !args["--files-file"]) {
      throw new Error("File mode requires --jobs-file, --pr-file, and --files-file together");
    }
    return {
      workflowRun: {
        event: env.WORKFLOW_EVENT || "pull_request",
        head_sha: env.HEAD_SHA,
        conclusion: env.RUN_CONCLUSION,
      },
      jobs: JSON.parse(readFileSync(args["--jobs-file"], "utf8")),
      pr: JSON.parse(readFileSync(args["--pr-file"], "utf8")),
      prFiles: JSON.parse(readFileSync(args["--files-file"], "utf8")),
      repoFullName: env.REPO,
    };
  }
  return JSON.parse(readFileSync(0, "utf8"));
}

function runCli() {
  const input = loadCliInput();
  const result = evaluateAutoMerge(input);
  console.log(JSON.stringify(result));
  if (!result.allow && !result.skip) process.exitCode = 1;
}

const invoked = process.argv[1] ? realpathSync(resolve(process.argv[1])) : "";
const self = realpathSync(fileURLToPath(import.meta.url));
if (invoked === self) runCli();
