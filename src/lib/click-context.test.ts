import { afterEach, describe, expect, it, vi } from "vitest";
import { ClickContextShard } from "../durable/ClickContextShard";
import { buildClickContext, captureClickContext, clickContextShardName } from "./click-context-store";

const now = Date.parse("2026-11-11T00:00:00Z");
const sample = () =>
  buildClickContext({
    clickId: "00000000-0000-4000-8000-000000000001",
    campaignIds: ["1", "2"],
    capturedAt: new Date(now).toISOString(),
    network: { ip: "2001:db8::1", asn: "123", country: "US", colo: "HKG" },
    client: { userAgent: "test", xRequestedWith: "app" },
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
function shard() {
  const values = new Map<string, unknown>();
  const storage = {
    get: async (key: string) => values.get(key),
    put: async (key: string, value: unknown) => {
      values.set(key, structuredClone(value));
    },
    delete: async (key: string) => values.delete(key),
    list: async ({ prefix, limit }: { prefix: string; limit: number }) =>
      new Map(
        [...values]
          .filter(([key]) => key.startsWith(prefix))
          .sort(([a], [b]) => a.localeCompare(b))
          .slice(0, limit),
      ),
    getAlarm: async () => null,
    setAlarm: async () => undefined,
    transaction: async <T>(fn: (txn: unknown) => Promise<T>) => fn(storage),
  };
  return { instance: new ClickContextShard({ storage } as never, {} as never), values };
}
afterEach(() => vi.restoreAllMocks());
describe("immutable click context", () => {
  it("retains raw cf and ten independent values separately from the AE projection", async () => {
    const context = await sample();
    expect(context.rawCf).toEqual({ asn: 123, futureField: { value: "kept" } });
    expect(context.rawCfStatus).toBe("captured");
    expect(context.subIds).toEqual(Array.from({ length: 10 }, (_, i) => `slot-${i + 1}`));
    expect(context.campaignIds).toEqual(["1", "2"]);
    expect(context.expiresAt).toBe(now + 7 * 86400_000);
    expect(await clickContextShardName(context.clickId)).toMatch(/^click-context:v1:[0-9a-f]{2}$/);
  });
  it("records raw oversize instead of claiming truncation is a complete archive", async () => {
    const context = await buildClickContext({ ...(await sample()), rawCf: { large: "大".repeat(30_000) } });
    expect(context.rawCf).toBeNull();
    expect(context.rawCfStatus).toBe("oversize");
    expect(context.network.ip).toBe("2001:db8::1");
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
