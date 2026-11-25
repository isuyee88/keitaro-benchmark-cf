import test from "node:test";
import assert from "node:assert/strict";

import { parseServerTiming, p50, withinThreshold } from "./perf-admin-list.mjs";

test("Server-Timing 解析", () => {
  assert.equal(parseServerTiming('total;dur=157.0;desc="Total Response Time"'), 157);
  assert.equal(parseServerTiming(""), null);
  assert.equal(parseServerTiming(null), null);
});

test("p50 与阈值判定", () => {
  assert.equal(p50([5, 1, 3]), 3);
  assert.equal(withinThreshold([120, 90, 95], 100), true);
  assert.equal(withinThreshold([200, 90, 110], 100), false);
  assert.equal(withinThreshold([200], null), true);
});
