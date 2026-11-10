#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { localStatusPasses, baseIsIncluded } from "../dev/preflight-evidence.mjs";
const COMPARE_QUERY = "{status: .status, merge_base_commit: {sha: .merge_base_commit.sha}}";

function diagnostic(value, env) {
  let message = String(value ?? "");
  for (const key of ["GH_TOKEN", "GITHUB_TOKEN"]) {
    if (env[key]) message = message.replaceAll(env[key], "[REDACTED]");
  }
  return message
    .replace(/github_pat_[A-Za-z0-9_]+|gh[pousr]_[A-Za-z0-9]+/g, "[REDACTED]")
    .replace(/Authorization:[^\r\n]*/gi, "Authorization: [REDACTED]")
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .slice(0, 1000)
    .trim();
}

function apiJson(invoke, args, endpoint, env) {
  const response = invoke("gh", args, { encoding: "utf8" });
  if (response.status !== 0) {
    const detail = response.error
      ? [response.error.code, response.error.message].filter(Boolean).join(" ")
      : response.stderr;
    throw new Error(
      `Unable to read PR verification data for ${endpoint} (exit ${response.status}): ${diagnostic(detail, env)}`,
    );
  }
  try {
    return JSON.parse(response.stdout);
  } catch {
    throw new Error(`Invalid JSON PR verification data for ${endpoint}.`);
  }
}

export async function verifyLocalPreflight({
  env = process.env,
  invoke = spawnSync,
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
} = {}) {
  const head = env.PREFLIGHT_SHA;
  const repo = env.GITHUB_REPOSITORY;
  const base = env.PREFLIGHT_BASE_SHA;
  if (
    !/^[0-9a-f]{40}$/.test(head ?? "") ||
    !/^[0-9a-f]{40}$/.test(base ?? "") ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo ?? "")
  ) {
    throw new Error("Expected exact PREFLIGHT_SHA, PREFLIGHT_BASE_SHA and GITHUB_REPOSITORY.");
  }
  const compareEndpoint = `repos/${repo}/compare/${base}...${head}`;
  const compare = apiJson(
    invoke,
    ["api", "--method", "GET", compareEndpoint, "--jq", COMPARE_QUERY],
    compareEndpoint,
    env,
  );
  if (!baseIsIncluded(compare, base))
    throw new Error("PR branch is behind its base; merge or rebase main, rerun local preflight and publish evidence.");
  const statusEndpoint = `repos/${repo}/commits/${head}/status`;
  let passed = false;
  for (let attempt = 0; attempt < 19; attempt++) {
    const response = apiJson(invoke, ["api", "--method", "GET", statusEndpoint], statusEndpoint, env);
    if (localStatusPasses(response, head)) {
      passed = true;
      break;
    }
    if (attempt < 18) await sleep(5000);
  }
  if (!passed)
    throw new Error(`Missing successful local/preflight status for ${head}. Run local preflight, then --publish.`);
  return `PASS local/preflight for ${head}; lint/typecheck/unit/script/Codex checks are not rerun on GitHub.`;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  verifyLocalPreflight()
    .then((message) => console.log(message))
    .catch((error) => {
      console.error(error instanceof Error ? error.message : "PR verification failed.");
      process.exitCode = 1;
    });
}
