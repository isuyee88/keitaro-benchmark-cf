import assert from "node:assert/strict";
import test from "node:test";

import { classifyDeployGate } from "./deploy-gate.mjs";

test("canonical non-blocking jobs (perf/e2e/codex) are allowed", () => {
  const result = classifyDeployGate([
    "perf gate (302 P95 <200ms & cache-hit >=99.5%, blocking)",
    "e2e (playwright, shard 1/4)",
    "codex config check (non-blocking)",
  ]);
  assert.deepEqual(result.blocking, []);
  assert.equal(result.unknown.length, 0);
  assert.equal(result.allowed.length, 3);
});

test("required gates are blocking even when names look flaky-adjacent", () => {
  for (const name of [
    "lint + typecheck",
    "unit (vitest)",
    "unit (qa receiver)",
    "ops release-gate self-tests",
    "cloudflare-ops + bundle",
  ]) {
    const result = classifyDeployGate([name]);
    assert.deepEqual(result.blocking, [name]);
  }
});

test("unknown job names fail closed instead of being treated as flaky", () => {
  const result = classifyDeployGate(["a brand new gate (blocking)", "mystery check"]);
  assert.deepEqual(result.blocking, ["a brand new gate (blocking)", "mystery check"]);
  assert.deepEqual(result.unknown, ["a brand new gate (blocking)", "mystery check"]);
});

test("mixed failures: non-blocking allowed, blocking still blocks", () => {
  const result = classifyDeployGate(["perf telemetry (302 P95 & Lighthouse, non-blocking)", "lint + typecheck"]);
  assert.deepEqual(result.blocking, ["lint + typecheck"]);
  assert.deepEqual(result.allowed, ["perf telemetry (302 P95 & Lighthouse, non-blocking)"]);
});

test("empty failure list is allowed (nothing failed)", () => {
  const result = classifyDeployGate([]);
  assert.deepEqual(result.blocking, []);
  assert.deepEqual(result.allowed, []);
});
