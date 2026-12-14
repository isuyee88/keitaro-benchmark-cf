import test from "node:test";
import assert from "node:assert/strict";
import {
  buildReportMarkdown,
  detectFalseSuccessSignals,
  evaluateStep,
  extractErrorExcerpt,
  shouldFailWorkflow,
} from "./pr-test-report.mjs";

test("skipped step is flagged as FALSE_SUCCESS_SKIPPED and fails workflow", () => {
  const step = evaluateStep(
    {
      id: "01-unit",
      name: "Unit Tests",
      command: "npm run test",
      outcome: "skipped",
      exitCode: null,
      durationSec: 0,
    },
    "",
  );

  assert.equal(step.status, "FALSE_SUCCESS_SKIPPED");
  assert.equal(step.blockingFailure, true);
  assert.equal(shouldFailWorkflow([step]), true);

  const { markdown, hasBlockingFailure } = buildReportMarkdown({
    evaluatedSteps: [step],
    commitSha: "abc1234",
    prNumber: "1494",
  });
  assert.equal(hasBlockingFailure, true);
  assert.match(markdown, /假的成功/);
  assert.match(markdown, /Unit Tests/);
});

test("failed step includes detailed error excerpt in PR report", () => {
  const log = [
    "Running vitest...",
    "FAIL src/lib/postback-status.test.ts",
    "AssertionError: expected 'approved' to be 'ignored'",
    "    at src/lib/postback-status.test.ts:42:10",
  ].join("\n");

  const step = evaluateStep(
    {
      id: "02-unit",
      name: "Unit Tests",
      command: "npm run test",
      outcome: "failure",
      exitCode: 1,
      durationSec: 12,
    },
    log,
  );

  assert.equal(step.status, "FAIL");
  assert.equal(step.blockingFailure, true);
  assert.match(step.excerpt, /AssertionError: expected 'approved' to be 'ignored'/);

  const { markdown, hasBlockingFailure } = buildReportMarkdown({
    evaluatedSteps: [step],
    commitSha: "def5678",
  });
  assert.equal(hasBlockingFailure, true);
  assert.match(markdown, /详细错误信息与假成功核查/);
  assert.match(markdown, /AssertionError/);
});

test("exit 0 log with skipped tests triggers false-success warning", () => {
  const warnings = detectFalseSuccessSignals(
    "# tests 10\n# pass 8\n# fail 0\n# skipped 2\n",
    { isTestCheck: true },
  );
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /skipped/);

  const step = evaluateStep(
    {
      id: "03-ops",
      name: "Ops Self-Tests",
      command: "npm run test:ops",
      outcome: "success",
      exitCode: 0,
      durationSec: 5,
      isTestCheck: true,
    },
    "# tests 10\n# pass 8\n# fail 0\n# skipped 2\n",
  );
  assert.equal(step.status, "PASS_WITH_SKIP_WARNING");
  assert.equal(step.blockingFailure, false);
});

test("clean passing steps produce PASS verdict without blocking failure", () => {
  const step = evaluateStep(
    {
      id: "01-lint",
      name: "Lint",
      command: "npm run lint",
      outcome: "success",
      exitCode: 0,
      durationSec: 8,
      isTestCheck: false,
    },
    "eslint ok",
  );

  assert.equal(step.status, "PASS");
  assert.equal(shouldFailWorkflow([step]), false);

  const { markdown, hasBlockingFailure } = buildReportMarkdown({
    evaluatedSteps: [step],
    commitSha: "999aaaa",
  });
  assert.equal(hasBlockingFailure, false);
  assert.match(markdown, /全部测试通过/);
});

test("extractErrorExcerpt strips ANSI codes", () => {
  const excerpt = extractErrorExcerpt("\u001b[31mError: boom\u001b[0m");
  assert.equal(excerpt, "Error: boom");
});
