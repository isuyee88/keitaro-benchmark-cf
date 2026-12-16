import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import {
  buildReportMarkdown,
  detectFalseSuccessSignals,
  evaluateStep,
  extractErrorExcerpt,
  postPrComment,
  postWebhook,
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

test("policy_skipped with explicit reason is non-blocking and honestly labeled", () => {
  const step = evaluateStep(
    {
      id: "04-unit",
      name: "Unit Tests",
      command: "npm run test",
      outcome: "policy_skipped",
      exitCode: 0,
      durationSec: 0,
      isTestCheck: true,
      policySkipReason: "参数 skip_unit=true",
    },
    "",
  );

  assert.equal(step.status, "POLICY_SKIPPED");
  assert.equal(step.blockingFailure, false);
  assert.match(step.warnings[0], /skip_unit=true/);

  const { markdown, hasBlockingFailure } = buildReportMarkdown({
    evaluatedSteps: [step],
    commitSha: "abc1234",
  });
  assert.equal(hasBlockingFailure, false);
  assert.match(markdown, /按策略跳过/);
  assert.match(markdown, /未伪装为通过/);
});

test("policy_skipped without reason is rejected as FALSE_SUCCESS_SKIPPED", () => {
  const step = evaluateStep(
    {
      id: "04-unit",
      name: "Unit Tests",
      command: "npm run test",
      outcome: "policy_skipped",
      exitCode: 0,
      durationSec: 0,
    },
    "",
  );

  assert.equal(step.status, "FALSE_SUCCESS_SKIPPED");
  assert.equal(step.blockingFailure, true);
});

test("async_pending marks E2E as non-blocking without faking PASS", () => {
  const passStep = evaluateStep(
    {
      id: "01-lint",
      name: "Lint",
      command: "npm run lint",
      outcome: "success",
      exitCode: 0,
      durationSec: 6,
      isTestCheck: false,
    },
    "ok",
  );
  const asyncStep = evaluateStep(
    {
      id: "99-e2e",
      name: "Playwright E2E (Core)",
      command: "npx playwright test --project=core",
      outcome: "async_pending",
      exitCode: null,
      durationSec: 0,
      isTestCheck: true,
      deployPath: true,
      policySkipReason: "已转入后台异步非阻塞执行，如遇非常规失败将追加汇报",
    },
    "",
  );

  assert.equal(asyncStep.status, "ASYNC_PENDING");
  assert.equal(asyncStep.blockingFailure, false);

  const { markdown, hasBlockingFailure } = buildReportMarkdown({
    evaluatedSteps: [passStep, asyncStep],
    commitSha: "abc1234",
  });
  assert.equal(hasBlockingFailure, false);
  assert.match(markdown, /快检通过（耗时测试异步执行中/);
  assert.match(markdown, /异步执行中（非阻塞）/);
  assert.match(markdown, /部署链路.*后台异步执行/);
});

test("postWebhook signs JSON payload with HMAC-SHA256", async () => {
  let capturedHeaders = {};
  let capturedBody = "";
  const secret = "whsec_test_123";
  const payload = { event: "ci_fast_report", prNumber: "1494", hasBlockingFailure: false };

  const res = await postWebhook({
    url: "https://agent.example.com/webhook",
    secret,
    payload,
    fetchImpl: async (_url, init) => {
      capturedHeaders = init?.headers ?? {};
      capturedBody = String(init?.body ?? "");
      return { ok: true, status: 202 };
    },
  });

  const expectedSig = `sha256=${createHmac("sha256", secret).update(capturedBody).digest("hex")}`;
  assert.equal(res.ok, true);
  assert.equal(res.status, 202);
  assert.equal(capturedHeaders["X-CI-Signature-256"], expectedSig);
});

test("postWebhook returns failure result on missing url or non-2xx response", async () => {
  const missing = await postWebhook({ url: "", payload: {} });
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 0);

  const failed = await postWebhook({
    url: "https://agent.example.com/webhook",
    payload: { event: "test" },
    fetchImpl: async () => ({
      ok: false,
      status: 500,
      async text() {
        return "internal error";
      },
    }),
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.status, 500);
  assert.match(failed.error, /internal error/);
});
