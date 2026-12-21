import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { classifyPrGateState, isTransientNetError, needsKeyringFallback } from "./auto-land-and-deploy.mjs";

describe("auto-land-and-deploy decision engine", () => {
  it("ignores non-blocking async-e2e failures when all blocking checks pass", () => {
    const res = classifyPrGateState({
      state: "OPEN",
      mergeable: "MERGEABLE",
      mergeStateStatus: "CLEAN",
      statusCheckRollup: [
        { name: "lint + typecheck", status: "COMPLETED", conclusion: "SUCCESS" },
        { name: "unit (vitest)", status: "COMPLETED", conclusion: "SUCCESS" },
        { name: "fast-gate", status: "COMPLETED", conclusion: "SUCCESS" },
        { name: "async-e2e", status: "COMPLETED", conclusion: "FAILURE" },
      ],
    });
    assert.equal(res.status, "READY");
    assert.deepEqual(res.failed, []);
  });

  it("blocks on failed blocking checks and waits on pending blocking checks", () => {
    assert.equal(
      classifyPrGateState({
        state: "OPEN",
        statusCheckRollup: [{ name: "unit (vitest)", status: "COMPLETED", conclusion: "FAILURE" }],
      }).status,
      "FAILED",
    );
    assert.equal(
      classifyPrGateState({
        state: "OPEN",
        statusCheckRollup: [{ name: "fast-gate", status: "IN_PROGRESS", conclusion: "" }],
      }).status,
      "WAITING",
    );
    assert.equal(
      classifyPrGateState({
        state: "OPEN",
        mergeStateStatus: "BEHIND",
        statusCheckRollup: [{ name: "fast-gate", status: "COMPLETED", conclusion: "SUCCESS" }],
      }).status,
      "BEHIND",
    );
  });

  it("detects transient network errors and workflow-scope fallback triggers", () => {
    assert.equal(isTransientNetError("fatal: Recv failure: Connection was reset"), true);
    assert.equal(isTransientNetError("error connecting to api.github.com"), true);
    assert.equal(isTransientNetError("merge conflict"), false);
    assert.equal(
      needsKeyringFallback("refusing to allow an OAuth App to create or update workflow without `workflow` scope"),
      true,
    );
    assert.equal(needsKeyringFallback("not found"), false);
  });
});
