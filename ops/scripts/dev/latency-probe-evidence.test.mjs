import assert from "node:assert/strict";
import test from "node:test";
import {
  MIN_ACCEPTANCE_SAMPLES,
  STRICT_P95_MS,
  sampleTemperature,
  strictProbePasses,
} from "./latency-probe-evidence.mjs";

test("a stricter client P95 threshold rejects its boundary and values below the default", () => {
  assert.equal(strictProbePasses(200, 200, 149.999, 150), true);
  assert.equal(strictProbePasses(200, 200, 150, 150), false);
  assert.equal(strictProbePasses(200, 200, 180, 150), false);
  assert.equal(strictProbePasses(200, 200, 180), true);
});

test("acceptance contract constants: P95 strictly below 200ms over at least 200 samples", () => {
  assert.equal(STRICT_P95_MS, 200);
  assert.equal(MIN_ACCEPTANCE_SAMPLES, 200);
});

test("acceptance requires >=200 samples, all successful, P95 strictly below 200ms", () => {
  assert.equal(strictProbePasses(200, 200, 199.999), true);
  assert.equal(strictProbePasses(199, 199, 1), false);
  for (const p95 of [200, 201, NaN, null, undefined, Infinity, -1, "199"]) {
    assert.equal(strictProbePasses(200, 200, p95), false, `invalid/boundary P95: ${p95}`);
  }
  assert.equal(strictProbePasses(200, 199, 1), false);
  assert.equal(strictProbePasses(200, 201, 1), false);
});

test("temperature is cold when config or capacity came from D1", () => {
  assert.equal(sampleTemperature("worker;dur=90, cfg-src:memo;dur=0, cap-src:cache;dur=0"), "hot");
  assert.equal(sampleTemperature("worker;dur=900, cfg-src:d1;dur=0, cap-src:memo;dur=0"), "cold");
  assert.equal(sampleTemperature("worker;dur=900, cfg-src:kv;dur=0, cap-src:d1;dur=0"), "cold");
  assert.equal(sampleTemperature("worker;dur=90, cap-src:none;dur=0"), "hot");
  assert.equal(sampleTemperature("worker;dur=90"), "unknown");
  assert.equal(sampleTemperature(null), "unknown");
});
