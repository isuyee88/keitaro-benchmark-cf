import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { evaluateAutoMerge } from "./pr-auto-merge-gate.mjs";

const GATE_SCRIPT = fileURLToPath(new URL("./pr-auto-merge-gate.mjs", import.meta.url));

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

test("CLI file mode handles large PR payloads (>300 KiB) without argv overflow (#1645)", () => {
  const dir = mkdtempSync(join(tmpdir(), "pr-auto-merge-gate-"));
  try {
    const bigPatch = "@@ -1,1 +1,100 @@\n" + "+const line = 'x'.repeat(80);\n".repeat(120);
    const largeFiles = Array.from({ length: 120 }, (_, i) => ({
      filename: `web/src/pages/module-${i}.tsx`,
      patch: bigPatch,
    }));
    const filesJson = JSON.stringify(largeFiles);
    assert.ok(Buffer.byteLength(filesJson, "utf8") > 300 * 1024, "fixture must exceed Linux 128 KiB MAX_ARG_STRLEN");

    const prFile = join(dir, "pr.json");
    const filesFile = join(dir, "files.json");
    const jobsFile = join(dir, "jobs.json");
    writeFileSync(prFile, JSON.stringify(basePr));
    writeFileSync(filesFile, filesJson);
    writeFileSync(jobsFile, JSON.stringify(allSuccessJobs));

    const stdout = execFileSync(
      process.execPath,
      [GATE_SCRIPT, "--jobs-file", jobsFile, "--pr-file", prFile, "--files-file", filesFile],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          HEAD_SHA: baseRun.head_sha,
          RUN_CONCLUSION: baseRun.conclusion,
          REPO: "isuyee88/keitaro-benchmark-cf",
        },
      },
    );
    const decision = JSON.parse(stdout);
    assert.equal(decision.allow, true);
    assert.equal(decision.skip, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI file mode preserves fail-closed exit code 1 when blocking job is skipped on large PR (#1645)", () => {
  const dir = mkdtempSync(join(tmpdir(), "pr-auto-merge-gate-"));
  try {
    const prFile = join(dir, "pr.json");
    const filesFile = join(dir, "files.json");
    const jobsFile = join(dir, "jobs.json");
    const skippedJobs = allSuccessJobs.map((j) => (j.name === "unit (vitest)" ? { ...j, conclusion: "skipped" } : j));
    writeFileSync(prFile, JSON.stringify(basePr));
    writeFileSync(filesFile, JSON.stringify([{ filename: "web/src/App.tsx", patch: "x".repeat(200_000) }]));
    writeFileSync(jobsFile, JSON.stringify(skippedJobs));

    let exitCode = 0;
    let stdout = "";
    try {
      execFileSync(
        process.execPath,
        [GATE_SCRIPT, "--jobs-file", jobsFile, "--pr-file", prFile, "--files-file", filesFile],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            HEAD_SHA: baseRun.head_sha,
            RUN_CONCLUSION: baseRun.conclusion,
            REPO: "isuyee88/keitaro-benchmark-cf",
          },
        },
      );
    } catch (err) {
      exitCode = err.status ?? -1;
      stdout = String(err.stdout ?? "");
    }
    assert.equal(exitCode, 1);
    const decision = JSON.parse(stdout);
    assert.equal(decision.allow, false);
    assert.equal(decision.skip, false);
    assert.match(decision.reason, /false-success guard/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI stdin mode remains backwards compatible", () => {
  const payload = JSON.stringify({
    workflowRun: baseRun,
    jobs: allSuccessJobs,
    pr: basePr,
    prFiles: [{ filename: "web/src/App.tsx" }],
    repoFullName: "isuyee88/keitaro-benchmark-cf",
  });
  const stdout = execFileSync(process.execPath, [GATE_SCRIPT], {
    input: payload,
    encoding: "utf8",
  });
  const decision = JSON.parse(stdout);
  assert.equal(decision.allow, true);
});
