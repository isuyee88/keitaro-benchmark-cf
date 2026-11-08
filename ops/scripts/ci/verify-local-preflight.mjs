#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { localStatusPasses } from "../dev/preflight-evidence.mjs";
const head = process.env.PREFLIGHT_SHA;
const repo = process.env.GITHUB_REPOSITORY;
if (!/^[0-9a-f]{40}$/.test(head ?? "") || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo ?? "")) {
  throw new Error("Expected exact PREFLIGHT_SHA and GITHUB_REPOSITORY.");
}
let passed = false;
for (let attempt = 0; attempt < 19; attempt++) {
  const response = spawnSync("gh", ["api", `repos/${repo}/commits/${head}/status`], { encoding: "utf8" });
  if (response.status !== 0) throw new Error(`Unable to read local preflight status (exit ${response.status}).`);
  if (localStatusPasses(JSON.parse(response.stdout), head)) {
    passed = true;
    break;
  }
  if (attempt < 18) await new Promise((resolve) => setTimeout(resolve, 5000));
}
if (!passed)
  throw new Error(`Missing successful local/preflight status for ${head}. Run local preflight, then --publish.`);
console.log(`PASS local/preflight for ${head}; lint/typecheck/unit are not rerun on GitHub.`);
