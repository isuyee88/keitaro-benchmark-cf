#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mergeGatePasses } from "../dev/preflight-evidence.mjs";
const sha = process.env.GITHUB_SHA;
const repo = process.env.GITHUB_REPOSITORY;
if (!/^[0-9a-f]{40}$/.test(sha ?? "") || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo ?? "")) {
  throw new Error("Expected GITHUB_SHA and GITHUB_REPOSITORY.");
}
function gh(args) {
  const result = spawnSync("gh", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`Unable to read release evidence (exit ${result.status}).`);
  return JSON.parse(result.stdout);
}
const associated = gh(["api", `repos/${repo}/commits/${sha}/pulls`]);
const merged = associated.find((pr) => pr.merged_at && pr.base.ref === "main" && pr.merge_commit_sha === sha);
if (!merged) throw new Error("Production release requires a merged main PR for this exact SHA.");
const pr = gh([
  "pr",
  "view",
  String(merged.number),
  "--repo",
  repo,
  "--json",
  "state,mergeCommit,baseRefName,headRefOid,statusCheckRollup",
]);
const local = gh(["api", `repos/${repo}/commits/${pr.headRefOid}/status`]);
const headCommit = gh(["api", `repos/${repo}/git/commits/${pr.headRefOid}`]);
const releaseCommit = gh(["api", `repos/${repo}/git/commits/${sha}`]);
const trees = { head: headCommit.tree?.sha, merge: releaseCommit.tree?.sha };
if (!mergeGatePasses(pr, sha, local, trees))
  throw new Error(
    "Release blocked: local preflight, CI build/bundle, D1 drift and Preview E2E must pass, and the production source tree must match the verified PR head.",
  );
console.log(`PASS merged PR #${merged.number} local and cloud gates for ${sha}`);
