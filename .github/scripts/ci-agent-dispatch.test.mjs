import assert from "node:assert/strict";
import test from "node:test";

import {
  buildErrorCommentBody,
  cleanLogLine,
  extractFailureExcerpt,
  isGhostEmptyFailure,
  parseAgentOrigin,
  parseAgentSession,
  redactSecrets,
} from "./ci-agent-dispatch.mjs";

test("parseAgentOrigin detects HTML marker, trailer, and fallback hints", () => {
  assert.equal(parseAgentOrigin({ prBody: "hello\n<!-- agent-origin: Gemini -->" }), "gemini");
  assert.equal(parseAgentOrigin({ commitMessage: "fix: bug\n\nAgent-Origin: DSH" }), "dsh");
  assert.equal(parseAgentOrigin({ prBody: "Co-authored-by: Gemini <g@example.com>" }), "gemini");
  assert.equal(parseAgentOrigin({ prTitle: "[DSH] update worker" }), "dsh");
  assert.equal(parseAgentOrigin({ prBody: "normal PR" }), "unknown");
});

test("parseAgentSession detects HTML marker and trailer and ignores absent values", () => {
  assert.equal(
    parseAgentSession({ prBody: "hello\n<!-- agent-session: Track-P0-Perf-1891 -->" }),
    "track-p0-perf-1891",
  );
  assert.equal(parseAgentSession({ commitMessage: "feat: x\n\nAgent-Session: vox:sre_01" }), "vox:sre_01");
  assert.equal(parseAgentSession({ prBody: "normal PR" }), "");
});

test("cleanLogLine strips ANSI escapes and GitHub timestamps", () => {
  const cleaned = cleanLogLine("2026-12-16T11:21:31.123456Z \u001b[31mError: boom\u001b[0m");
  assert.equal(cleaned, "Error: boom");
});

test("redactSecrets masks tokens and bearer headers", () => {
  const out = redactSecrets("Authorization: Bearer abcdef1234567890 token=my_secret_value_123 ghp_1234567890abcdef");
  assert.ok(!out.includes("abcdef1234567890"));
  assert.ok(!out.includes("my_secret_value_123"));
  assert.ok(!out.includes("ghp_1234567890abcdef"));
});

test("extractFailureExcerpt captures failure context before cleanup", () => {
  const raw = [
    "2026-12-16T11:00:00Z Running tests...",
    "2026-12-16T11:00:01Z   1) [core] › e2e/example.spec.ts:42:5 › test fails",
    "2026-12-16T11:00:02Z     Error: expect(received).toBe(expected)",
    "2026-12-16T11:00:03Z     Expected: 200",
    "2026-12-16T11:00:04Z     Received: 500",
    "2026-12-16T11:00:05Z ##[group]Post Run actions/checkout@v4",
    "2026-12-16T11:00:06Z Cleaning up...",
  ].join("\n");
  const excerpt = extractFailureExcerpt(raw);
  assert.match(excerpt, /e2e\/example\.spec\.ts:42:5/);
  assert.match(excerpt, /Expected: 200/);
  assert.ok(!excerpt.includes("Cleaning up..."));
});

test("buildErrorCommentBody formats markdown with marker, optional session, and failed job", () => {
  const body = buildErrorCommentBody({
    workflowName: "e2e-report",
    runId: "49783766029",
    runUrl: "https://github.com/org/repo/actions/runs/49783766029",
    headBranch: "fix/1549-i18n-3",
    headSha: "347cf3c4b9b28e7f",
    agentOrigin: "gemini",
    agentSession: "track-p0-perf-1891",
    failedJobs: [
      {
        name: "e2e (playwright, shard 1/4)",
        htmlUrl: "https://github.com/org/repo/actions/runs/49783766029/job/1",
        failedSteps: ["Run Playwright suite"],
        excerpt: "Error: timeout",
      },
    ],
  });
  assert.ok(body.includes("<!-- agent-ci-error-log -->"));
  assert.ok(body.includes("<!-- agent-session: track-p0-perf-1891 -->"));
  assert.ok(body.includes("track-p0-perf-1891"));
  assert.ok(body.includes("e2e (playwright, shard 1/4)"));
  assert.ok(body.includes("Error: timeout"));
});

test("isGhostEmptyFailure filters only confirmed zero-job failure runs", () => {
  assert.equal(isGhostEmptyFailure({ conclusion: "failure", totalJobs: 0, fetched: true }), true);
  assert.equal(isGhostEmptyFailure({ conclusion: "action_required", totalJobs: 0, fetched: true }), true);
  assert.equal(isGhostEmptyFailure({ conclusion: "failure", totalJobs: 0, fetched: false }), false);
  assert.equal(isGhostEmptyFailure({ conclusion: "failure", totalJobs: 2, fetched: true }), false);
  assert.equal(isGhostEmptyFailure({ conclusion: "success", totalJobs: 0, fetched: true }), false);
});
