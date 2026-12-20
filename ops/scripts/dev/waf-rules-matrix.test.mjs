import assert from "node:assert/strict";
import test from "node:test";
import { buildWafRules, evaluateWafRequest, runWafMatrixValidation } from "./waf-rules-matrix.mjs";

test("WAF-1 matrix validation passes with 0 false positives and 0 expression violations", () => {
  const summary = runWafMatrixValidation();
  assert.equal(summary.ok, true, summary.failures.join("\n"));
  assert.equal(summary.rulesCount, 3);
  assert.ok(summary.casesCount >= 18);
});

test("WAF-1 Wirefilter expressions stay under 4096 bytes and avoid paid-only matches operator", () => {
  const rules = buildWafRules();
  for (const rule of rules) {
    assert.ok(
      rule.expression.length > 0 && rule.expression.length <= 4096,
      `${rule.id} length=${rule.expression.length}`,
    );
    assert.equal(/\bmatches\b/.test(rule.expression), false, `${rule.id} must not use paid-only 'matches'`);
  }
});

test("WAF-1 never blocks affiliate postbacks or ad-review bots even from datacenter ASNs", () => {
  assert.equal(evaluateWafRequest({ path: "/api/postback", userAgent: "curl/8.7.1", asn: 16509 }).action, "allow");
  assert.equal(
    evaluateWafRequest({ path: "/c/59", userAgent: "AdsBot-Google (+http://www.google.com/adsbot.html)", asn: 24940 })
      .action,
    "allow",
  );
  assert.equal(
    evaluateWafRequest({ path: "/lp/demo", userAgent: "Meta-ExternalAgent/1.1", asn: 14061 }).action,
    "allow",
  );
});
