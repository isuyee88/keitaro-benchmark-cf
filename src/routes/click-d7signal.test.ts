import { expect, describe, it } from "vitest";
import { d7ZeroSignal } from "./click";
import type { ClickAnalyticsRow } from "../lib/ae";

describe("d7ZeroSignal (#1091 observability)", () => {
  const row = (over: Partial<ClickAnalyticsRow> = {}): ClickAnalyticsRow =>
    ({
      campaignId: "c1",
      clickId: "clk-1",
      offerId: "o1",
      flowId: "f1",
      sourceId: "s1",
      subId: "",
      country: "PH",
      device: "mobile",
      os: "android",
      browser: "chrome",
      isBot: "0",
      referrer: "",
      ts: "2026-12-08T00:00:00Z",
      isUnique: 1,
      cost: 0,
      revenue: 0,
      context: { outboundAction: "redirect", cfgSrc: "memo", capSrc: "memo" },
      ...over,
    }) as ClickAnalyticsRow;
  const ctx = { hasExecutionCtx: true, ipReputationSettled: false };

  it("returns null when bridgeTimeMs is a positive number", () => {
    expect(d7ZeroSignal(row({ bridgeTimeMs: 23 }), ctx)).toBeNull();
    expect(d7ZeroSignal(row({ bridgeTimeMs: 1 }), ctx)).toBeNull();
  });
  it("signals when bridgeTimeMs is 0 with an outbound action", () => {
    const sig = d7ZeroSignal(row({ bridgeTimeMs: 0, httpStatus: 302 }), ctx) as Record<string, unknown>;
    expect(sig.event).toBe("click_d7_zero");
    expect(sig.clickId).toBe("clk-1");
    expect(sig.cfgSrc).toBe("memo");
    expect(sig.capSrc).toBe("memo");
    expect(sig.bridgeTimeMs).toBe(0);
    expect(sig.ipReputationSettled).toBe(false);
    expect(sig.hasExecutionCtx).toBe(true);
  });
  it("signals when bridgeTimeMs is absent with an outbound action", () => {
    expect(d7ZeroSignal(row(), ctx)).toMatchObject({ event: "click_d7_zero", bridgeTimeMs: undefined });
  });
  it("returns null (no TTB semantics) for rows without outboundAction (blocked/parent)", () => {
    expect(d7ZeroSignal(row({ context: {} }), ctx)).toBeNull();
  });
});
