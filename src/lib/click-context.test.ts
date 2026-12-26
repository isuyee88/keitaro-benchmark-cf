import { afterEach, describe, expect, it, vi } from "vitest";
import { ClickContextShard } from "../durable/ClickContextShard";
import { buildClickContext, captureClickContext, clickContextShardName } from "./click-context-store";
import { CLICK_CONTEXT_MAX_RECORDS_PER_SHARD } from "../../shared/click-context";

const now = Date.parse("2026-11-11T00:00:00Z");
const sample = () =>
  buildClickContext({
    clickId: "00000000-0000-4000-8000-000000000001",
    campaignIds: ["1", "2"],
    capturedAt: new Date(now).toISOString(),
    network: { ip: "2001:db8::1", asn: "123", country: "US", colo: "HKG" },
    client: { userAgent: "test", xRequestedWith: "app", clickContextStatus: "not_enabled" },
    subIds: Array.from({ length: 10 }, (_, i) => `slot-${i + 1}`),
    dimensions: {
      country: "US",
      device: "desktop",
      os: "Windows",
      browser: "Chrome",
      referrer: "https://example.com/",
    },
    rawCf: { asn: 123, futureField: { value: "kept" } },
  });
function shard(cleanupEnabled = false) {
  const values = new Map<string, unknown>();
  const env = { CLICK_CONTEXT_CLEANUP_ENABLED: String(cleanupEnabled) };
  let alarm: number | null = null;
  let transactionQueue = Promise.resolve();
  const storage = {
    get: async (key: string) => values.get(key),
    put: async (key: string, value: unknown) => {
      values.set(key, structuredClone(value));
    },
    delete: async (keys: string | string[]) => {
      if (typeof keys === "string") return values.delete(keys);
      return keys.reduce((count, key) => count + Number(values.delete(key)), 0);
    },
    list: async ({ prefix, limit }: { prefix: string; limit: number }) =>
      new Map(
        [...values]
          .filter(([key]) => key.startsWith(prefix))
          .sort(([a], [b]) => a.localeCompare(b))
          .slice(0, limit),
      ),
    getAlarm: async () => alarm,
    setAlarm: async (time: number) => {
      alarm = time;
    },
    deleteAlarm: async () => {
      alarm = null;
    },
    transaction: <T>(fn: (txn: unknown) => Promise<T>) => {
      const result = transactionQueue.then(async () => {
        const saved = structuredClone(values);
        const savedAlarm = alarm;
        try {
          return await fn(storage);
        } catch (error) {
          values.clear();
          for (const [key, value] of saved) values.set(key, value);
          alarm = savedAlarm;
          throw error;
        }
      });
      transactionQueue = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  };
  return {
    instance: new ClickContextShard({ storage } as never, env),
    values,
    storage,
    env,
  };
}
afterEach(() => vi.restoreAllMocks());
describe("immutable click context", () => {
  it("rearms expired records when cleanup is reenabled on a shard already at capacity", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const { instance, values, storage, env } = shard();
    const context = await sample();
    await instance.putContext(context);
    values.set("meta:count", CLICK_CONTEXT_MAX_RECORDS_PER_SHARD);
    clock.mockReturnValue(context.expiresAt + 1000);
    env.CLICK_CONTEXT_CLEANUP_ENABLED = "true";
    const next = await buildClickContext({
      ...context,
      clickId: "new-after-toggle",
      capturedAt: new Date(Date.now()).toISOString(),
    });
    expect(await instance.putContext(next)).toEqual({ status: "capacity" });
    expect(await storage.getAlarm()).not.toBeNull();
    await instance.alarm();
    expect(values.has("context:" + context.clickId)).toBe(false);
    expect(await instance.putContext(next)).toEqual({ status: "captured" });
  });
  it("keeps physical reclamation disabled by default and refuses new records at the finite capacity cap", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const { instance, values, storage } = shard();
    const context = await sample();
    await instance.putContext(context);
    expect(await storage.getAlarm()).toBeNull();
    values.set("meta:count", CLICK_CONTEXT_MAX_RECORDS_PER_SHARD);
    expect(await instance.putContext(await buildClickContext({ ...context, clickId: "next" }))).toEqual({
      status: "capacity",
    });
    expect(await instance.putContext(context)).toEqual({ status: "captured" });
    clock.mockReturnValue(context.expiresAt);
    await instance.alarm();
    expect(values.has("context:" + context.clickId)).toBe(true);
  });
  it("retains raw cf and ten independent values separately from the AE projection", async () => {
    const context = await sample();
    expect(context.rawCf).toEqual({ asn: 123, futureField: { value: "kept" } });
    expect(context.rawCfStatus).toBe("captured");
    expect(context.subIds).toEqual(Array.from({ length: 10 }, (_, i) => `slot-${i + 1}`));
    expect(context.campaignIds).toEqual(["1", "2"]);
    expect(context.client).not.toHaveProperty("clickContextStatus");
    expect(context.expiresAt).toBe(now + 30 * 86400_000);
    expect(await clickContextShardName(context.clickId)).toMatch(/^click-context:v1:[0-9a-f]{2}$/);
  });
  it("records raw oversize instead of claiming truncation is a complete archive", async () => {
    const context = await buildClickContext({ ...(await sample()), rawCf: { large: "大".repeat(30_000) } });
    expect(context.rawCf).toBeNull();
    expect(context.rawCfStatus).toBe("oversize");
    expect(context.network.ip).toBe("2001:db8::1");
  });
  it("uses the total record budget and preserves the reasons that projection omitted fields", async () => {
    const context = await buildClickContext({
      ...(await sample()),
      network: { ip: "2001:db8::1", projectionOmissions: [{ field: "cf.futureField", reason: "not_projected" }] },
      rawCf: { large: "a".repeat(40_000) },
    });
    expect(context.rawCfStatus).toBe("captured");
    expect(context.network.rawCfArchived).toBe(false);
    expect(context.network.rawCfStored).toBe(true);
    expect(context.network.projectionOmissions).toEqual([{ field: "cf.futureField", reason: "not_projected" }]);
    expect(new TextEncoder().encode(JSON.stringify(context)).length).toBeLessThanOrEqual(65_536);
  });
  it("serializes concurrent conflicting writes and reclaims at most 64 expired records per alarm", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const { instance, values, storage } = shard(true);
    const first = await sample();
    const conflict = await buildClickContext({ ...first, network: { ip: "2001:db8::2" } });
    // Hash validation precedes the transaction: either concurrent caller may reach storage first.
    const results = await Promise.all([instance.putContext(first), instance.putContext(conflict)]);
    expect(results.map((result) => result.status).sort()).toEqual(["captured", "conflict"]);
    const winner = results[0].status === "captured" ? first : conflict;
    expect(await instance.getContext(first.clickId, "1")).toEqual({ status: "captured", context: winner });
    expect(values.get("meta:count")).toBe(1);
    for (let i = 1; i < 65; i++)
      await instance.putContext(await buildClickContext({ ...first, clickId: `expired-${i}` }));
    const future = await buildClickContext({
      ...first,
      clickId: "future",
      capturedAt: new Date(now + 1_000).toISOString(),
    });
    await instance.putContext(future);
    expect(await storage.getAlarm()).toBe(first.expiresAt);
    clock.mockReturnValue(first.expiresAt);
    await instance.alarm();
    expect([...values.keys()].filter((key) => key.startsWith("context:"))).toHaveLength(2);
    expect(values.has("context:future")).toBe(true);
    await instance.alarm();
    expect([...values.keys()].filter((key) => key.startsWith("context:"))).toEqual(["context:future"]);
    expect(await storage.getAlarm()).toBe(future.expiresAt);
    clock.mockReturnValue(future.expiresAt);
    await instance.alarm();
    expect([...values.keys()]).toEqual(["meta:count"]);
    expect(values.get("meta:count")).toBe(0);
    expect(await instance.putContext(first)).toEqual({ status: "expired" });
  });
  it("persists once, rejects a conflicting body and enforces campaign scope", async () => {
    vi.spyOn(Date, "now").mockReturnValue(now);
    const { instance } = shard();
    const context = await sample();
    expect(await instance.putContext(context)).toEqual({ status: "captured" });
    expect(await instance.putContext(context)).toEqual({ status: "captured" });
    expect(await instance.getContext(context.clickId, "99")).toEqual({ status: "not_linked" });
    expect(await instance.getContext(context.clickId, "2")).toMatchObject({
      status: "captured",
      context: { network: { asn: "123" } },
    });
    const changed = await buildClickContext({ ...context, network: { ...context.network, asn: "999" } });
    expect(await instance.putContext(changed)).toEqual({ status: "conflict" });
    expect(await instance.getContext(context.clickId, "1")).toMatchObject({ context: { network: { asn: "123" } } });
  });
  it("does not extend retention on replay and expires without leaking the payload", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const { instance } = shard();
    const context = await sample();
    await instance.putContext(context);
    clock.mockReturnValue(context.expiresAt);
    expect(await instance.getContext(context.clickId, "1")).toEqual({ status: "expired" });
    expect(await instance.putContext(context)).toEqual({ status: "expired" });
  });
  it("only acknowledges durable capture and returns unavailable when the binding fails", async () => {
    const context = await sample();
    expect(await captureClickContext({} as never, context)).toEqual({ status: "unavailable" });
    const putContext = vi.fn().mockRejectedValue(new Error("storage failure"));
    const env = { CLICK_CONTEXT_DO: { idFromName: (name: string) => name, get: () => ({ putContext }) } };
    expect(await captureClickContext(env as never, context)).toEqual({ status: "unavailable" });
    expect(putContext).toHaveBeenCalledOnce();
  });
});
