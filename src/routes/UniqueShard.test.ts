// UniqueShard DO 单测：直接实例化类。vitest.config.ts 把 cloudflare:workers alias 到
// src/lib/testing/cloudflare-workers-stub.ts（构造器只存 ctx/env），node 环境可 extends 直构。
// ctx 最小假实现：storage = Map 承载 get/put（DO 用到的子集）+ id.name（构造器读命名分片标记）。
// 覆盖 #135：TTL 可配（界内 repeat/过期判新）、bindVisitors 键隔离（s/sl/slo）、持久化键形态。
import { afterEach, describe, it, expect, vi } from "vitest";
import { UniqueShard } from "../durable/UniqueShard";
import type { VisitorBundleBindingRequest } from "../lib/visitor-binding";

function makeShard(
  getOverride?: (key: string, map: Map<string, unknown>) => Promise<unknown>,
  putOverride?: (key: string, value: unknown, map: Map<string, unknown>) => Promise<void>,
): {
  shard: UniqueShard;
  reopen: () => UniqueShard;
  map: Map<string, unknown>;
  list: ReturnType<typeof vi.fn>;
} {
  const map = new Map<string, unknown>();
  let scheduledAlarm: number | null = null;
  const list = vi.fn(
    async (opts: { prefix: string; startAfter?: string; limit: number }) =>
      new Map(
        [...map]
          .filter(([key]) => key.startsWith(opts.prefix) && key > (opts.startAfter ?? ""))
          .sort(([a], [b]) => a.localeCompare(b))
          .slice(0, opts.limit),
      ),
  );
  const storage = {
    getAlarm: async () => scheduledAlarm,
    setAlarm: async (time: number) => {
      scheduledAlarm = time;
    },
    get: async <T>(key: string): Promise<T | undefined> =>
      (getOverride ? await getOverride(key, map) : map.get(key)) as T | undefined,
    put: async (key: string, value: unknown): Promise<void> => {
      if (putOverride) await putOverride(key, value, map);
      else map.set(key, value);
    },
    delete: async (key: string): Promise<boolean> => map.delete(key),
    list,
    transaction: async <T>(operation: (txn: DurableObjectTransaction) => Promise<T>): Promise<T> => {
      const before = new Map(map);
      try {
        return await operation(storage as unknown as DurableObjectTransaction);
      } catch (error) {
        map.clear();
        for (const [key, value] of before) map.set(key, value);
        throw error;
      }
    },
  };
  const ctx = {
    storage,
    id: { name: "test-shard" },
  };
  const reopen = () => new UniqueShard(ctx as never, {} as never);
  return { shard: reopen(), reopen, map, list };
}

afterEach(() => vi.restoreAllMocks());

describe("hashed fixed-window unique records", () => {
  it("bounds expiry cleanup and never removes independent visitor bindings", async () => {
    const { shard, map, list } = makeShard();
    vi.spyOn(Date, "now").mockReturnValue(5_000);
    for (let i = 0; i < 70; i++) map.set(`seen:v2:${String(i).padStart(64, "0")}`, { firstSeen: 0, expiresAt: 100 });
    map.set("visitor_binding:v1:keep", { expiresAt: 1 });
    map.set("visitor_bundle:v1:keep", { expiresAt: 1 });
    await shard.alarm();
    expect([...map.keys()].filter((key) => key.startsWith("seen:v2:"))).toHaveLength(38);
    expect(map.has("visitor_binding:v1:keep")).toBe(true);
    expect(map.has("visitor_bundle:v1:keep")).toBe(true);
    expect(list.mock.calls.every(([options]) => options.limit === 32 && options.prefix.startsWith("seen"))).toBe(true);
    await shard.alarm();
    await shard.alarm();
    expect([...map.keys()].some((key) => key.startsWith("seen:v2:"))).toBe(false);
  });

  it("retains legacy timestamps for the longest supported TTL during background cleanup", async () => {
    const { shard, map } = makeShard();
    const year = 31_536_000_000;
    vi.spyOn(Date, "now").mockReturnValue(year + 500);
    map.set("seen_ip_ua|old", 0);
    map.set("seen_ip_ua|live", 1_000);
    map.set("seen_bind|live", year);
    await shard.alarm();
    expect(map.has("seen_ip_ua|old")).toBe(false);
    expect(map.has("seen_ip_ua|live")).toBe(true);
    expect(map.has("seen_bind|live")).toBe(true);
  });

  it("keeps the raw fallback if the durable migration write fails", async () => {
    const { shard, map } = makeShard(undefined, async () => {
      throw new Error("write failed");
    });
    vi.spyOn(Date, "now").mockReturnValue(1_050);
    map.set("seen_ip_ua|1.2.3.4\0UA", 1_000);
    await expect(shard.isUnique("1.2.3.4", "UA")).rejects.toThrow("write failed");
    expect(map.get("seen_ip_ua|1.2.3.4\0UA")).toBe(1_000);
  });
  it("stores an opaque scoped key and the original expiry across restarts", async () => {
    const { shard, map, reopen } = makeShard();
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
    await shard.isUnique("1.2.3.4", "private-UA", { ttlMs: 100 });
    const records = [...map].filter(([key]) => key.startsWith("seen:v2:"));
    expect(records).toHaveLength(1);
    expect(records[0][0]).toMatch(/^seen:v2:[a-f0-9]{64}$/);
    expect(records[0][1]).toEqual({ firstSeen: 1_000, expiresAt: 1_100 });
    expect(JSON.stringify([...map.keys()])).not.toContain("private-UA");
    clock.mockReturnValue(1_050);
    expect((await reopen().isUnique("1.2.3.4", "private-UA", { ttlMs: 5_000 })).isUnique).toBe(false);
    clock.mockReturnValue(1_101);
    expect((await reopen().isUnique("1.2.3.4", "private-UA", { ttlMs: 5_000 })).isUnique).toBe(true);
  });

  it("migrates an accessed raw legacy key without counting a repeat as new", async () => {
    const { shard, map } = makeShard();
    vi.spyOn(Date, "now").mockReturnValue(1_050);
    map.set("seen_ip_ua|1.2.3.4\0UA", 1_000);
    expect((await shard.isUnique("1.2.3.4", "UA", { ttlMs: 100 })).isUnique).toBe(false);
    expect(map.has("seen_ip_ua|1.2.3.4\0UA")).toBe(false);
    expect([...map].find(([key]) => key.startsWith("seen:v2:"))?.[1]).toEqual({ firstSeen: 1_000, expiresAt: 1_100 });
  });

  it("markSeen uses the same opaque record and fixed expiry", async () => {
    const { shard, map, reopen } = makeShard();
    await shard.markSeen("1.2.3.4", "UA");
    expect([...map.keys()].some((key) => key.startsWith("seen:v2:"))).toBe(true);
    expect((await reopen().isUnique("1.2.3.4", "UA")).isUnique).toBe(false);
  });
});

describe("paired original-row visitor bundles", () => {
  const pairs = [
    { landingId: "L1", offerId: "O1", weight: 1 },
    { landingId: "L1", offerId: "O2", weight: 1 },
    { landingId: "L2", offerId: "O3", weight: 1 },
  ];
  const request = (seed = 0, extra: Partial<VisitorBundleBindingRequest> = {}): VisitorBundleBindingRequest => ({
    visitorKey: "a".repeat(64),
    generation: "epoch-1",
    flowId: "F",
    flowVersionId: "b".repeat(64),
    policy: "slo",
    stage: "entry",
    selectionStage: "before",
    ttlSeconds: 10,
    eligibleLandingIds: ["L1", "L2"],
    eligibleOfferIds: ["O1", "O2", "O3"],
    pairedRows: pairs,
    rowSeed: seed,
    proposedLandingId: pairs[seed % pairs.length].landingId,
    proposedOfferId: pairs[seed % pairs.length].offerId,
    ...extra,
  });
  const afterEntry = (seed = 0, extra: Partial<VisitorBundleBindingRequest> = {}) =>
    request(seed, { selectionStage: "after", proposedOfferId: "", ...extra });
  const afterCta = (seed = 0, extra: Partial<VisitorBundleBindingRequest> = {}) =>
    request(seed, {
      stage: "cta",
      selectionStage: "after",
      eligibleLandingIds: ["L1"],
      eligibleOfferIds: ["O1", "O2"],
      pairedRows: pairs.slice(0, 2),
      proposedLandingId: "L1",
      proposedOfferId: seed % 2 === 0 ? "O1" : "O2",
      ...extra,
    });

  it("defers paired After Offer selection while preserving the weighted Landing and affinity", async () => {
    const { shard, reopen, map } = makeShard();
    expect(await shard.selectVisitorBundle(afterEntry())).toEqual({ landingId: "L1", offerId: "" });
    expect(await reopen().selectVisitorBundle(afterEntry(2))).toEqual({ landingId: "L1", offerId: "" });
    expect([...map].find(([key]) => key.startsWith("visitor_bundle:v1:"))?.[1]).toMatchObject({
      landingId: "L1",
      offerId: "",
    });
    expect(await shard.selectVisitorBundle(afterCta(1))).toEqual({ landingId: "L1", offerId: "O2" });
    expect(await shard.selectVisitorBundle(afterEntry(2))).toEqual({ landingId: "L1", offerId: "" });
    expect(await reopen().selectVisitorBundle(afterCta())).toEqual({ landingId: "L1", offerId: "O2" });
  });

  it("keeps paired After SL on one Landing while allowing its sibling Offers to rotate", async () => {
    const { shard, map } = makeShard();
    await shard.selectVisitorBundle(afterEntry(0, { policy: "sl" }));
    expect(await shard.selectVisitorBundle(afterEntry(2, { policy: "sl" }))).toEqual({ landingId: "L1", offerId: "" });
    expect(await shard.selectVisitorBundle(afterCta(1, { policy: "sl" }))).toEqual({ landingId: "L1", offerId: "O2" });
    expect(await shard.selectVisitorBundle(afterCta(0, { policy: "sl" }))).toEqual({ landingId: "L1", offerId: "O1" });
    expect([...map].find(([key]) => key.startsWith("visitor_bundle:v1:"))?.[1]).toMatchObject({ offerId: "" });
  });

  it("replaces an ineligible deferred Offer only from the bound Landing's current pairs", async () => {
    const { shard } = makeShard();
    await shard.selectVisitorBundle(afterEntry());
    await shard.selectVisitorBundle(afterCta());
    expect(
      await shard.selectVisitorBundle(
        afterCta(0, {
          pairedRows: [{ landingId: "L1", offerId: "O2", weight: 1 }],
          eligibleOfferIds: ["O2"],
          proposedOfferId: "O2",
        }),
      ),
    ).toEqual({ landingId: "L1", offerId: "O2" });
  });

  it("selects an Offer at entry for an After Offer-only branch without creating a Landing", async () => {
    const { shard } = makeShard();
    const offerOnly = {
      eligibleLandingIds: [],
      eligibleOfferIds: ["O1", "O2"],
      proposedLandingId: "",
      pairedRows: [
        { landingId: "", offerId: "O1", weight: 1 },
        { landingId: "", offerId: "O2", weight: 1 },
      ],
    };
    expect(await shard.selectVisitorBundle(afterEntry(0, { ...offerOnly, proposedOfferId: "O1" }))).toEqual({
      landingId: "",
      offerId: "O1",
    });
    expect(await shard.selectVisitorBundle(afterEntry(1, { ...offerOnly, proposedOfferId: "O2" }))).toEqual({
      landingId: "",
      offerId: "O1",
    });
  });

  it("keeps a paired After SL Offer-only group when a later proposal would choose a Landing", async () => {
    const { shard, map } = makeShard();
    const mixed = [
      { landingId: "", offerId: "O1", weight: 1 },
      { landingId: "", offerId: "O2", weight: 1 },
      { landingId: "L2", offerId: "O3", weight: 1 },
    ];
    await shard.selectVisitorBundle(
      afterEntry(0, { policy: "sl", pairedRows: mixed, proposedLandingId: "", proposedOfferId: "O1" }),
    );
    expect(await shard.selectVisitorBundle(afterEntry(5, { policy: "sl", pairedRows: mixed }))).toEqual({
      landingId: "",
      offerId: "O2",
    });
    expect([...map].find(([key]) => key.startsWith("visitor_bundle:v1:"))?.[1]).toMatchObject({
      landingId: "",
      offerId: "",
    });
  });

  it.each(["sl", "slo"] as const)(
    "keeps a paired After %s Landing when a later proposal would choose an Offer-only row",
    async (policy) => {
      const { shard } = makeShard();
      const mixed = [
        { landingId: "L1", offerId: "O1", weight: 1 },
        { landingId: "", offerId: "O2", weight: 1 },
      ];
      await shard.selectVisitorBundle(afterEntry(0, { policy, pairedRows: mixed }));
      expect(
        await shard.selectVisitorBundle(
          afterEntry(1, { policy, pairedRows: mixed, proposedLandingId: "", proposedOfferId: "O2" }),
        ),
      ).toEqual({ landingId: "L1", offerId: "" });
    },
  );

  it("converges concurrent paired After CTA on one sibling Offer and rolls back a failed write", async () => {
    let fail = false;
    const { shard, map } = makeShard(undefined, async (key, value, storage) => {
      if (key === "visitor_bundle_meta:v1" && fail) {
        fail = false;
        throw new Error("paired metadata write failed");
      }
      storage.set(key, value);
    });
    await shard.selectVisitorBundle(afterEntry());
    const before = structuredClone([...map]);
    fail = true;
    await expect(shard.selectVisitorBundle(afterCta(1))).rejects.toThrow("paired metadata write failed");
    expect([...map]).toEqual(before);
    expect(await Promise.all([shard.selectVisitorBundle(afterCta()), shard.selectVisitorBundle(afterCta(1))])).toEqual([
      { landingId: "L1", offerId: "O1" },
      { landingId: "L1", offerId: "O1" },
    ]);
  });

  it("uses the sum of paired Landing weights even when a group exceeds a single-row weight limit", async () => {
    const { shard } = makeShard();
    const large = pairs.map((row) => ({ ...row, weight: 10_000 }));
    const outcomes = await Promise.all(
      [0, 10_000, 20_000].map((seed, index) =>
        shard.selectVisitorBundle(
          afterEntry(seed, {
            visitorKey: String(index + 1).repeat(64),
            pairedRows: large,
            proposedLandingId: index === 2 ? "L2" : "L1",
          }),
        ),
      ),
    );
    expect(outcomes).toEqual([
      { landingId: "L1", offerId: "" },
      { landingId: "L1", offerId: "" },
      { landingId: "L2", offerId: "" },
    ]);
  });

  it.each([{ flowVersionId: "c".repeat(64) }, { generation: "new-generation" }])(
    "finishes historical paired CTA without overwriting a newer entry: %j",
    async (changed) => {
      const { shard, map } = makeShard();
      await shard.selectVisitorBundle(afterEntry());
      await shard.selectVisitorBundle(afterEntry(2, changed));
      const before = structuredClone([...map]);
      expect(await shard.selectVisitorBundle(afterCta(1))).toEqual({ landingId: "L1", offerId: "O2" });
      expect([...map]).toEqual(before);
    },
  );

  it("finishes paired CTA after a same-version Landing change without replacing the newer Landing", async () => {
    const { shard, map } = makeShard();
    await shard.selectVisitorBundle(afterEntry());
    const available = [{ landingId: "L2", offerId: "O3", weight: 1 }];
    await shard.selectVisitorBundle(
      afterEntry(0, {
        pairedRows: available,
        eligibleLandingIds: ["L2"],
        eligibleOfferIds: ["O3"],
        proposedLandingId: "L2",
      }),
    );
    const before = structuredClone([...map]);
    expect(await shard.selectVisitorBundle(afterCta())).toEqual({ landingId: "L1", offerId: "O1" });
    expect([...map]).toEqual(before);
  });

  it("accepts a paired Before CTA restricted to its signed chosen Offer without target writes", async () => {
    const { shard, map } = makeShard();
    await shard.selectVisitorBundle(request());
    const before = structuredClone([...map]);
    expect(
      await shard.selectVisitorBundle(
        afterCta(0, {
          selectionStage: "before",
          eligibleOfferIds: ["O1"],
          pairedRows: [{ landingId: "L1", offerId: "O1", weight: 1 }],
        }),
      ),
    ).toEqual({ landingId: "L1", offerId: "O1" });
    expect([...map]).toEqual(before);
  });

  it.each([
    { pairedRows: pairs },
    { eligibleLandingIds: ["L1", "L2"] },
    { pairedRows: [{ landingId: "", offerId: "O1", weight: 1 }] },
    { selectionStage: "before" as const },
    { proposedOfferId: "O3" },
  ])("rejects paired CTA proposals outside its single-Landing/Before contract: %j", async (changed) => {
    const { shard, map } = makeShard();
    await expect(shard.selectVisitorBundle(afterCta(0, changed))).rejects.toThrow("Invalid visitor bundle request");
    expect(map.size).toBe(0);
  });
  it("concurrent first visits converge on one legal complete pair and survive restart", async () => {
    const { shard, reopen } = makeShard();
    expect(await Promise.all([shard.selectVisitorBundle(request()), shard.selectVisitorBundle(request(2))])).toEqual([
      { landingId: "L1", offerId: "O1" },
      { landingId: "L1", offerId: "O1" },
    ]);
    expect(await reopen().selectVisitorBundle(request(2))).toEqual({ landingId: "L1", offerId: "O1" });
  });
  it("sl reweights only rows belonging to the bound Landing and never retains an Offer", async () => {
    const { shard, map } = makeShard();
    await shard.selectVisitorBundle(request(0, { policy: "sl" }));
    expect(await shard.selectVisitorBundle(request(5, { policy: "sl" }))).toEqual({ landingId: "L1", offerId: "O2" });
    expect([...map].find(([key]) => key.startsWith("visitor_bundle:v1:"))?.[1]).toMatchObject({ offerId: "" });
  });
  it.each([{ generation: "epoch-2" }, { flowVersionId: "c".repeat(64) }, { policy: "sl" as const }])(
    "resets paired affinity for %j",
    async (changed) => {
      const { shard } = makeShard();
      await shard.selectVisitorBundle(request());
      expect(await shard.selectVisitorBundle(request(2, changed))).toEqual({ landingId: "L2", offerId: "O3" });
    },
  );
  it("expires paired affinity at the sliding TTL boundary", async () => {
    const { shard } = makeShard();
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    await shard.selectVisitorBundle(request());
    now.mockReturnValue(10_000);
    expect(await shard.selectVisitorBundle(request(2))).toEqual({ landingId: "L1", offerId: "O1" });
    now.mockReturnValue(20_000);
    expect(await shard.selectVisitorBundle(request(2))).toEqual({ landingId: "L2", offerId: "O3" });
  });
  it("does not reuse separately eligible IDs after their original pair is removed", async () => {
    const { shard } = makeShard();
    await shard.selectVisitorBundle(request());
    const changed = [
      { landingId: "L1", offerId: "O2", weight: 1 },
      { landingId: "L2", offerId: "O1", weight: 1 },
    ];
    expect(
      await shard.selectVisitorBundle(
        request(1, { pairedRows: changed, proposedLandingId: "L2", proposedOfferId: "O1" }),
      ),
    ).toEqual({ landingId: "L2", offerId: "O1" });
  });
  it("supports Offer-only paired slo affinity without creating a Landing", async () => {
    const { shard } = makeShard();
    const noLanding = {
      eligibleLandingIds: [],
      proposedLandingId: "",
      pairedRows: [
        { landingId: "", offerId: "O1", weight: 1 },
        { landingId: "", offerId: "O2", weight: 1 },
      ],
    };
    await shard.selectVisitorBundle(request(0, noLanding));
    expect(await shard.selectVisitorBundle(request(1, { ...noLanding, proposedOfferId: "O2" }))).toEqual({
      landingId: "",
      offerId: "O1",
    });
  });
  it("keeps a selected no-Landing branch under sl while rotating only its original Offer-only rows", async () => {
    const { shard, map } = makeShard();
    const mixed = {
      policy: "sl" as const,
      pairedRows: [
        { landingId: "", offerId: "O1", weight: 1 },
        { landingId: "", offerId: "O2", weight: 1 },
        { landingId: "L2", offerId: "O3", weight: 1 },
      ],
    };
    await shard.selectVisitorBundle(request(0, { ...mixed, proposedLandingId: "" }));
    expect(await shard.selectVisitorBundle(request(5, mixed))).toEqual({ landingId: "", offerId: "O2" });
    expect([...map].find(([key]) => key.startsWith("visitor_bundle:v1:"))?.[1]).toMatchObject({
      landingId: "",
      offerId: "",
    });
  });

  it("reuses a bound paired Landing when a later proposal selects an Offer-only row", async () => {
    const { shard } = makeShard();
    const mixed = {
      policy: "sl" as const,
      pairedRows: [
        { landingId: "L1", offerId: "O1", weight: 1 },
        { landingId: "", offerId: "O2", weight: 1 },
      ],
    };
    await shard.selectVisitorBundle(request(0, mixed));
    expect(await shard.selectVisitorBundle(request(1, { ...mixed, proposedLandingId: "" }))).toEqual({
      landingId: "L1",
      offerId: "O1",
    });
  });
  it.each([
    { rowSeed: -1 },
    { rowSeed: 1.5 },
    { rowSeed: 0x1_0000_0000 },
    { rowSeed: undefined },
    { pairedRows: [] },
    { pairedRows: [{ landingId: "L1", offerId: "O3", weight: 0 }] },
    { pairedRows: [{ landingId: "L1", offerId: "O1", weight: 1.5 }] },
    { pairedRows: [{ landingId: "L1", offerId: "O1", weight: 10_001 }] },
    { pairedRows: [{ landingId: "L1", offerId: "outside", weight: 1 }] },
    { pairedRows: [{ landingId: "outside", offerId: "O1", weight: 1 }] },
    { proposedLandingId: "L2", proposedOfferId: "O1" },
    { stage: "cta" as const },
    { selectionStage: "after" as const },
  ])("rejects malformed or forged paired requests before storage: %j", async (changed) => {
    const { shard, map } = makeShard();
    await expect(shard.selectVisitorBundle(request(0, changed))).rejects.toThrow("Invalid visitor bundle request");
    expect(map.size).toBe(0);
  });
});

describe("#135 UniqueShard TTL/bind（对齐 campaign.cookies_ttl / bind_visitors）", () => {
  it("#174 concurrent first hits for one key produce exactly one unique result", async () => {
    let release!: () => void;
    let markStarted!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (markStarted = resolve));
    let reads = 0;
    const { shard, map } = makeShard(async (key, storage) => {
      reads += 1;
      markStarted();
      await gate;
      return storage.get(key);
    });

    const first = shard.isUnique("1.2.3.4", "UA");
    await started;
    const second = shard.isUnique("1.2.3.4", "UA");
    release();

    const results = await Promise.all([first, second]);
    expect(results.map((result) => result.isUnique).sort()).toEqual([false, true]);
    expect(reads).toBe(2); // opaque lookup plus one-time legacy lookup
    expect(map.size).toBe(1);
  });

  it("#174 releases the key queue after storage errors", async () => {
    let release!: () => void;
    let markStarted!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (markStarted = resolve));
    let reads = 0;
    const { shard } = makeShard(async (key, storage) => {
      reads += 1;
      if (reads === 1) {
        markStarted();
        await gate;
        throw new Error("temporary storage failure");
      }
      return storage.get(key);
    });

    const first = shard.isUnique("1.2.3.4", "UA");
    await started;
    const second = shard.isUnique("1.2.3.4", "UA");
    await Promise.resolve();
    expect(reads).toBe(1);

    release();
    await expect(first).rejects.toThrow("temporary storage failure");
    await expect(second).resolves.toMatchObject({ isUnique: true });
    expect(reads).toBe(3);
  });

  it("#174 expired keys start exactly one new window for a concurrent burst", async () => {
    const { shard } = makeShard();
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
    expect((await shard.isUnique("1.2.3.4", "UA", { ttlMs: 100 })).isUnique).toBe(true);
    clock.mockReturnValue(1_101);
    const results = await Promise.all(Array.from({ length: 3 }, () => shard.isUnique("1.2.3.4", "UA", { ttlMs: 100 })));
    expect(results.filter((result) => result.isUnique)).toHaveLength(1);
  });

  it("#174 independent bind keys progress while another key waits for storage", async () => {
    let release!: () => void;
    let markStarted!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (markStarted = resolve));
    const { shard } = makeShard(async (key, storage) => {
      if (key.endsWith("L1")) {
        markStarted();
        await gate;
      }
      return storage.get(key);
    });
    const first = shard.isUnique("1.2.3.4", "UA", { bindVisitors: "sl", landingId: "L1" });
    await started;
    try {
      await expect(shard.isUnique("1.2.3.4", "UA", { bindVisitors: "sl", landingId: "L2" })).resolves.toMatchObject({
        isUnique: true,
      });
    } finally {
      release();
      await first;
    }
  });

  // #347 P0（A1 差异 #5）：默认窗口对齐 Keitaro Campaign.cookies_ttl 默认 24（小时）。
  it("默认 24h：界内第 2 击 repeat，过 24h 后判新", async () => {
    const { shard } = makeShard();
    const t0 = Date.now();
    expect((await shard.isUnique("1.2.3.4", "UA")).isUnique).toBe(true);
    vi.spyOn(Date, "now").mockReturnValue(t0 + 23 * 60 * 60 * 1000);
    expect((await shard.isUnique("1.2.3.4", "UA")).isUnique).toBe(false);
    vi.spyOn(Date, "now").mockReturnValue(t0 + 25 * 60 * 60 * 1000);
    expect((await shard.isUnique("1.2.3.4", "UA")).isUnique).toBe(true);
  });

  it("ttlMs 可配：campaign.cookies_ttl=3600s → 2h 后判新（超 TTL）", async () => {
    const { shard } = makeShard();
    const t0 = Date.now();
    expect((await shard.isUnique("1.2.3.4", "UA", { ttlMs: 3600 * 1000 })).isUnique).toBe(true);
    vi.spyOn(Date, "now").mockReturnValue(t0 + 2 * 3600 * 1000);
    expect((await shard.isUnique("1.2.3.4", "UA", { ttlMs: 3600 * 1000 })).isUnique).toBe(true);
    vi.spyOn(Date, "now").mockReturnValue(t0 + 30 * 60 * 1000); // 界内 repeat
    expect((await shard.isUnique("1.2.3.4", "UA", { ttlMs: 3600 * 1000 })).isUnique).toBe(false);
  });

  it("bindVisitors=sl：同 ip_ua 不同 landing 判新；同 landing repeat", async () => {
    const { shard } = makeShard();
    expect((await shard.isUnique("1.2.3.4", "UA", { bindVisitors: "sl", landingId: "L1" })).isUnique).toBe(true);
    expect((await shard.isUnique("1.2.3.4", "UA", { bindVisitors: "sl", landingId: "L1" })).isUnique).toBe(false);
    expect((await shard.isUnique("1.2.3.4", "UA", { bindVisitors: "sl", landingId: "L2" })).isUnique).toBe(true);
  });

  it("bindVisitors=slo：landing×offer 组合进键（同 landing 异 offer 判新）", async () => {
    const { shard } = makeShard();
    expect(
      (await shard.isUnique("1.2.3.4", "UA", { bindVisitors: "slo", landingId: "L1", offerId: "O1" })).isUnique,
    ).toBe(true);
    expect(
      (await shard.isUnique("1.2.3.4", "UA", { bindVisitors: "slo", landingId: "L1", offerId: "O1" })).isUnique,
    ).toBe(false);
    expect(
      (await shard.isUnique("1.2.3.4", "UA", { bindVisitors: "slo", landingId: "L1", offerId: "O2" })).isUnique,
    ).toBe(true);
  });

  it("bind 键与默认 ip_ua 键隔离：bind 判新不影响默认键 repeat", async () => {
    const { shard } = makeShard();
    expect((await shard.isUnique("1.2.3.4", "UA", { bindVisitors: "sl", landingId: "L1" })).isUnique).toBe(true);
    expect((await shard.isUnique("1.2.3.4", "UA")).isUnique).toBe(true); // 默认键独立
    expect((await shard.isUnique("1.2.3.4", "UA")).isUnique).toBe(false);
  });

  it("bindVisitors=s 与无 opts 等价（走默认 ip_ua 键）", async () => {
    const { shard } = makeShard();
    expect((await shard.isUnique("1.2.3.4", "UA", { bindVisitors: "s" })).isUnique).toBe(true);
    expect((await shard.isUnique("1.2.3.4", "UA")).isUnique).toBe(false);
  });

  it("bind 持久化键带维度且使用 opaque v2 前缀（重启兜底语义）", async () => {
    const { shard, map } = makeShard();
    await shard.isUnique("1.2.3.4", "UA", { bindVisitors: "sl", landingId: "L1" });
    expect([...map.keys()].some((k) => k.startsWith("seen:v2:"))).toBe(true);
  });
});

describe("#347 stream 层单 RPC 批判定（campaign:stream 复合键）", () => {
  it("isUniqueBatch 单次调用判定 campaign + 候选 flow；flow 判定只读不写（未选中不记首见）", async () => {
    const { shard, map } = makeShard();
    const result = await shard.isUniqueBatch("1.2.3.4", "UA", { flows: ["F1", "F2"] });
    expect(result.isUnique).toBe(true);
    expect(result.perFlow).toEqual({ F1: true, F2: true });
    // 只写 campaign 键（v2）；flow 键（v3）必须等选中后 markFlowSeen 才落盘（设计 §5 风险 2 契约）。
    expect([...map.keys()].filter((key) => key.startsWith("seen:v3:"))).toHaveLength(0);
    expect([...map.keys()].some((key) => key.startsWith("seen:v2:"))).toBe(true);
  });

  it("markFlowSeen 落 v3 键；同 flow 批判定转 repeat、异 flow 仍判新、campaign 键不受影响", async () => {
    const { shard, reopen } = makeShard();
    await shard.markFlowSeen("F1", "1.2.3.4", "UA");
    const result = await reopen().isUniqueBatch("1.2.3.4", "UA", { flows: ["F1", "F2"] });
    expect(result.isUnique).toBe(true); // stream 键与 campaign 键隔离
    expect(result.perFlow).toEqual({ F1: false, F2: true });
  });

  it("flow 键使用 opaque seen:v3: 前缀且跨重启可读（不暴露 ip/ua）", async () => {
    const { shard, map, reopen } = makeShard();
    await shard.markFlowSeen("F1", "1.2.3.4", "private-UA");
    const keys = [...map.keys()].filter((key) => key.startsWith("seen:v3:"));
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^seen:v3:[a-f0-9]{64}$/);
    expect(JSON.stringify([...map.keys()])).not.toContain("private-UA");
    expect((await reopen().isUniqueBatch("1.2.3.4", "private-UA", { flows: ["F1"] })).perFlow).toEqual({ F1: false });
  });

  it("flow 键固定窗口：markFlowSeen 对存活记录不续期，过期后判新", async () => {
    const { shard } = makeShard();
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
    await shard.markFlowSeen("F1", "1.2.3.4", "UA", { ttlMs: 100 });
    clock.mockReturnValue(1_090);
    await shard.markFlowSeen("F1", "1.2.3.4", "UA", { ttlMs: 100 });
    clock.mockReturnValue(1_101);
    expect((await shard.isUniqueBatch("1.2.3.4", "UA", { flows: ["F1"] })).perFlow).toEqual({ F1: true });
  });

  it("markFlowSeen 对并发/重复写回收敛到同一首见（queue 串行，后到者不覆盖 firstSeen）", async () => {
    const { shard, reopen } = makeShard();
    await Promise.all([
      shard.markFlowSeen("F1", "1.2.3.4", "UA", { ttlMs: 1_000 }),
      shard.markFlowSeen("F1", "1.2.3.4", "UA", { ttlMs: 1_000 }),
    ]);
    const records = await reopen().isUniqueBatch("1.2.3.4", "UA", { flows: ["F1"] });
    expect(records.perFlow).toEqual({ F1: false });
  });

  it("flows 非法项过滤、去重并截断到 200（防御畸形 RPC 输入）", async () => {
    const { shard } = makeShard();
    const flows = ["", "x".repeat(129), "F1", "F1", 42 as unknown as string];
    const result = await shard.isUniqueBatch("1.2.3.4", "UA", { flows });
    expect(result.perFlow).toEqual({ F1: true });
    const bulk = Array.from({ length: 201 }, (_, i) => `F${i}`);
    const capped = await shard.isUniqueBatch("1.2.3.4", "UA", { flows: bulk });
    expect(Object.keys(capped.perFlow)).toHaveLength(200);
  });

  it("alarm 清理扩展到 seen:v3: 过期键", async () => {
    const { shard, map } = makeShard();
    vi.spyOn(Date, "now").mockReturnValue(5_000);
    await shard.markFlowSeen("F1", "1.2.3.4", "UA", { ttlMs: 100 });
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    for (const key of [...map.keys()].filter((key) => key.startsWith("seen:v3:"))) {
      const record = map.get(key) as { firstSeen: number; expiresAt: number };
      map.set(key, { firstSeen: 0, expiresAt: record.expiresAt - 5_000 });
    }
    vi.spyOn(Date, "now").mockReturnValue(5_000);
    await shard.alarm();
    expect([...map.keys()].some((key) => key.startsWith("seen:v3:"))).toBe(false);
  });
});

describe("#135 atomic Regular Flow visitor binding", () => {
  const request = (over: Record<string, unknown> = {}) => ({
    visitorKey: "a".repeat(64),
    generation: "save-1",
    eligibleFlowIds: ["A", "B"],
    newFlowId: "A",
    ttlSeconds: 10,
    ...over,
  });

  it("concurrent requests agree on the first selection and keep binding separate from uniqueness", async () => {
    const { shard, map } = makeShard();
    const results = await Promise.all([
      shard.selectVisitorFlow(request()),
      shard.selectVisitorFlow(request({ newFlowId: "B" })),
    ]);
    expect(results).toEqual([{ flowId: "A" }, { flowId: "A" }]);
    expect((await shard.isUnique("ip", "ua")).isUnique).toBe(true);
    expect([...map.keys()].filter((key) => key.startsWith("visitor_binding:v1:"))).toHaveLength(1);
  });

  it("renews sliding expiry, survives a new shard instance and expires to a fresh selection", async () => {
    const { shard, map } = makeShard();
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
    await shard.selectVisitorFlow(request());
    clock.mockReturnValue(10_000);
    expect(await shard.selectVisitorFlow(request({ newFlowId: "B" }))).toEqual({ flowId: "A" });
    const storage = {
      get: async (key: string) => map.get(key),
      put: async (key: string, value: unknown) => {
        map.set(key, value);
      },
      list: async () => new Map(),
      delete: async (key: string) => map.delete(key),
      transaction: async <T>(fn: (txn: DurableObjectTransaction) => Promise<T>): Promise<T> =>
        fn(storage as unknown as DurableObjectTransaction),
    };
    const cold = new UniqueShard({ storage, id: { name: "test-shard" } } as never, {} as never);
    clock.mockReturnValue(19_000);
    expect(await cold.selectVisitorFlow(request({ newFlowId: "B" }))).toEqual({ flowId: "A" });
    clock.mockReturnValue(29_000);
    expect(await cold.selectVisitorFlow(request({ newFlowId: "B" }))).toEqual({ flowId: "B" });
  });

  it("does not manufacture a binding without a valid new candidate", async () => {
    const { shard, map } = makeShard();
    expect(await shard.selectVisitorFlow(request({ newFlowId: null }))).toEqual({ flowId: null });
    expect([...map.keys()].filter((key) => key.startsWith("visitor_binding:v1:"))).toHaveLength(0);
  });

  it("invalidates generations and forbidden flows, accepting weight-zero existing flows supplied by the route", async () => {
    const { shard } = makeShard();
    await shard.selectVisitorFlow(request());
    expect(await shard.selectVisitorFlow(request({ newFlowId: null }))).toEqual({ flowId: "A" });
    expect(await shard.selectVisitorFlow(request({ generation: "save-2", newFlowId: "B" }))).toEqual({ flowId: "B" });
    expect(await shard.selectVisitorFlow(request({ generation: "save-2", eligibleFlowIds: ["A"] }))).toEqual({
      flowId: "A",
    });
  });

  it("cleans at most 32 expired records per request and never touches uniqueness keys", async () => {
    const { shard, map, list } = makeShard();
    map.set("visitor_binding_meta:v1", { count: 40, cursor: "" });
    for (let i = 0; i < 40; i++)
      map.set(`visitor_binding:v1:${i.toString().padStart(64, "0")}`, {
        flowId: "A",
        generation: "save-1",
        expiresAt: 0,
      });
    map.set("seen_ip_ua|ip\0ua", 1);
    await shard.selectVisitorFlow(request());
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ prefix: "visitor_binding:v1:", limit: 32 }));
    expect([...map.keys()].filter((key) => key.startsWith("visitor_binding:v1:"))).toHaveLength(9);
    expect(map.get("seen_ip_ua|ip\0ua")).toBe(1);
  });

  it("enforces the record cap without evicting active browser bindings", async () => {
    const { shard, map } = makeShard();
    map.set("visitor_binding_meta:v1", { count: 50_000, cursor: "" });
    await expect(shard.selectVisitorFlow(request())).rejects.toThrow("Visitor binding capacity exceeded");
    expect([...map.keys()].filter((key) => key.startsWith("visitor_binding:v1:"))).toHaveLength(0);
  });

  it("advances cleanup when capacity rejects a new browser so later expired pages remain reclaimable", async () => {
    const { shard, map } = makeShard();
    map.set("visitor_binding_meta:v1", { count: 50_000, cursor: "" });
    for (let i = 0; i < 33; i++)
      map.set(`visitor_binding:v1:${i.toString().padStart(64, "0")}`, {
        flowId: "A",
        generation: "save-1",
        expiresAt: i < 32 ? Date.now() + 60_000 : 0,
      });
    await expect(shard.selectVisitorFlow(request())).rejects.toThrow("Visitor binding capacity exceeded");
    expect(map.get("visitor_binding_meta:v1")).toMatchObject({
      count: 50_000,
      cursor: `visitor_binding:v1:${"31".padStart(64, "0")}`,
    });
    await expect(shard.selectVisitorFlow(request())).resolves.toEqual({ flowId: "A" });
  });

  it("rejects malformed RPC input before accessing storage", async () => {
    const { shard, list } = makeShard();
    await expect(shard.selectVisitorFlow(request({ visitorKey: "raw browser ID" }))).rejects.toThrow(
      "Invalid visitor binding request",
    );
    await expect(shard.selectVisitorFlow(request({ newFlowId: "outside" }))).rejects.toThrow(
      "Invalid visitor binding request",
    );
    expect(list).not.toHaveBeenCalled();
  });

  it("releases the binding queue after storage failure", async () => {
    let fail = true;
    const { shard } = makeShard(async (key, map) => {
      if (fail) {
        fail = false;
        throw new Error("unavailable");
      }
      return map.get(key);
    });
    const first = shard.selectVisitorFlow(request());
    const second = shard.selectVisitorFlow(request({ newFlowId: "B" }));
    await expect(first).rejects.toThrow("unavailable");
    await expect(second).resolves.toEqual({ flowId: "B" });
  });
});

describe("independent Landing and Offer visitor bundles", () => {
  const request = (over: Record<string, unknown> = {}) => ({
    visitorKey: "a".repeat(64),
    generation: "policy-1",
    flowId: "flow-1",
    flowVersionId: "b".repeat(64),
    policy: "slo",
    stage: "entry",
    selectionStage: "before",
    eligibleLandingIds: ["L1", "L2"],
    eligibleOfferIds: ["O1", "O2"],
    proposedLandingId: "L1",
    proposedOfferId: "O1",
    ttlSeconds: 10,
    ...over,
  });
  // The RED checkpoint executes the absent RPC without changing production code first.
  const choose = (shard: UniqueShard, input = request()) =>
    (
      shard as unknown as { selectVisitorBundle(value: unknown): Promise<{ landingId: string; offerId: string }> }
    ).selectVisitorBundle(input);
  const records = (map: Map<string, unknown>) => [...map].filter(([key]) => key.startsWith("visitor_bundle:v1:"));

  it("agrees on one complete first choice under concurrency and keeps Flow/unique records separate", async () => {
    const { shard, map } = makeShard();
    expect(
      await Promise.all([choose(shard), choose(shard, request({ proposedLandingId: "L2", proposedOfferId: "O2" }))]),
    ).toEqual([
      { landingId: "L1", offerId: "O1" },
      { landingId: "L1", offerId: "O1" },
    ]);
    expect(records(map)).toHaveLength(1);
    expect(records(map)[0][1]).toMatchObject({
      policy: "slo",
      flowVersionId: "b".repeat(64),
      landingId: "L1",
      offerId: "O1",
    });
    expect([...map.keys()].some((key) => key.startsWith("visitor_binding:v1:"))).toBe(false);
    expect((await shard.isUnique("ip", "ua")).isUnique).toBe(true);
  });

  it("sl retains only the Landing, allowing a new Offer on every entry", async () => {
    const { shard, map } = makeShard();
    await choose(shard, request({ policy: "sl" }));
    expect(await choose(shard, request({ policy: "sl", proposedLandingId: "L2", proposedOfferId: "O2" }))).toEqual({
      landingId: "L1",
      offerId: "O2",
    });
    expect(records(map)[0][1]).toMatchObject({ offerId: "" });
  });

  it("sl without a Landing does not consume target storage capacity", async () => {
    const { shard, map, list } = makeShard();
    expect(await choose(shard, request({ policy: "sl", eligibleLandingIds: [], proposedLandingId: "" }))).toEqual({
      landingId: "",
      offerId: "O1",
    });
    expect(map.size).toBe(0);
    expect(list).not.toHaveBeenCalled();
  });

  it("recovers Landing and Offer affinity after a cold instance starts", async () => {
    const { shard, reopen } = makeShard();
    await choose(shard);
    expect(await choose(reopen(), request({ proposedLandingId: "L2", proposedOfferId: "O2" }))).toEqual({
      landingId: "L1",
      offerId: "O1",
    });
  });

  it("rolls back the complete target write when metadata persistence fails, then releases the queue", async () => {
    let fail = true;
    const { shard, map } = makeShard(undefined, async (key, value, storage) => {
      if (key === "visitor_bundle_meta:v1" && fail) {
        fail = false;
        throw new Error("metadata write failed");
      }
      storage.set(key, value);
    });
    await expect(choose(shard)).rejects.toThrow("metadata write failed");
    expect(map.size).toBe(0);
    expect(await choose(shard, request({ proposedLandingId: "L2", proposedOfferId: "O2" }))).toEqual({
      landingId: "L2",
      offerId: "O2",
    });
    expect(map.get("visitor_bundle_meta:v1")).toMatchObject({ count: 1 });
  });

  it("After with a Landing binds its Offer only at CTA, then preserves it across later entries", async () => {
    const { shard, map } = makeShard();
    const entry = request({ selectionStage: "after", eligibleOfferIds: [], proposedOfferId: "" });
    expect(await choose(shard, entry)).toEqual({ landingId: "L1", offerId: "" });
    expect(records(map)[0][1]).toMatchObject({ offerId: "" });
    const cta = request({ stage: "cta", selectionStage: "after", eligibleLandingIds: ["L1"] });
    expect(await Promise.all([choose(shard, cta), choose(shard, { ...cta, proposedOfferId: "O2" })])).toEqual([
      { landingId: "L1", offerId: "O1" },
      { landingId: "L1", offerId: "O1" },
    ]);
    expect(await choose(shard, entry)).toEqual({ landingId: "L1", offerId: "" });
    expect(await choose(shard, { ...cta, proposedOfferId: "O2" })).toEqual({ landingId: "L1", offerId: "O1" });
  });

  it("Offer-only After flows bind their immediate Offer at entry", async () => {
    const { shard } = makeShard();
    const noLanding = request({ selectionStage: "after", eligibleLandingIds: [], proposedLandingId: "" });
    expect(await choose(shard, noLanding)).toEqual({ landingId: "", offerId: "O1" });
    expect(await choose(shard, { ...noLanding, proposedOfferId: "O2" })).toEqual({ landingId: "", offerId: "O1" });
  });

  it("resets pool targets for a different policy, epoch, version or Flow without mixing records", async () => {
    for (const changed of [
      { policy: "sl" },
      { generation: "policy-2" },
      { flowVersionId: "c".repeat(64) },
      { flowId: "flow-2" },
    ]) {
      const { shard, map } = makeShard();
      await choose(shard);
      expect(await choose(shard, request({ ...changed, proposedLandingId: "L2", proposedOfferId: "O2" }))).toEqual({
        landingId: "L2",
        offerId: "O2",
      });
      expect(records(map)).toHaveLength("flowId" in changed ? 2 : 1);
    }
  });

  it("replaces a no-longer eligible Landing or Offer and never retains an outside-pool alternative", async () => {
    const { shard } = makeShard();
    await choose(shard);
    expect(await choose(shard, request({ eligibleLandingIds: ["L2"], proposedLandingId: "L2" }))).toEqual({
      landingId: "L2",
      offerId: "O1",
    });
    expect(
      await choose(shard, request({ eligibleOfferIds: ["O2"], proposedLandingId: "L2", proposedOfferId: "O2" })),
    ).toEqual({ landingId: "L2", offerId: "O2" });
    await expect(choose(shard, request({ proposedOfferId: "capacity-alternative" }))).rejects.toThrow(
      "Invalid visitor bundle request",
    );
  });

  it.each([
    { flowVersionId: "c".repeat(64) },
    { generation: "policy-2" },
    { policy: "sl" },
    { proposedLandingId: "L2", eligibleLandingIds: ["L2"] },
  ])("old or mismatched CTA cannot overwrite a newer bundle: %j", async (changed) => {
    const { shard, map } = makeShard();
    await choose(shard);
    const before = JSON.stringify([...map]);
    const cta = request({
      stage: "cta",
      selectionStage: "after",
      eligibleLandingIds: ["L1"],
      proposedOfferId: "O2",
      ...changed,
    });
    expect(await choose(shard, cta)).toEqual({ landingId: cta.proposedLandingId, offerId: "O2" });
    expect(JSON.stringify([...map])).toBe(before);
  });

  it("a CTA without an entry record cannot manufacture visitor affinity", async () => {
    const { shard, map } = makeShard();
    expect(await choose(shard, request({ stage: "cta", selectionStage: "after", eligibleLandingIds: ["L1"] }))).toEqual(
      { landingId: "L1", offerId: "O1" },
    );
    expect(records(map)).toHaveLength(0);
  });

  it("expired CTA does not resurrect or renew its old entry", async () => {
    const { shard, map } = makeShard();
    const time = vi.spyOn(Date, "now").mockReturnValue(1000);
    await choose(shard);
    const before = JSON.stringify([...map]);
    time.mockReturnValue(11_000);
    expect(
      await choose(
        shard,
        request({ stage: "cta", selectionStage: "after", eligibleLandingIds: ["L1"], proposedOfferId: "O2" }),
      ),
    ).toEqual({ landingId: "L1", offerId: "O2" });
    expect(JSON.stringify([...map])).toBe(before);
  });

  it("replaces an unavailable pool Offer at After CTA and persists the newly eligible one", async () => {
    const { shard, map } = makeShard();
    await choose(shard);
    expect(
      await choose(
        shard,
        request({
          stage: "cta",
          selectionStage: "after",
          eligibleLandingIds: ["L1"],
          eligibleOfferIds: ["O2"],
          proposedOfferId: "O2",
        }),
      ),
    ).toEqual({ landingId: "L1", offerId: "O2" });
    expect(records(map)[0][1]).toMatchObject({ offerId: "O2" });
  });

  it("Before CTA retains its signed choice and cannot rewrite a later entry choice", async () => {
    const { shard, map } = makeShard();
    await choose(shard, request({ proposedOfferId: "O2" }));
    const before = JSON.stringify([...map]);
    expect(
      await choose(shard, request({ stage: "cta", eligibleLandingIds: ["L1"], eligibleOfferIds: ["O1"] })),
    ).toEqual({ landingId: "L1", offerId: "O1" });
    expect(JSON.stringify([...map])).toBe(before);
  });

  it("renews sliding TTL and expires to the next eligible bundle", async () => {
    const { shard, map } = makeShard();
    const time = vi.spyOn(Date, "now").mockReturnValue(1_000);
    await choose(shard);
    time.mockReturnValue(10_000);
    expect(await choose(shard, request({ proposedLandingId: "L2", proposedOfferId: "O2" }))).toEqual({
      landingId: "L1",
      offerId: "O1",
    });
    expect(records(map)[0][1]).toMatchObject({ expiresAt: 20_000 });
    time.mockReturnValue(20_000);
    expect(await choose(shard, request({ proposedLandingId: "L2", proposedOfferId: "O2" }))).toEqual({
      landingId: "L2",
      offerId: "O2",
    });
  });

  it("rejects malformed RPC inputs before reading storage", async () => {
    for (const invalid of [
      { visitorKey: "raw-browser" },
      { flowVersionId: "schema-edit-revision" },
      { flowId: "" },
      { generation: "" },
      { policy: "s" },
      { stage: "other" },
      { selectionStage: "other" },
      { ttlSeconds: 0 },
      { eligibleLandingIds: Array(51).fill("L1") },
      { eligibleOfferIds: ["O1", "O1"] },
      { proposedLandingId: "outside" },
      { proposedOfferId: "outside" },
      { stage: "cta" },
      { stage: "cta", eligibleLandingIds: [], proposedLandingId: "" },
      { selectionStage: "after" },
      { eligibleLandingIds: null },
    ]) {
      const { shard, list } = makeShard();
      await expect(choose(shard, request(invalid))).rejects.toThrow("Invalid visitor bundle request");
      expect(list).not.toHaveBeenCalled();
    }
  });

  it("bounds expiry cleanup and advances its cursor under a full target cache", async () => {
    const { shard, map, list } = makeShard();
    map.set("visitor_bundle_meta:v1", { count: 50_000, cursor: "" });
    for (let i = 0; i < 33; i++)
      map.set(`visitor_bundle:v1:${i.toString().padStart(64, "0")}:flow-1`, {
        generation: "policy-1",
        flowVersionId: "b".repeat(64),
        policy: "slo",
        landingId: "L1",
        offerId: "O1",
        expiresAt: i < 32 ? Date.now() + 100_000 : 0,
      });
    map.set("seen_ip_ua|ip", 1);
    await expect(choose(shard)).rejects.toThrow("Visitor bundle capacity exceeded");
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ prefix: "visitor_bundle:v1:", limit: 32 }));
    await expect(choose(shard)).resolves.toEqual({ landingId: "L1", offerId: "O1" });
    expect(map.get("seen_ip_ua|ip")).toBe(1);
  });

  it("releases its queue after storage failure and fails closed on corrupt metadata", async () => {
    let fail = true;
    const { shard, map } = makeShard(async (key, storage) => {
      if (fail) {
        fail = false;
        throw new Error("temporary bundle storage failure");
      }
      return storage.get(key);
    });
    const first = choose(shard);
    const second = choose(shard, request({ proposedOfferId: "O2" }));
    await expect(first).rejects.toThrow("temporary bundle storage failure");
    await expect(second).resolves.toEqual({ landingId: "L1", offerId: "O2" });
    map.set("visitor_bundle_meta:v1", { count: -1, cursor: "" });
    await expect(choose(shard)).rejects.toThrow("Invalid visitor bundle metadata");
  });
});

describe("reserveFlowClick (atomic Limit clicks cap)", () => {
  it("admits exactly `limit` of N concurrent reservations for one flow and window", async () => {
    const { shard } = makeShard();
    const results = await Promise.all(
      Array.from({ length: 25 }, () => shard.reserveFlowClick({ flowId: "f1", window: "rolling_24h", limit: 7 })),
    );
    expect(results.filter((r) => r.admitted)).toHaveLength(7);
    expect(results.filter((r) => !r.admitted)).toHaveLength(18);
  });

  it("keeps separate counters per flow and per window", async () => {
    const { shard } = makeShard();
    await shard.reserveFlowClick({ flowId: "f1", window: "per_hour", limit: 1 });
    await expect(shard.reserveFlowClick({ flowId: "f1", window: "per_hour", limit: 1 })).resolves.toEqual({
      admitted: false,
      count: 1,
      reservationId: null,
    });
    await expect(shard.reserveFlowClick({ flowId: "f2", window: "per_hour", limit: 1 })).resolves.toMatchObject({
      admitted: true,
    });
    await expect(shard.reserveFlowClick({ flowId: "f1", window: "all_time", limit: 1 })).resolves.toMatchObject({
      admitted: true,
    });
  });

  it("drops reservations older than the window so the cap frees up again", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const { shard } = makeShard();
    await shard.reserveFlowClick({ flowId: "f1", window: "per_hour", limit: 1 });
    await expect(shard.reserveFlowClick({ flowId: "f1", window: "per_hour", limit: 1 })).resolves.toMatchObject({
      admitted: false,
    });
    now.mockReturnValue(1_000_000 + 60 * 60 * 1000 + 1);
    await expect(shard.reserveFlowClick({ flowId: "f1", window: "per_hour", limit: 1 })).resolves.toMatchObject({
      admitted: true,
    });
  });

  it("reserves all cap rows together: a full later row consumes no slot from an earlier row", async () => {
    const { shard } = makeShard();
    const both = {
      flowId: "f1",
      caps: [
        { window: "rolling_24h" as const, limit: 5 },
        { window: "per_hour" as const, limit: 1 },
      ],
    };
    await expect(shard.reserveFlowClick(both)).resolves.toMatchObject({ admitted: true });
    // per_hour is now full: the batch is denied and rolling_24h keeps its count at 1.
    await expect(shard.reserveFlowClick(both)).resolves.toMatchObject({ admitted: false });
    await expect(shard.reserveFlowClick(both)).resolves.toMatchObject({ admitted: false });
    const admitted = await shard.reserveFlowClick({ flowId: "f1", window: "rolling_24h", limit: 2 });
    expect(admitted).toMatchObject({ admitted: true, count: 2 });
    expect(admitted.reservationId).toBeTruthy();
  });

  it("rejects invalid input", async () => {
    const { shard } = makeShard();
    await expect(shard.reserveFlowClick({ flowId: "", window: "per_hour", limit: 1 })).rejects.toThrow();
    await expect(shard.reserveFlowClick({ flowId: "f1", window: "bogus" as never, limit: 1 })).rejects.toThrow();
    await expect(shard.reserveFlowClick({ flowId: "f1", window: "per_hour", limit: 0 })).rejects.toThrow();
  });
});

describe("releaseFlowClick (symmetric Limit clicks refund)", () => {
  it("refunds an all_time slot idempotently: second release is a no-op and frees exactly one", async () => {
    const { shard } = makeShard();
    const first = await shard.reserveFlowClick({ flowId: "f1", window: "all_time", limit: 10 });
    expect(first).toMatchObject({ admitted: true, count: 1 });
    await expect(shard.releaseFlowClick({ flowId: "f1", reservationId: first.reservationId! })).resolves.toEqual({
      released: true,
    });
    // 退还后名额回到 0：下一次预留 count 重新从 1 计。
    await expect(shard.reserveFlowClick({ flowId: "f1", window: "all_time", limit: 10 })).resolves.toMatchObject({
      admitted: true,
      count: 1,
    });
    // 重复退还同一凭据：receipt 已删 → no-op，不把别人的名额减成负数。
    await expect(shard.releaseFlowClick({ flowId: "f1", reservationId: first.reservationId! })).resolves.toEqual({
      released: false,
    });
    await expect(shard.reserveFlowClick({ flowId: "f1", window: "all_time", limit: 10 })).resolves.toMatchObject({
      admitted: true,
      count: 2,
    });
  });

  it("refunds only the exact sliding-window bucket it reserved", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const { shard } = makeShard();
    const first = await shard.reserveFlowClick({ flowId: "f1", window: "per_hour", limit: 5 });
    expect(first).toMatchObject({ admitted: true, count: 1 });
    // 退还在同一分钟内：命中同一桶，减回。
    await expect(shard.releaseFlowClick({ flowId: "f1", reservationId: first.reservationId! })).resolves.toEqual({
      released: true,
    });
    await expect(shard.reserveFlowClick({ flowId: "f1", window: "per_hour", limit: 5 })).resolves.toMatchObject({
      admitted: true,
      count: 1,
    });
    // 该真实桶已在释放时删除，后续预留不误算。
  });

  it("returns released:false for an unknown receipt and rejects malformed input", async () => {
    const { shard } = makeShard();
    await expect(shard.releaseFlowClick({ flowId: "f1", reservationId: "missing" })).resolves.toEqual({
      released: false,
    });
    await expect(shard.releaseFlowClick({ flowId: "", reservationId: "x" })).rejects.toThrow();
    await expect(shard.releaseFlowClick({ flowId: "f1", reservationId: "" })).rejects.toThrow();
  });

  it("keeps exactly K admissions across interleaved reserve/release concurrency", async () => {
    const { shard } = makeShard();
    const K = 5;
    // 全部并发预留：恰好 K 个 admitted，其余记为凭据 null。
    const reservations = await Promise.all(
      Array.from({ length: K * 4 }, () => shard.reserveFlowClick({ flowId: "f1", window: "rolling_24h", limit: K })),
    );
    const admitted = reservations.filter((r) => r.admitted);
    expect(admitted).toHaveLength(K);
    // 退还其中 2 笔，再并发预留 K+2 次：应有恰 2 笔新放行（上限 K 不变）。
    const toRelease = admitted.slice(0, 2);
    await Promise.all(toRelease.map((r) => shard.releaseFlowClick({ flowId: "f1", reservationId: r.reservationId! })));
    const second = await Promise.all(
      Array.from({ length: K + 2 }, () => shard.reserveFlowClick({ flowId: "f1", window: "rolling_24h", limit: K })),
    );
    // 首轮未释放的 K-2 仍在占位：第二轮应恰放行 2 笔。
    expect(second.filter((r) => r.admitted)).toHaveLength(2);
  });
});
