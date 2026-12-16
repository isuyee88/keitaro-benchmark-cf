// ops-test-runner.test.mjs —— `test:ops` 全量接线（glob + 显式排除）的 fail-closed 回归。
import assert from "node:assert/strict";
import { test } from "node:test";
import { OPS_TEST_EXCLUSIONS, OPS_TEST_GLOB, discoverOpsTests, resolveOpsTestPlan } from "./ops-test-runner.mjs";

test("glob discovery covers every ops test file and normalizes paths", () => {
  const discovered = discoverOpsTests();
  assert.ok(discovered.length > 0);
  assert.match(OPS_TEST_GLOB, /^ops\/scripts\/\*\*\/\*\.test\.mjs$/);
  assert.deepEqual(discovered, [...discovered].sort());
  assert.ok(discovered.includes("ops/scripts/ci/ops-test-runner.test.mjs"));
  for (const path of discovered) {
    assert.equal(path, path.replaceAll("\\", "/"));
    assert.match(path, /^ops\/scripts\/.+\.test\.mjs$/);
  }
});

test("default plan runs every discovered test unless explicitly excluded", () => {
  const plan = resolveOpsTestPlan();
  assert.deepEqual(plan.discovered, discoverOpsTests());
  assert.equal(plan.included.length + plan.excluded.length, plan.discovered.length);
  assert.deepEqual(
    plan.excluded,
    OPS_TEST_EXCLUSIONS.map(({ path, reason }) => ({ path, reason })),
  );
});

test("an explicit exclusion removes only its exact file and preserves its reason", () => {
  const discovered = ["ops/scripts/dev/a.test.mjs", "ops/scripts/dev/b.test.mjs"];
  const plan = resolveOpsTestPlan({
    discovered,
    exclusions: [{ path: "ops/scripts/dev/b.test.mjs", reason: "requires a real release host" }],
  });
  assert.deepEqual(plan.included, ["ops/scripts/dev/a.test.mjs"]);
  assert.deepEqual(plan.excluded, [{ path: "ops/scripts/dev/b.test.mjs", reason: "requires a real release host" }]);
});

test("exclusion problems fail closed instead of skipping silently", () => {
  const discovered = ["ops/scripts/dev/a.test.mjs"];
  for (const [label, exclusions, message] of [
    ["missing reason", [{ path: "ops/scripts/dev/a.test.mjs", reason: "  " }], /missing a reason/],
    ["stale path", [{ path: "ops/scripts/dev/missing.test.mjs", reason: "x" }], /does not match any discovered test/],
    ["absolute path", [{ path: "/tmp/a.test.mjs", reason: "x" }], /must be a relative/],
    [
      "duplicate",
      [
        { path: "ops/scripts/dev/a.test.mjs", reason: "x" },
        { path: "ops/scripts/dev/a.test.mjs", reason: "y" },
      ],
      /duplicate exclusion/,
    ],
  ]) {
    assert.throws(() => resolveOpsTestPlan({ discovered, exclusions }), message, label);
  }
  assert.throws(() => resolveOpsTestPlan({ discovered: [] }), /no tests matched/, "empty discovery");
  assert.throws(
    () => resolveOpsTestPlan({ discovered, exclusions: [{ path: "ops/scripts/dev/a.test.mjs", reason: "x" }] }),
    /every discovered test is excluded/,
    "all excluded",
  );
});
