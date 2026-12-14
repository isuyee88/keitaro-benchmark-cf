import assert from "node:assert/strict";
import test from "node:test";
import {
  buildReportMarkdown,
  detectFalseSuccessSignals,
  evaluateStep,
  extractErrorExcerpt,
  postPrComment,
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
  const warnings = detectFalseSuccessSignals("# tests 10\n# pass 8\n# fail 0\n# skipped 2\n", { isTestCheck: true });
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

test("extractErrorExcerpt strips ANSI codes without control-regex", () => {
  const esc = String.fromCharCode(27);
  const excerpt = extractErrorExcerpt(`${esc}[31mError: boom${esc}[0m`);
  assert.equal(excerpt, "Error: boom");
});

test("postPrComment posts report directly to GitHub PR comments API", async () => {
  let capturedUrl = "";
  let capturedBody = "";
  const mockFetch = async (url, init) => {
    capturedUrl = String(url);
    capturedBody = String(init?.body ?? "");
    return {
      ok: true,
      status: 201,
      async json() {
        return { html_url: "https://github.com/o/r/pull/1494#issuecomment-1" };
      },
    };
  };

  const result = await postPrComment({
    repo: "isuyee88/keitaro-benchmark-cf",
    prNumber: "1494",
    body: "## Report",
    token: "ghs_test_token",
    fetchImpl: mockFetch,
  });

  assert.equal(result.ok, true);
  assert.equal(capturedUrl, "https://api.github.com/repos/isuyee88/keitaro-benchmark-cf/issues/1494/comments");
  assert.match(capturedBody, /## Report/);
});

test("skipped E2E deploy-path step is reported as failure (no deploy executed)", () => {
  const step = evaluateStep(
    {
      id: "04-e2e",
      name: "E2E + Deploy Path",
      command: "(skipped)",
      outcome: "skipped",
      exitCode: null,
      durationSec: 0,
      isTestCheck: true,
      deployPath: true,
      reason: "E2E intentionally skipped in fast mode",
    },
    "",
  );

  assert.equal(step.status, "FALSE_SUCCESS_SKIPPED");
  assert.equal(step.blockingFailure, true);
  assert.match(step.warnings.join("\n"), /部署/);
  assert.match(step.warnings.join("\n"), /E2E/);

  const { markdown, hasBlockingFailure } = buildReportMarkdown({
    evaluatedSteps: [step],
    commitSha: "abc1234",
    prNumber: "1494",
  });
  assert.equal(hasBlockingFailure, true);
  assert.match(markdown, /部署链路/);
  assert.match(markdown, /部署不会发生/);
  assert.match(markdown, /假成功/);
});

test("passing deploy-path step reports the deploy chain as passed", () => {
  const step = evaluateStep(
    {
      id: "04-e2e",
      name: "E2E + Deploy Path",
      command: "npm run test:e2e",
      outcome: "success",
      exitCode: 0,
      durationSec: 60,
      isTestCheck: false,
      deployPath: true,
    },
    "10 passed",
  );

  assert.equal(step.status, "PASS");
  const { markdown, hasBlockingFailure } = buildReportMarkdown({
    evaluatedSteps: [step],
    commitSha: "abc1234",
  });
  assert.equal(hasBlockingFailure, false);
  assert.match(markdown, /部署链路.*检查通过/);
});
