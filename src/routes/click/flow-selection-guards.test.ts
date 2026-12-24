import { describe, expect, it } from "vitest";
import type { FlowConfig } from "../../lib/flow-config";
import type { DeliverySideEffectControls } from "../../lib/landing-delivery-runtime";
import {
  assertSelectedFlowAvailable,
  hasActiveLimitClicksFlow,
  historyAuthorized,
  resolveHistoryAllowed,
  selectOrderedDefaultFlow,
} from "./flow-selection-guards";

function makeFlow(overrides: Partial<FlowConfig> = {}): FlowConfig {
  return {
    flowId: "flow-1",
    campaignId: "camp-1",
    state: "active",
    position: 1,
    isDefault: 0,
    collectClicks: true,
    filters: "[]",
    schema: "action",
    actionType: "http",
    actionPayload: null,
    flowDeliveryVersion: 2,
    flowVersionId: "a".repeat(64),
    ...overrides,
  } as FlowConfig;
}

const okControls: DeliverySideEffectControls = {
  status: "ok",
  privacy: true,
  cookies: true,
  collectingFlowIds: ["flow-1"],
};

describe("flow-selection post-selection guards (#1746 C3-4)", () => {
  it("denies history on v2 campaigns when controls deny privacy/cookies or omit the flow", () => {
    const flow = makeFlow();
    expect(historyAuthorized(null, flow)).toBe(false);
    expect(historyAuthorized({ ...okControls, privacy: false }, flow)).toBe(false);
    expect(historyAuthorized({ ...okControls, cookies: false }, flow)).toBe(false);
    expect(historyAuthorized({ ...okControls, collectingFlowIds: ["other-flow"] }, flow)).toBe(false);
    expect(historyAuthorized(okControls, flow)).toBe(true);
  });

  it("resolveHistoryAllowed enforces collectClicks and v2 privacy authorization", () => {
    const flow = makeFlow();
    expect(resolveHistoryAllowed(undefined, false, null)).toBe(true);
    expect(resolveHistoryAllowed(makeFlow({ collectClicks: false }), false, null)).toBe(false);
    expect(resolveHistoryAllowed(flow, false, null)).toBe(true);
    expect(resolveHistoryAllowed(flow, true, null)).toBe(false);
    expect(resolveHistoryAllowed(flow, true, { ...okControls, cookies: false })).toBe(false);
    expect(resolveHistoryAllowed(flow, true, okControls)).toBe(true);
  });

  it("assertSelectedFlowAvailable throws when a selected flow is unavailable", () => {
    expect(() => assertSelectedFlowAvailable(undefined)).not.toThrow();
    expect(() => assertSelectedFlowAvailable(makeFlow())).not.toThrow();
    expect(() =>
      assertSelectedFlowAvailable(makeFlow({ flowVersionId: null } as unknown as Partial<FlowConfig>)),
    ).toThrow("Flow unavailable");
  });

  it("selectOrderedDefaultFlow picks active default flow deterministically by (position, flowId) (#1746 C3-14)", () => {
    const flows = [
      makeFlow({ flowId: "def-b", isDefault: 1, position: 2 }),
      makeFlow({ flowId: "def-inactive", isDefault: 1, position: 0, state: "disabled" }),
      makeFlow({ flowId: "def-a2", isDefault: 1, position: 1 }),
      makeFlow({ flowId: "def-a1", isDefault: 1, position: 1 }),
      makeFlow({ flowId: "reg-0", isDefault: 0, position: 0 }),
    ];
    expect(selectOrderedDefaultFlow(flows)?.flowId).toBe("def-a1");
  });

  it("hasActiveLimitClicksFlow detects active non-default limit_clicks flows for canary fallback (#1746 C3-1)", () => {
    const limitFilter = JSON.stringify({
      version: 2,
      mode: "AND",
      rows: [{ type: "limit_clicks", mode: "IS", values: ["100"], window: "rolling_24h" }],
    });
    expect(hasActiveLimitClicksFlow([makeFlow({ filters: "[]" })])).toBe(false);
    expect(hasActiveLimitClicksFlow([makeFlow({ state: "disabled", filters: limitFilter })])).toBe(false);
    expect(hasActiveLimitClicksFlow([makeFlow({ isDefault: 1, filters: limitFilter })])).toBe(false);
    expect(hasActiveLimitClicksFlow([makeFlow({ isDefault: 0, state: "active", filters: limitFilter })])).toBe(true);
  });
});
