import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeClickInput } from "./click-input";
import {
  parseBlockedOfferIds,
  resetClickKernelFlagsMemo,
  resolveRuntimeClickKernelFlags,
  trySelectFlowWithClickKernel,
  trySelectFlowWithClickKernelFromKv,
} from "./click-kernel-canary";
import { resetClickKernelBundleL0 } from "./click-kernel-store";
import type { LiveConfig } from "./live-config-cache";
import type { FlagshipBindingLike } from "../core/click-kernel";

afterEach(() => {
  resetClickKernelFlagsMemo();
  resetClickKernelBundleL0();
});

function deferredFlag() {
  let resolve!: (value: { flagKey: string; value: unknown }) => void;
  const promise = new Promise<{ flagKey: string; value: unknown }>((resolveFn) => {
    resolve = resolveFn;
  });
  return { promise, resolve };
}

function makeLiveConfig(): LiveConfig {
  return {
    campaign: {
      id: "59",
      state: "active",
      flow_rotation: "weighted",
      default_offer_id: "offer-default",
      default_source_id: "src-1",
    },
    campaignConfig: {
      campaignId: "59",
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
        campaignId: "59",
        offerId: "offer-us",
        landingId: null,
        isDefault: 0,
        state: "active",
        filters: JSON.stringify({ version: 2, mode: "AND", rows: [{ type: "country", mode: "IS", values: ["US"] }] }),
        weight: 100,
        position: 0,
        collectClicks: true,
      },
      {
        flowId: "flow-default",
        campaignId: "59",
        offerId: "offer-default",
        landingId: null,
        isDefault: 1,
        state: "active",
        filters: null,
        weight: 100,
        position: 1,
        collectClicks: true,
      },
    ],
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

describe("click-kernel-canary (Phase 3 canary execution adapter)", () => {
  it("returns null when campaign is not in canary mode or not listed in CLICK_KERNEL_CANARY_CAMPAIGNS", () => {
    const input = normalizeClickInput({
      url: new URL("https://p.isuyee.com/c/59"),
      headers: new Headers({ "user-agent": "Mozilla/5.0" }),
      cf: { country: "US" },
    });
    expect(
      trySelectFlowWithClickKernel({
        env: { CLICK_KERNEL_MODE: "shadow", CLICK_KERNEL_CANARY_CAMPAIGNS: "59" },
        campaignId: "59",
        clickId: "clk-1",
        liveConfig: makeLiveConfig(),
        input,
        flows: makeLiveConfig()!.flows,
      }),
    ).toBeNull();

    expect(
      trySelectFlowWithClickKernel({
        env: { CLICK_KERNEL_MODE: "canary", CLICK_KERNEL_CANARY_CAMPAIGNS: "61" },
        campaignId: "59",
        clickId: "clk-1",
        liveConfig: makeLiveConfig(),
        input,
        flows: makeLiveConfig()!.flows,
      }),
    ).toBeNull();
  });

  it("selects flow via 0-D1 click-kernel when canary matches and respects blockedOfferIds kill-switch", () => {
    const live = makeLiveConfig()!;
    const inputUs = normalizeClickInput({
      url: new URL("https://p.isuyee.com/c/59"),
      headers: new Headers({ "user-agent": "Mozilla/5.0" }),
      cf: { country: "US" },
    });

    const served = trySelectFlowWithClickKernel({
      env: { CLICK_KERNEL_MODE: "canary", CLICK_KERNEL_CANARY_CAMPAIGNS: "59" },
      campaignId: "59",
      clickId: "clk-us",
      liveConfig: live,
      input: inputUs,
      flows: live.flows,
    });
    expect(served?.handled).toBe(true);
    expect(served?.selectedFlow?.flowId).toBe("flow-us");
    expect(served?.decision.offerId).toBe("offer-us");

    // Emergency kill-switch blocks offer-us -> fail-closed (no selectedFlow)
    const blocked = trySelectFlowWithClickKernel({
      env: {
        CLICK_KERNEL_MODE: "canary",
        CLICK_KERNEL_CANARY_CAMPAIGNS: "59",
        CLICK_KERNEL_BLOCKED_OFFERS: "offer-us",
      },
      campaignId: "59",
      clickId: "clk-us-blocked",
      liveConfig: live,
      input: inputUs,
      flows: live.flows,
    });
    expect(blocked?.handled).toBe(true);
    expect(blocked?.selectedFlow).toBeUndefined();
    expect(blocked?.decision.outcome).toBe("not_found");
    expect(blocked?.decision.reason).toBe("offer_blocked");
  });

  it("parses CLICK_KERNEL_BLOCKED_OFFERS safely", () => {
    expect(Array.from(parseBlockedOfferIds(undefined))).toEqual([]);
    expect(Array.from(parseBlockedOfferIds(" 101, 202 , 101 "))).toEqual(["101", "202"]);
  });

  it("readCanaryBundleFromKv reads precompiled single-key bundle from KV with L0 memo reuse", async () => {
    const { compileClickKernelBundle } = await import("../core/click-kernel");
    const { publishClickKernelBundle, resetClickKernelBundleL0 } = await import("./click-kernel-store");
    const { readCanaryBundleFromKv } = await import("./click-kernel-canary");

    resetClickKernelBundleL0();
    const store = new Map<string, string>();
    const kv = {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => {
        store.set(k, v);
      },
      delete: async (k: string) => {
        store.delete(k);
      },
    };
    const live = makeLiveConfig()!;
    const bundle = compileClickKernelBundle({
      campaignId: "59",
      epoch: "v1:ep1",
      state: "active",
      flowRotation: "weighted",
      defaultOfferId: "offer-default",
      defaultSourceId: "src-1",
      flows: live.flows,
      offers: [
        {
          offerId: "offer-us",
          url: "https://merchant.example/us?subid={subid}",
          status: "active",
          redirectType: "302",
          capped: false,
        },
      ],
    });
    await publishClickKernelBundle(kv, bundle, 300);
    resetClickKernelBundleL0();

    const first = await readCanaryBundleFromKv(kv, "59", "v1:ep1");
    expect(first.source).toBe("kv");
    expect(first.bundle?.campaignId).toBe("59");

    const second = await readCanaryBundleFromKv(kv, "59", "v1:ep1");
    expect(second.source).toBe("memo");
    expect(second.bundle?.epoch).toBe("v1:ep1");
  });

  it("compileBundleFromLiveConfig produces canonical bundle and reuses precompiled bundle in canary evaluation", async () => {
    const live = makeLiveConfig()!;
    const { compileBundleFromLiveConfig } = await import("./click-kernel-canary");
    const bundle = compileBundleFromLiveConfig("59", "epoch-42", live);
    expect(bundle.campaignId).toBe("59");
    expect(bundle.epoch).toBe("epoch-42");
    expect(bundle.flows).toHaveLength(2);
    expect(bundle.offers["offer-us"]?.url).toBe("https://merchant.example/us?subid={subid}");

    const inputUs = normalizeClickInput({
      url: new URL("https://p.isuyee.com/c/59"),
      headers: new Headers({ "user-agent": "Mozilla/5.0" }),
      cf: { country: "US" },
    });
    const res = trySelectFlowWithClickKernel({
      env: { CLICK_KERNEL_MODE: "canary", CLICK_KERNEL_CANARY_CAMPAIGNS: "59" },
      campaignId: "59",
      clickId: "clk-precompiled",
      liveConfig: live,
      bundle,
      input: inputUs,
      flows: live.flows,
    });
    expect(res?.handled).toBe(true);
    expect(res?.selectedFlow?.flowId).toBe("flow-us");
  });

  it("trySelectFlowWithClickKernelFromKv prefers precompiled KV bundle and falls back to liveConfig when miss", async () => {
    const { compileClickKernelBundle } = await import("../core/click-kernel");
    const { publishClickKernelBundle, resetClickKernelBundleL0 } = await import("./click-kernel-store");
    const { trySelectFlowWithClickKernelFromKv } = await import("./click-kernel-canary");

    resetClickKernelBundleL0();
    const store = new Map<string, string>();
    const kv = {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => {
        store.set(k, v);
      },
      delete: async (k: string) => {
        store.delete(k);
      },
    };
    const live = makeLiveConfig()!;
    const bundle = compileClickKernelBundle({
      campaignId: "59",
      epoch: "v2:ep2",
      state: "active",
      flowRotation: "weighted",
      defaultOfferId: "offer-default",
      defaultSourceId: "src-1",
      flows: live.flows,
      offers: [
        {
          offerId: "offer-us",
          url: "https://merchant.example/us?subid={subid}",
          status: "active",
          redirectType: "302",
          capped: false,
        },
      ],
    });
    await publishClickKernelBundle(kv, bundle, 300);

    const inputUs = normalizeClickInput({
      url: new URL("https://p.isuyee.com/c/59"),
      headers: new Headers({ "user-agent": "Mozilla/5.0" }),
      cf: { country: "US" },
    });

    const hitRes = await trySelectFlowWithClickKernelFromKv({
      env: { CLICK_KERNEL_MODE: "canary", CLICK_KERNEL_CANARY_CAMPAIGNS: "59" },
      kv,
      epoch: "v2:ep2",
      campaignId: "59",
      clickId: "clk-kv-hit",
      liveConfig: live,
      input: inputUs,
      flows: live.flows,
    });
    expect(hitRes?.handled).toBe(true);
    expect(hitRes?.bundleSource).toBe("memo");
    expect(hitRes?.selectedFlow?.flowId).toBe("flow-us");

    const fallbackRes = await trySelectFlowWithClickKernelFromKv({
      env: { CLICK_KERNEL_MODE: "canary", CLICK_KERNEL_CANARY_CAMPAIGNS: "59" },
      kv,
      epoch: "missing-epoch",
      campaignId: "59",
      clickId: "clk-kv-miss",
      liveConfig: live,
      input: inputUs,
      flows: live.flows,
    });
    expect(fallbackRes?.handled).toBe(true);
    expect(fallbackRes?.bundleSource).toBe("compiled");
    expect(fallbackRes?.selectedFlow?.flowId).toBe("flow-us");
  });

  it("resolveBundleEpochFromConfigReads derives bundle epoch from version and optional token", async () => {
    const { resolveBundleEpochFromConfigReads } = await import("./click-kernel-canary");
    expect(
      resolveBundleEpochFromConfigReads({
        version: { state: "l1", token: "v2" },
        epoch: { state: "l1", token: "ep2" },
      }),
    ).toBe("v2:ep2");
    expect(
      resolveBundleEpochFromConfigReads({
        version: { state: "memo", token: "v3" },
        epoch: { state: "memo", token: null },
      }),
    ).toBe("v3");
    expect(resolveBundleEpochFromConfigReads({ version: { state: "miss" } })).toBeNull();
  });

  it("resolves Flagship env.FLAGS binding with single getObjectValue call and safe env fallback", async () => {
    const live = makeLiveConfig()!;
    const inputUs = normalizeClickInput({
      url: new URL("https://p.isuyee.com/c/59"),
      headers: new Headers({ "user-agent": "Mozilla/5.0" }),
      cf: { country: "US" },
    });
    const getObjectDetails = vi.fn(async (_flagKey: string, _defaultValue: unknown) => ({
      flagKey: "click-kernel-routing",
      value: {
        mode: "canary",
        canaryCampaignIds: ["59"],
        blockedOfferIds: ["offer-us"],
      },
      reason: "static",
    })) as unknown as FlagshipBindingLike["getObjectDetails"];

    const resolved = await resolveRuntimeClickKernelFlags({
      env: {
        FLAGS: { getObjectDetails },
        CLICK_KERNEL_MODE: "off",
        CLICK_KERNEL_CANARY_CAMPAIGNS: "",
        CLICK_KERNEL_BLOCKED_OFFERS: "",
      },
      campaignId: "59",
      host: "p.isuyee.com",
      country: "US",
    });
    expect(resolved.source).toBe("flagship");
    expect(resolved.flags).toEqual({
      mode: "canary",
      canaryCampaignIds: ["59"],
      blockedOfferIds: ["offer-us"],
    });
    expect(getObjectDetails).toHaveBeenCalledTimes(1);

    const selection = await trySelectFlowWithClickKernelFromKv({
      env: {
        FLAGS: { getObjectDetails },
        CLICK_KERNEL_MODE: "off",
      },
      kv: null,
      campaignId: "59",
      clickId: "clk-flagship-1",
      liveConfig: live,
      input: inputUs,
      flows: live.flows,
      flagshipContext: { host: "p.isuyee.com", country: "US" },
    });
    expect(selection?.handled).toBe(true);
    expect(selection?.decision.outcome).toBe("not_found");
    expect(selection?.decision.reason).toBe("offer_blocked");
  });

  it("memoizes real Flagship flag evaluations per context and resets on demand", async () => {
    const getObjectDetails = vi.fn(async () => ({
      flagKey: "click-kernel-routing",
      value: { mode: "canary", canaryCampaignIds: ["59"], blockedOfferIds: [] },
      reason: "static",
    })) as unknown as FlagshipBindingLike["getObjectDetails"];
    const env = { FLAGS: { getObjectDetails }, CLICK_KERNEL_MODE: "off" };

    const first = await resolveRuntimeClickKernelFlags({
      env,
      campaignId: "59",
      host: "p.isuyee.com",
      country: "US",
    });
    expect(first.source).toBe("flagship");
    const second = await resolveRuntimeClickKernelFlags({
      env,
      campaignId: "59",
      host: "p.isuyee.com",
      country: "US",
    });
    expect(second).toEqual(first);
    expect(getObjectDetails).toHaveBeenCalledTimes(1);

    await resolveRuntimeClickKernelFlags({ env, campaignId: "59", host: "p.isuyee.com", country: "DE" });
    expect(getObjectDetails).toHaveBeenCalledTimes(2);

    resetClickKernelFlagsMemo();
    await resolveRuntimeClickKernelFlags({ env, campaignId: "59", host: "p.isuyee.com", country: "US" });
    expect(getObjectDetails).toHaveBeenCalledTimes(3);
  });

  it("dedupes concurrent Flagship evaluations for the same context", async () => {
    const gate = deferredFlag();
    const getObjectDetails = vi.fn(() => gate.promise) as unknown as FlagshipBindingLike["getObjectDetails"];
    const env = { FLAGS: { getObjectDetails }, CLICK_KERNEL_MODE: "off" };
    const a = resolveRuntimeClickKernelFlags({ env, campaignId: "59", host: "h", country: "US" });
    const b = resolveRuntimeClickKernelFlags({ env, campaignId: "59", host: "h", country: "US" });
    gate.resolve({
      flagKey: "click-kernel-routing",
      value: { mode: "canary", canaryCampaignIds: ["59"], blockedOfferIds: [] },
    });
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra.source).toBe("flagship");
    expect(rb).toEqual(ra);
    expect(getObjectDetails).toHaveBeenCalledTimes(1);
  });

  it("does not cache fallback results so env changes apply immediately", async () => {
    const getObjectDetails = vi.fn(async () => ({
      flagKey: "click-kernel-routing",
      value: {},
      errorCode: "flag_not_found",
    })) as unknown as FlagshipBindingLike["getObjectDetails"];
    const env = {
      FLAGS: { getObjectDetails },
      CLICK_KERNEL_MODE: "canary",
      CLICK_KERNEL_CANARY_CAMPAIGNS: "59",
      CLICK_KERNEL_BLOCKED_OFFERS: "",
    };
    const first = await resolveRuntimeClickKernelFlags({ env, campaignId: "59", host: "h", country: "US" });
    expect(first.source).toBe("fallback");
    const second = await resolveRuntimeClickKernelFlags({ env, campaignId: "59", host: "h", country: "US" });
    expect(second.source).toBe("fallback");
    expect(getObjectDetails).toHaveBeenCalledTimes(2);
  });

  it("discards an in-flight Flagship result after reset", async () => {
    const gate = deferredFlag();
    const getObjectDetails = vi.fn(() => gate.promise) as unknown as FlagshipBindingLike["getObjectDetails"];
    const env = { FLAGS: { getObjectDetails }, CLICK_KERNEL_MODE: "off" };
    const pending = resolveRuntimeClickKernelFlags({ env, campaignId: "59", host: "h", country: "US" });
    resetClickKernelFlagsMemo();
    gate.resolve({
      flagKey: "click-kernel-routing",
      value: { mode: "canary", canaryCampaignIds: ["59"], blockedOfferIds: [] },
    });
    await pending;
    const next = await resolveRuntimeClickKernelFlags({ env, campaignId: "59", host: "h", country: "US" });
    expect(next.source).toBe("flagship");
    expect(getObjectDetails).toHaveBeenCalledTimes(2);
  });

  it("times out a slow cold Flagship binding to env flags, then warms memo when the real eval resolves", async () => {
    const gate = deferredFlag();
    const getObjectDetails = vi.fn(() => gate.promise) as unknown as FlagshipBindingLike["getObjectDetails"];
    const env = {
      FLAGS: { getObjectDetails },
      CLICK_KERNEL_MODE: "canary",
      CLICK_KERNEL_CANARY_CAMPAIGNS: "59",
      CLICK_KERNEL_BLOCKED_OFFERS: "",
    };
    const started = Date.now();
    const first = await resolveRuntimeClickKernelFlags({
      env,
      campaignId: "59",
      host: "p.isuyee.com",
      country: "US",
      flagTimeoutMs: 10,
    });
    expect(first.source).toBe("fallback");
    expect(first.flags).toMatchObject({ mode: "canary", canaryCampaignIds: ["59"] });
    expect(Date.now() - started).toBeLessThan(500);
    // 在途 Flagship 求值继续完成并回填 memo；后续调用不再超时/不再重复调用 binding。
    gate.resolve({
      flagKey: "click-kernel-routing",
      value: { mode: "canary", canaryCampaignIds: ["59"], blockedOfferIds: ["77"] },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = await resolveRuntimeClickKernelFlags({
      env,
      campaignId: "59",
      host: "p.isuyee.com",
      country: "US",
      flagTimeoutMs: 10,
    });
    expect(second.source).toBe("flagship");
    expect(second.flags.blockedOfferIds).toEqual(["77"]);
    expect(getObjectDetails).toHaveBeenCalledTimes(1);
  });

  it("isolates TieredCache instances per Flagship binding via WeakMap and shares Singleflight across concurrent cold timeouts", async () => {
    const gateA = deferredFlag();
    const getA = vi.fn(() => gateA.promise) as unknown as FlagshipBindingLike["getObjectDetails"];
    const getB = vi.fn(async () => ({
      flagKey: "click-kernel-routing",
      value: { mode: "canary", canaryCampaignIds: ["59"], blockedOfferIds: ["99"] },
      reason: "static",
    })) as unknown as FlagshipBindingLike["getObjectDetails"];
    const envA = { FLAGS: { getObjectDetails: getA }, CLICK_KERNEL_MODE: "off" };
    const envB = { FLAGS: { getObjectDetails: getB }, CLICK_KERNEL_MODE: "off" };

    // Two concurrent cold requests on binding A both time out to fallback, sharing 1 Singleflight call.
    const [t1, t2] = await Promise.all([
      resolveRuntimeClickKernelFlags({ env: envA, campaignId: "59", host: "h", country: "US", flagTimeoutMs: 10 }),
      resolveRuntimeClickKernelFlags({ env: envA, campaignId: "59", host: "h", country: "US", flagTimeoutMs: 10 }),
    ]);
    expect(t1.source).toBe("fallback");
    expect(t2.source).toBe("fallback");
    expect(getA).toHaveBeenCalledTimes(1);

    // Distinct binding B is isolated via WeakMap and resolves independently.
    const resB = await resolveRuntimeClickKernelFlags({ env: envB, campaignId: "59", host: "h", country: "US" });
    expect(resB.source).toBe("flagship");
    expect(resB.flags.blockedOfferIds).toEqual(["99"]);
    expect(getB).toHaveBeenCalledTimes(1);

    // Once binding A finishes in background, its TieredCache L0 serves the flagship result without leaking to/from B.
    gateA.resolve({
      flagKey: "click-kernel-routing",
      value: { mode: "canary", canaryCampaignIds: ["59"], blockedOfferIds: ["11"] },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const resA = await resolveRuntimeClickKernelFlags({ env: envA, campaignId: "59", host: "h", country: "US" });
    expect(resA.source).toBe("flagship");
    expect(resA.flags.blockedOfferIds).toEqual(["11"]);
    expect(getA).toHaveBeenCalledTimes(1);
  });

  it("compiles the bundle locally from liveConfig on a cold isolate without paying a KV read (#1510)", async () => {
    const live = makeLiveConfig()!;
    const kv = {
      get: vi.fn(async () => {
        throw new Error("cold select-flow must not read the kernel bundle from KV when liveConfig is ready");
      }),
      put: vi.fn(async () => {}),
      delete: vi.fn(async () => {}),
    };
    const inputUs = normalizeClickInput({
      url: new URL("https://p.isuyee.com/c/59"),
      headers: new Headers({ "user-agent": "Mozilla/5.0" }),
      cf: { country: "US" },
    });
    const base = {
      env: { CLICK_KERNEL_MODE: "canary", CLICK_KERNEL_CANARY_CAMPAIGNS: "59" },
      kv,
      epoch: "v2:ep2",
      campaignId: "59",
      liveConfig: live,
      input: inputUs,
      flows: live.flows,
    };

    // 反例：旧实现在 L0 miss 时会先 await 跨区 KV（冷 colo 160–240ms）；
    // 现实现应在 liveConfig 可用时本地编译并直接裁决。
    const cold = await trySelectFlowWithClickKernelFromKv({ ...base, clickId: "clk-cold-compile" });
    expect(cold?.handled).toBe(true);
    expect(cold?.bundleSource).toBe("compiled");
    expect(cold?.selectedFlow?.flowId).toBe("flow-us");
    expect(kv.get).not.toHaveBeenCalled();

    // 同 isolate 后续点击：编译结果回填 L0 → memo（0 KV、0 重编译）。
    const warm = await trySelectFlowWithClickKernelFromKv({ ...base, clickId: "clk-cold-compile-2" });
    expect(warm?.handled).toBe(true);
    expect(warm?.bundleSource).toBe("memo");
    expect(warm?.selectedFlow?.flowId).toBe("flow-us");
    expect(kv.get).not.toHaveBeenCalled();
  });

  it("recompiles when the config epoch changes and never serves a stale bundle across epochs", async () => {
    const live = makeLiveConfig()!;
    const kv = {
      get: vi.fn(async () => null),
      put: vi.fn(async () => {}),
      delete: vi.fn(async () => {}),
    };
    const inputUs = normalizeClickInput({
      url: new URL("https://p.isuyee.com/c/59"),
      headers: new Headers({ "user-agent": "Mozilla/5.0" }),
      cf: { country: "US" },
    });
    const base = {
      env: { CLICK_KERNEL_MODE: "canary", CLICK_KERNEL_CANARY_CAMPAIGNS: "59" },
      kv,
      campaignId: "59",
      input: inputUs,
    };

    const first = await trySelectFlowWithClickKernelFromKv({
      ...base,
      epoch: "v2:ep1",
      clickId: "clk-epoch-1",
      liveConfig: live,
      flows: live.flows,
    });
    expect(first?.bundleSource).toBe("compiled");
    expect(first?.selectedFlow?.flowId).toBe("flow-us");

    // 编辑后 US flow 被移除，只剩默认 flow；新 epoch 必须重新编译，不能复用旧代 L0。
    const edited = {
      ...live,
      flows: live.flows.filter((flow) => flow.flowId !== "flow-us"),
    } as NonNullable<LiveConfig>;
    const next = await trySelectFlowWithClickKernelFromKv({
      ...base,
      epoch: "v2:ep2",
      clickId: "clk-epoch-2",
      liveConfig: edited,
      flows: edited.flows,
    });
    expect(next?.bundleSource).toBe("compiled");
    expect(next?.selectedFlow?.flowId).toBe("flow-default");
    expect(kv.get).not.toHaveBeenCalled();
  });

  it("falls back to the KV bundle when liveConfig is unavailable and keeps kv/memo/miss semantics", async () => {
    const { compileClickKernelBundle } = await import("../core/click-kernel");
    const { publishClickKernelBundle } = await import("./click-kernel-store");
    resetClickKernelBundleL0();
    const store = new Map<string, string>();
    const kv = {
      get: vi.fn(async (k: string) => store.get(k) ?? null),
      put: vi.fn(async (k: string, v: string) => {
        store.set(k, v);
      }),
      delete: vi.fn(async (k: string) => {
        store.delete(k);
      }),
    };
    const live = makeLiveConfig()!;
    const bundle = compileClickKernelBundle({
      campaignId: "59",
      epoch: "v2:ep2",
      state: "active",
      flowRotation: "weighted",
      defaultOfferId: "offer-default",
      defaultSourceId: "src-1",
      flows: live.flows,
      offers: [
        {
          offerId: "offer-us",
          url: "https://merchant.example/us?subid={subid}",
          status: "active",
          redirectType: "302",
          capped: false,
        },
      ],
    });
    await publishClickKernelBundle(kv, bundle, 300);
    resetClickKernelBundleL0();

    const inputUs = normalizeClickInput({
      url: new URL("https://p.isuyee.com/c/59"),
      headers: new Headers({ "user-agent": "Mozilla/5.0" }),
      cf: { country: "US" },
    });
    const base = {
      env: { CLICK_KERNEL_MODE: "canary", CLICK_KERNEL_CANARY_CAMPAIGNS: "59" },
      kv,
      campaignId: "59",
      clickId: "clk-live-missing",
      liveConfig: null,
      input: inputUs,
      flows: live.flows,
    };

    const fromKv = await trySelectFlowWithClickKernelFromKv({ ...base, epoch: "v2:ep2" });
    expect(fromKv?.handled).toBe(true);
    expect(fromKv?.bundleSource).toBe("kv");
    expect(fromKv?.selectedFlow?.flowId).toBe("flow-us");

    const fromMemo = await trySelectFlowWithClickKernelFromKv({
      ...base,
      epoch: "v2:ep2",
      clickId: "clk-live-missing-2",
    });
    expect(fromMemo?.bundleSource).toBe("memo");

    // liveConfig 不可用且 KV miss → 无快照可编译 → 返回 null（回落旧选流路径）。
    const missing = await trySelectFlowWithClickKernelFromKv({
      ...base,
      epoch: "v9:ep9",
      clickId: "clk-live-missing-3",
    });
    expect(missing).toBeNull();
  });

  it("falls back to the KV bundle when local compilation cannot produce a valid bundle", async () => {
    const { compileClickKernelBundle } = await import("../core/click-kernel");
    const { publishClickKernelBundle } = await import("./click-kernel-store");
    resetClickKernelBundleL0();
    const store = new Map<string, string>();
    const kv = {
      get: vi.fn(async (k: string) => store.get(k) ?? null),
      put: vi.fn(async (k: string, v: string) => {
        store.set(k, v);
      }),
      delete: vi.fn(async (k: string) => {
        store.delete(k);
      }),
    };
    const live = makeLiveConfig()!;
    const bundle = compileClickKernelBundle({
      campaignId: "59",
      epoch: "v2:ep2",
      state: "active",
      flowRotation: "weighted",
      defaultOfferId: "offer-default",
      defaultSourceId: "src-1",
      flows: live.flows,
      offers: [
        {
          offerId: "offer-us",
          url: "https://merchant.example/us?subid={subid}",
          status: "active",
          redirectType: "302",
          capped: false,
        },
      ],
    });
    await publishClickKernelBundle(kv, bundle, 300);
    resetClickKernelBundleL0();

    const inputUs = normalizeClickInput({
      url: new URL("https://p.isuyee.com/c/59"),
      headers: new Headers({ "user-agent": "Mozilla/5.0" }),
      cf: { country: "US" },
    });
    // isDefault=9 违反 bundle schema → 本地编译失败，必须回退既有 KV 单键读取。
    const broken = {
      ...live,
      flows: [{ ...live.flows[0], isDefault: 9 }],
    } as unknown as LiveConfig;
    const res = await trySelectFlowWithClickKernelFromKv({
      env: { CLICK_KERNEL_MODE: "canary", CLICK_KERNEL_CANARY_CAMPAIGNS: "59" },
      kv,
      epoch: "v2:ep2",
      campaignId: "59",
      clickId: "clk-compile-broken",
      liveConfig: broken,
      input: inputUs,
      flows: live.flows,
    });
    expect(res?.handled).toBe(true);
    expect(res?.bundleSource).toBe("kv");
    expect(res?.selectedFlow?.flowId).toBe("flow-us");
    expect(kv.get).toHaveBeenCalledTimes(1);
  });

  it("does not compile or read KV when the canary gate is closed", async () => {
    const live = makeLiveConfig()!;
    const kv = {
      get: vi.fn(async () => null),
      put: vi.fn(async () => {}),
      delete: vi.fn(async () => {}),
    };
    const inputUs = normalizeClickInput({
      url: new URL("https://p.isuyee.com/c/59"),
      headers: new Headers({ "user-agent": "Mozilla/5.0" }),
      cf: { country: "US" },
    });
    const res = await trySelectFlowWithClickKernelFromKv({
      env: { CLICK_KERNEL_MODE: "off" },
      kv,
      epoch: "v2:ep2",
      campaignId: "59",
      clickId: "clk-gate-closed",
      liveConfig: live,
      input: inputUs,
      flows: live.flows,
    });
    expect(res).toBeNull();
    expect(kv.get).not.toHaveBeenCalled();
  });

  it("falls back to legacy (returns null) when selected flow targets a capped offer or v2/independent pool (#1746 C3-1)", () => {
    const live = makeLiveConfig()!;
    const inputUs = normalizeClickInput({
      url: new URL("https://p.isuyee.com/c/59"),
      headers: new Headers({ "user-agent": "Mozilla/5.0" }),
      cf: { country: "US" },
    });

    // Capped offer is absent from `live.uncappedOffers` → kernel reports `offer_missing` → must fall back to legacy.
    const cappedLive = {
      ...live,
      flows: [{ ...live.flows[0], offerId: "offer-capped-99" }, live.flows[1]],
    } as unknown as NonNullable<LiveConfig>;
    expect(
      trySelectFlowWithClickKernel({
        env: { CLICK_KERNEL_MODE: "canary", CLICK_KERNEL_CANARY_CAMPAIGNS: "59" },
        campaignId: "59",
        clickId: "clk-capped",
        liveConfig: cappedLive,
        input: inputUs,
        flows: cappedLive.flows,
      }),
    ).toBeNull();

    // v2/independent flow has offerId=null and empty rows → kernel reports `no_offer_target` with flowId → must fall back.
    const v2Live = {
      ...live,
      campaign: { ...(live.campaign as Record<string, unknown>), default_offer_id: null },
      flows: [{ ...live.flows[0], offerId: null, landingId: null, rows: [] }, live.flows[1]],
    } as unknown as NonNullable<LiveConfig>;
    expect(
      trySelectFlowWithClickKernel({
        env: { CLICK_KERNEL_MODE: "canary", CLICK_KERNEL_CANARY_CAMPAIGNS: "59" },
        campaignId: "59",
        clickId: "clk-v2",
        liveConfig: v2Live,
        input: inputUs,
        flows: v2Live.flows,
      }),
    ).toBeNull();
  });
});
