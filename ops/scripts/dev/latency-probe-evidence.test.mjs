import assert from "node:assert/strict";
import test from "node:test";
import { strictProbePasses } from "./latency-probe-evidence.mjs";

test("strict acceptance requires every sample and a finite client P95 strictly below 300ms", () => {
  assert.equal(strictProbePasses(3, 3, 299.999), true);
  for (const p95 of [300, 301, null, undefined, NaN, Infinity, -1, "299"]) {
    assert.equal(strictProbePasses(3, 3, p95), false, `invalid/boundary P95: ${p95}`);
  }
  assert.equal(strictProbePasses(3, 2, 1), false);
  assert.equal(strictProbePasses(3, 4, 1), false);
  assert.equal(strictProbePasses(0, 0, 1), false);
});
