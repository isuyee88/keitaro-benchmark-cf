import { describe, expect, it, vi } from "vitest";
import { normalizeClickInput } from "./click-input";
import {
  isClickKernelShadowEnabled,
  runClickKernelShadowCompare,
  type ClickKernelShadowEvent,
} from "./click-kernel-shadow";
import type { LiveConfig } from "./live-config-cache";

function makeLiveConfig(): LiveConfig {
  return {
    campaign: {
      campaignId: "camp-shadow-1",
      state: "active",
      defaultSourceId: "src-1",
      listMode: "blacklist",
      blacklist: [],
      whitelist: [],
      blockRedirect: "",
      flowRotation: "weighted",
    },
    flows: [
      {
        flowId: "flow-us",
        campaignId: "camp-shadow-1",
        offerId: "offer-us",
        landingId: null,
        isDefault: 0,
        state: "active",
        filters: JSON.stringify({ version: 2, mode: "AND", rows: [{ type: "country", mode: "IS", values: ["US"] }] }),
        weight: 100,
        position: 0,
        collectClicks: true,
      },
    ],
    defaultOfferId: "offer-default",
    uncappedOffers: {
      "offer-us": {
        offerId: "offer-us",
        url: "https://merchant.example/us?subid={subid}",
        status: "active",
        redirectType: "302",
      },
      "offer-default": {
        offerId: "offer-default",
        url: "https://merchant.example/default?subid={subid}",
        status: "active",
        redirectType: "302",
      },
    },
  } as unknown as LiveConfig;
}

describe("click-kernel-shadow (Phase 3 zero-side-effect shadow adapter)", () => {
  it("stays off by default and enables only when CLICK_KERNEL_MODE=shadow (not canary)", () => {
    expect(isClickKernelShadowEnabled({})).toBe(false);
    expect(isClickKernelShadowEnabled({ CLICK_KERNEL_MODE: "off" })).toBe(false);
    expect(isClickKernelShadowEnabled({ CLICK_KERNEL_MODE: "shadow" })).toBe(true);
    expect(isClickKernelShadowEnabled({ CLICK_KERNEL_MODE: "SHADOW" })).toBe(true);
    expect(isClickKernelShadowEnabled({ CLICK_KERNEL_MODE: "canary" })).toBe(false);
  });

  it("compares legacy decision against compiled click-kernel bundle and emits structured diff telemetry", () => {
    const events: ClickKernelShadowEvent[] = [];
    const input = normalizeClickInput({
      url: new URL("https://p.isuyee.com/c/camp-shadow-1"),
      headers: new Headers({ "user-agent": "Mozilla/5.0" }),
      cf: { country: "US" },
      ip: "203.0.113.10",
    });

    const matched = runClickKernelShadowCompare({
      campaignId: "camp-shadow-1",
      clickId: "clk-shadow-1",
      liveConfig: makeLiveConfig(),
      input,
      legacy: {
        outcome: "offer",
        flowId: "flow-us",
        offerId: "offer-us",
        landingId: null,
        directUrl: null,
        actionType: null,
      },
      emit: (ev) => events.push(ev),
    });

    expect(matched?.matched).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe("click_kernel_shadow_diff");
    expect(events[0].matched).toBe(true);
    expect(events[0].mismatchedFields).toEqual([]);

    const mismatched = runClickKernelShadowCompare({
      campaignId: "camp-shadow-1",
      clickId: "clk-shadow-2",
      liveConfig: makeLiveConfig(),
      input,
      legacy: {
        outcome: "offer",
        flowId: "flow-legacy-other",
        offerId: "offer-default",
        landingId: null,
        directUrl: null,
        actionType: null,
      },
      emit: (ev) => events.push(ev),
    });

    expect(mismatched?.matched).toBe(false);
    expect(mismatched?.mismatchedFields).toEqual(["flowId", "offerId"]);
    expect(events[1].matched).toBe(false);
    expect(events[1].mismatchedFields).toEqual(["flowId", "offerId"]);
  });

  it("evaluates uniqueness flow rules accurately when filterDeps.unique is supplied (#1746 C3-7)", () => {
    const events: ClickKernelShadowEvent[] = [];
    const cfg = makeLiveConfig()!;
    cfg.flows[0].filters = JSON.stringify({
      version: 2,
      mode: "AND",
      rows: [{ type: "uniqueness", mode: "IS", values: ["true"] }],
    });
    const input = normalizeClickInput({
      url: new URL("https://p.isuyee.com/c/camp-shadow-1"),
      headers: new Headers({ "user-agent": "Mozilla/5.0" }),
      cf: { country: "US" },
    });

    const withoutDeps = runClickKernelShadowCompare({
      campaignId: "camp-shadow-1",
      clickId: "clk-uniq-1",
      liveConfig: cfg,
      input,
      legacy: {
        outcome: "offer",
        flowId: "flow-us",
        offerId: "offer-us",
        landingId: null,
        directUrl: null,
        actionType: null,
      },
      emit: (ev) => events.push(ev),
    });
    expect(withoutDeps?.matched).toBe(false);

    const withDeps = runClickKernelShadowCompare({
      campaignId: "camp-shadow-1",
      clickId: "clk-uniq-2",
      liveConfig: cfg,
      input,
      filterDeps: { unique: true },
      legacy: {
        outcome: "offer",
        flowId: "flow-us",
        offerId: "offer-us",
        landingId: null,
        directUrl: null,
        actionType: null,
      },
      emit: (ev) => events.push(ev),
    });
    expect(withDeps?.matched).toBe(true);
    expect(events[1].mismatchedFields).toEqual([]);
  });

  it("never throws when liveConfig is missing or emitter throws (strict zero side-effect)", () => {
    const emit = vi.fn(() => {
      throw new Error("logger down");
    });
    const input = normalizeClickInput({
      url: new URL("https://p.isuyee.com/c/camp-shadow-1"),
      headers: new Headers(),
      cf: {},
    });
    expect(() =>
      runClickKernelShadowCompare({
        campaignId: "camp-shadow-1",
        clickId: "clk-3",
        liveConfig: null,
        input,
        legacy: {
          outcome: "not_found",
          flowId: null,
          offerId: null,
          landingId: null,
          directUrl: null,
          actionType: null,
        },
        emit,
      }),
    ).not.toThrow();
    expect(emit).not.toHaveBeenCalled();
  });
});
