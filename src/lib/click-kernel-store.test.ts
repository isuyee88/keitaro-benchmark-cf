import { afterEach, describe, expect, it, vi } from "vitest";
import { CLICK_KERNEL_BUNDLE_VERSION, type ClickKernelBundle } from "../core/click-kernel";
import {
  CLICK_KERNEL_BUNDLE_PREFIX,
  clickKernelBundleKey,
  parseCanaryCampaignIds,
  publishClickKernelBundle,
  readClickKernelBundleCached,
  resetClickKernelBundleL0,
  shouldUseClickKernelCanary,
} from "./click-kernel-store";

function makeBundle(campaignId = "camp-1", epoch = "ep-1"): ClickKernelBundle {
  return {
    v: CLICK_KERNEL_BUNDLE_VERSION,
    campaignId,
    epoch,
    compiledAt: "2026-12-12T12:00:00.000Z",
    state: "active",
    flowRotation: "weighted",
    defaultOfferId: "offer-1",
    defaultSourceId: "src-1",
    offers: {
      "offer-1": {
        offerId: "offer-1",
        url: "https://merchant.example/1?subid={subid}",
        status: "active",
        redirectType: "302",
        capped: false,
      },
    },
    flows: [],
  };
}

function makeMemoryKv() {
  const store = new Map<string, string>();
  return {
    store,
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    put: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    delete: vi.fn(async (key: string) => {
      store.delete(key);
    }),
  };
}

afterEach(() => {
  resetClickKernelBundleL0();
});

describe("click-kernel-store (single-key compiled bundle KV + L0 memo + canary gate)", () => {
  it("builds versioned bundle keys under bundle:<epoch>:<campaignId>", () => {
    expect(clickKernelBundleKey("ep-42", "camp-7")).toBe(`${CLICK_KERNEL_BUNDLE_PREFIX}:ep-42:camp-7`);
  });

  it("publishes via infra/cache and serves subsequent reads from L0 memo with 0 KV reads", async () => {
    const kv = makeMemoryKv();
    const bundle = makeBundle("camp-1", "ep-1");

    const ok = await publishClickKernelBundle(kv, bundle, 3600);
    expect(ok).toBe(true);
    expect(kv.put).toHaveBeenCalledTimes(1);

    const first = await readClickKernelBundleCached(kv, "ep-1", "camp-1");
    expect(first.source).toBe("memo");
    expect(first.bundle?.campaignId).toBe("camp-1");
    expect(kv.get).toHaveBeenCalledTimes(0);

    resetClickKernelBundleL0();
    const second = await readClickKernelBundleCached(kv, "ep-1", "camp-1");
    expect(second.source).toBe("kv");
    expect(second.bundle?.defaultOfferId).toBe("offer-1");
    expect(kv.get).toHaveBeenCalledTimes(1);
  });

  it("rejects corrupted KV payloads safely without poisoning L0 memo", async () => {
    const kv = makeMemoryKv();
    kv.store.set(clickKernelBundleKey("ep-bad", "camp-bad"), JSON.stringify({ v: 999, broken: true }));

    const res = await readClickKernelBundleCached(kv, "ep-bad", "camp-bad");
    expect(res.source).toBe("miss");
    expect(res.bundle).toBeNull();
  });

  it("forwards content KV cacheTtl to the single-key read", async () => {
    const kv = makeMemoryKv();
    const bundle = makeBundle("camp-ttl", "ep-ttl");
    kv.store.set(clickKernelBundleKey("ep-ttl", "camp-ttl"), JSON.stringify(bundle));
    const res = await readClickKernelBundleCached(kv, "ep-ttl", "camp-ttl", {
      cacheTtlSeconds: 86_400,
    });
    expect(res.source).toBe("kv");
    expect(kv.get).toHaveBeenCalledWith(clickKernelBundleKey("ep-ttl", "camp-ttl"), { cacheTtl: 86_400 });
  });

  it("l0TtlMs option extends the isolate memo window for epoch-scoped bundles", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000);
      const kv = makeMemoryKv();
      const bundle = makeBundle("camp-l0", "ep-l0");
      await publishClickKernelBundle(kv, bundle, 3600);
      const first = await readClickKernelBundleCached(kv, "ep-l0", "camp-l0", { l0TtlMs: 60_000 });
      expect(first.source).toBe("memo");
      vi.setSystemTime(1_000 + 20_000);
      const second = await readClickKernelBundleCached(kv, "ep-l0", "camp-l0", { l0TtlMs: 60_000 });
      expect(second.source).toBe("memo");
      expect(kv.get).toHaveBeenCalledTimes(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("applies l0TtlMs to KV-loaded bundles", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000);
      const kv = makeMemoryKv();
      const bundle = makeBundle("camp-l0kv", "ep-l0kv");
      kv.store.set(clickKernelBundleKey("ep-l0kv", "camp-l0kv"), JSON.stringify(bundle));
      const first = await readClickKernelBundleCached(kv, "ep-l0kv", "camp-l0kv", { l0TtlMs: 60_000 });
      expect(first.source).toBe("kv");
      vi.setSystemTime(1_000 + 20_000);
      const second = await readClickKernelBundleCached(kv, "ep-l0kv", "camp-l0kv", { l0TtlMs: 60_000 });
      expect(second.source).toBe("memo");
      expect(kv.get).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("parses CLICK_KERNEL_CANARY_CAMPAIGNS and gates canary routing per campaign", () => {
    expect(parseCanaryCampaignIds(undefined)).toEqual([]);
    expect(parseCanaryCampaignIds(" camp-1 , camp-2, ,camp-1 ")).toEqual(["camp-1", "camp-2"]);

    expect(
      shouldUseClickKernelCanary(
        { CLICK_KERNEL_MODE: "canary", CLICK_KERNEL_CANARY_CAMPAIGNS: "camp-1,camp-2" },
        "camp-1",
      ),
    ).toBe(true);
    expect(
      shouldUseClickKernelCanary(
        { CLICK_KERNEL_MODE: "canary", CLICK_KERNEL_CANARY_CAMPAIGNS: "camp-1,camp-2" },
        "camp-9",
      ),
    ).toBe(false);
    expect(
      shouldUseClickKernelCanary({ CLICK_KERNEL_MODE: "shadow", CLICK_KERNEL_CANARY_CAMPAIGNS: "camp-1" }, "camp-1"),
    ).toBe(false);
    expect(
      shouldUseClickKernelCanary({ CLICK_KERNEL_MODE: "canary", CLICK_KERNEL_CANARY_CAMPAIGNS: "*" }, "camp-any"),
    ).toBe(true);
  });
});
