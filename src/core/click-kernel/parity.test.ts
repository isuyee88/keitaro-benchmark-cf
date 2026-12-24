import { describe, expect, it } from "vitest";
import { normalizeClickInput } from "../../lib/click-input";
import type { FlowConfig } from "../../lib/flow-config";
import {
  compileClickKernelBundle,
  evaluateClickKernel,
  selectFirstDefaultFlow,
  selectFirstForcedFlow,
  selectFlowByPriority,
  selectRegularFlowByRotation,
} from "./index";

function makeFlow(overrides: Partial<FlowConfig> & { flowId: string }): FlowConfig {
  return {
    campaignId: "59",
    offerId: `offer-${overrides.flowId}`,
    landingId: null,
    isDefault: 0,
    state: "active",
    filters: null,
    weight: 100,
    position: 0,
    directUrl: null,
    actionType: null,
    actionPayload: null,
    collectClicks: true,
    rows: [],
    ...overrides,
  };
}

function makeInput(country = "US", ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)") {
  return normalizeClickInput({
    url: new URL("https://p.isuyee.com/c/59"),
    headers: new Headers({ "user-agent": ua }),
    cf: { country },
  });
}

describe("click-kernel & route flow-priority golden parity (#1746 C3-1 / C3-14)", () => {
  const offers = [
    {
      offerId: "offer-forced-a",
      url: "https://ex.test/fa",
      status: "active",
      redirectType: "302" as const,
      capped: false,
    },
    {
      offerId: "offer-forced-b",
      url: "https://ex.test/fb",
      status: "active",
      redirectType: "302" as const,
      capped: false,
    },
    {
      offerId: "offer-reg-a",
      url: "https://ex.test/ra",
      status: "active",
      redirectType: "302" as const,
      capped: false,
    },
    {
      offerId: "offer-reg-b",
      url: "https://ex.test/rb",
      status: "active",
      redirectType: "302" as const,
      capped: false,
    },
    {
      offerId: "offer-def-a",
      url: "https://ex.test/da",
      status: "active",
      redirectType: "302" as const,
      capped: false,
    },
    {
      offerId: "offer-def-b",
      url: "https://ex.test/db",
      status: "active",
      redirectType: "302" as const,
      capped: false,
    },
    {
      offerId: "offer-capped",
      url: "https://ex.test/cap",
      status: "active",
      redirectType: "302" as const,
      capped: true,
    },
  ];

  it("matches Forced -> Regular -> Default priority with deterministic (position, flowId) tie-breaking", () => {
    const flows = [
      makeFlow({ flowId: "forced-b", isDefault: 2, position: 1 }),
      makeFlow({ flowId: "forced-a", isDefault: 2, position: 1 }),
      makeFlow({ flowId: "reg-a", isDefault: 0, position: 0 }),
      makeFlow({ flowId: "def-b", isDefault: 1, position: 2 }),
      makeFlow({ flowId: "def-a", isDefault: 1, position: 1 }),
    ];
    const bundle = compileClickKernelBundle({
      campaignId: "59",
      epoch: "v1",
      state: "active",
      flowRotation: "weighted",
      defaultOfferId: "offer-def-a",
      defaultSourceId: "",
      flows,
      offers,
    });

    const decision = evaluateClickKernel(bundle, { clickId: "clk-1", input: makeInput() });
    const priorityPick = selectFlowByPriority(flows, flows, "weighted", "clk-1");
    expect(decision.flowId).toBe("forced-a");
    expect(priorityPick?.flowId).toBe(decision.flowId);
    expect(selectFirstForcedFlow(flows)?.flowId).toBe("forced-a");
    expect(selectFirstDefaultFlow(flows)?.flowId).toBe("def-a");
  });

  it.each(["weighted", "sequential", "random"] as const)(
    "matches 100% across %s rotation for 10 click seeds",
    (rotation) => {
      const flows = [
        makeFlow({ flowId: "reg-b", isDefault: 0, position: 2, weight: 70 }),
        makeFlow({ flowId: "reg-a", isDefault: 0, position: 1, weight: 30 }),
        makeFlow({ flowId: "def-a", isDefault: 1, position: 5 }),
      ];
      const bundle = compileClickKernelBundle({
        campaignId: "59",
        epoch: "v1",
        state: "active",
        flowRotation: rotation,
        defaultOfferId: "offer-def-a",
        defaultSourceId: "",
        flows,
        offers,
      });

      for (let i = 0; i < 10; i++) {
        const clickId = `parity-seed-${rotation}-${i}`;
        const decision = evaluateClickKernel(bundle, { clickId, input: makeInput() });
        const routePick = selectRegularFlowByRotation(
          flows.filter((f) => f.isDefault === 0),
          rotation,
          clickId,
        );
        expect(decision.flowId).toBe(routePick?.flowId);
      }
    },
  );

  it("handles directUrl, send_to_campaign action, paired rows, default fallback, capped offer, and blocked kill-switch", () => {
    const usFilter = JSON.stringify({
      version: 2,
      mode: "AND",
      rows: [{ type: "country", mode: "IS", values: ["US"] }],
    });
    const gbFilter = JSON.stringify({
      version: 2,
      mode: "AND",
      rows: [{ type: "country", mode: "IS", values: ["GB"] }],
    });
    const deFilter = JSON.stringify({
      version: 2,
      mode: "AND",
      rows: [{ type: "country", mode: "IS", values: ["DE"] }],
    });

    const flows = [
      makeFlow({ flowId: "direct-us", filters: usFilter, directUrl: "https://direct.example/go", offerId: null }),
      makeFlow({ flowId: "transfer-gb", filters: gbFilter, actionType: "send_to_campaign", offerId: null }),
      makeFlow({ flowId: "capped-de", filters: deFilter, offerId: "offer-capped" }),
      makeFlow({ flowId: "def-b", isDefault: 1, position: 2 }),
      makeFlow({ flowId: "def-a", isDefault: 1, position: 1 }),
      makeFlow({ flowId: "def-inactive", isDefault: 1, position: 0, state: "disabled" }),
    ];
    const bundle = compileClickKernelBundle({
      campaignId: "59",
      epoch: "v1",
      state: "active",
      flowRotation: "sequential",
      defaultOfferId: "offer-def-a",
      defaultSourceId: "",
      flows,
      offers,
    });

    expect(evaluateClickKernel(bundle, { clickId: "c1", input: makeInput("US") })).toMatchObject({
      outcome: "direct",
      flowId: "direct-us",
      directUrl: "https://direct.example/go",
    });
    expect(evaluateClickKernel(bundle, { clickId: "c2", input: makeInput("GB") })).toMatchObject({
      outcome: "action",
      flowId: "transfer-gb",
      actionType: "send_to_campaign",
    });
    expect(evaluateClickKernel(bundle, { clickId: "c3", input: makeInput("DE") })).toMatchObject({
      outcome: "not_found",
      flowId: "capped-de",
      reason: "offer_capped",
    });
    expect(evaluateClickKernel(bundle, { clickId: "c4", input: makeInput("JP") })).toMatchObject({
      outcome: "offer",
      flowId: "def-a",
      offerId: "offer-def-a",
    });
    expect(
      evaluateClickKernel(bundle, {
        clickId: "c5",
        input: makeInput("JP"),
        blockedOfferIds: new Set(["offer-def-a"]),
      }),
    ).toMatchObject({
      outcome: "not_found",
      reason: "offer_blocked",
    });
  });
});
