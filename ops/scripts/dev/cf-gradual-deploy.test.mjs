import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ALLOWED_CANARY_STEPS,
  buildGradualSplit,
  buildRollbackSpec,
  buildWranglerDeployArgs,
  evaluateCanaryReadiness,
  parseGradualArgs,
  pickLatestGhTaggedVersion,
} from "./cf-gradual-deploy.mjs";

test("buildGradualSplit builds valid 5/25/50/100 splits summing to 100%", () => {
  assert.deepEqual(ALLOWED_CANARY_STEPS, [5, 25, 50, 100]);
  assert.deepEqual(buildGradualSplit("v-stable", "v-cand", 5), ["v-stable@95", "v-cand@5"]);
  assert.deepEqual(buildGradualSplit("v-stable", "v-cand", 25), ["v-stable@75", "v-cand@25"]);
  assert.deepEqual(buildGradualSplit("v-stable", "v-cand", 50), ["v-stable@50", "v-cand@50"]);
  assert.deepEqual(buildGradualSplit("v-stable", "v-cand", 100), ["v-cand@100"]);
});

test("buildGradualSplit rejects invalid percentages or identical version ids", () => {
  assert.throws(() => buildGradualSplit("v-stable", "v-cand", 0), /canary/i);
  assert.throws(() => buildGradualSplit("v-stable", "v-cand", 13), /canary/i);
  assert.throws(() => buildGradualSplit("v-stable", "v-cand", 101), /canary/i);
  assert.throws(() => buildGradualSplit("v-same", "v-same", 25), /distinct/i);
});

test("buildRollbackSpec returns 100% traffic to stable version", () => {
  assert.deepEqual(buildRollbackSpec("v-stable"), ["v-stable@100"]);
  assert.throws(() => buildRollbackSpec(""), /stable/i);
});

test("pickLatestGhTaggedVersion ignores untagged secret-successor versions", () => {
  const versions = [
    { id: "v-1", annotations: { "workers/tag": "gh-11111111" } },
    { id: "v-2", annotations: { "workers/tag": "gh-22222222" } },
    { id: "v-3", annotations: { "workers/tag": "" } },
  ];
  assert.equal(pickLatestGhTaggedVersion(versions)?.id, "v-2");
  assert.equal(pickLatestGhTaggedVersion([{ id: "v-3", annotations: {} }]), null);
});

test("parseGradualArgs and buildWranglerDeployArgs construct safe argv arrays", () => {
  const parsed = parseGradualArgs([
    "--worker",
    "keitaro-benchmark-cf",
    "--stable",
    "v-old",
    "--candidate",
    "v-new",
    "--canary",
    "25",
    "--apply",
  ]);
  assert.equal(parsed.worker, "keitaro-benchmark-cf");
  assert.equal(parsed.canary, 25);
  assert.equal(parsed.apply, true);

  const argv = buildWranglerDeployArgs({
    worker: "keitaro-benchmark-cf",
    specs: ["v-old@75", "v-new@25"],
    message: "gradual 25%",
  });
  assert.deepEqual(argv, [
    "versions",
    "deploy",
    "v-old@75",
    "v-new@25",
    "--name",
    "keitaro-benchmark-cf",
    "--yes",
    "--message",
    "gradual 25%",
  ]);
});

test("evaluateCanaryReadiness enforces SLO P95, cache hit, and zero error gates", () => {
  const ok = evaluateCanaryReadiness(
    {
      cloudflareVersion: { id: "v-cand" },
      slo: { clickP95Ms: 120, cacheHitPct: 99.5 },
    },
    { p95Ms: 47.99, cacheHitPct: 100, errorRatePct: 0 },
  );
  assert.equal(ok.pass, true);
  assert.equal(ok.reasons.length, 0);

  const slow = evaluateCanaryReadiness(
    {
      cloudflareVersion: { id: "v-cand" },
      slo: { clickP95Ms: 120, cacheHitPct: 99.5 },
    },
    { p95Ms: 185, cacheHitPct: 98.2, errorRatePct: 0.2 },
  );
  assert.equal(slow.pass, false);
  assert.equal(slow.reasons.length, 3);
});
