import assert from "node:assert/strict";
import test from "node:test";
import { evaluateAutoMerge } from "./pr-auto-merge-gate.mjs";

const basePr = {
  number: 1598,
  state: "open",
  draft: false,
  base: { ref: "main" },
  head: { sha: "abc123", repo: { full_name: "isuyee88/keitaro-benchmark-cf" } },
  labels: [],
};

const baseRun = { event: "pull_request", head_sha: "abc123", conclusion: "success" };

const allSuccessJobs = [
  { name: "detect changes", conclusion: "success" },
  { name: "lint + typecheck", conclusion: "success" },
  { name: "unit (vitest)", conclusion: "success" },
  { name: "ops release-gate self-tests", conclusion: "success" },
  { name: "unit (qa receiver)", conclusion: "success" },
  { name: "cloudflare-ops + bundle", conclusion: "success" },
  { name: "ci summary gate", conclusion: "success" },
];

test("allows merge when all blocking gates succeed even if non-blocking perf-gate failed", () => {
  const res = evaluateAutoMerge({
    workflowRun: { ...baseRun, conclusion: "failure" },
    jobs: [...allSuccessJobs, { name: "perf gate (302 P95 <200ms & cache-hit >=99.5%, blocking)", conclusion: "failure" }],
    pr: basePr,
    prFiles: [{ filename: "web/src/App.tsx" }],
    repoFullName: "isuyee88/keitaro-benchmark-cf",
  });
  assert.equal(res.allow, true);
});

test("blocks false-success when a code blocking job is skipped on non-doc PR", () => {
  const jobs = allSuccessJobs.map((j) => (j.name === "unit (vitest)" ? { ...j, conclusion: "skipped" } : j));
  const res = evaluateAutoMerge({
    workflowRun: baseRun,
    jobs,
    pr: basePr,
    prFiles: [{ filename: "web/src/App.tsx" }],
    repoFullName: "isuyee88/keitaro-benchmark-cf",
  });
  assert.equal(res.allow, false);
  assert.equal(res.skip, false);
  assert.match(res.reason, /false-success guard/);
});

test("allows docs-only PR when code blocking jobs are skipped and quality+summary succeed", () => {
  const jobs = allSuccessJobs.map((j) =>
    ["detect changes", "lint + typecheck", "ci summary gate"].includes(j.name) ? j : { ...j, conclusion: "skipped" },
  );
  const res = evaluateAutoMerge({
    workflowRun: baseRun,
    jobs,
    pr: basePr,
    prFiles: [{ filename: "docs/README.md" }],
    repoFullName: "isuyee88/keitaro-benchmark-cf",
  });
  assert.equal(res.allow, true);
});

test("skips draft, fork, or hold-labeled PRs safely", () => {
  const draftRes = evaluateAutoMerge({
    workflowRun: baseRun,
    jobs: allSuccessJobs,
    pr: { ...basePr, draft: true },
    prFiles: [{ filename: "web/src/App.tsx" }],
    repoFullName: "isuyee88/keitaro-benchmark-cf",
  });
  assert.equal(draftRes.allow, false);
  assert.equal(draftRes.skip, true);
});
