import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CLICK_ATTRIBUTION_TTL_MS,
  buildClickAttribution,
  type ClickAttributionCapture,
  type ClickAttributionLookup,
  type ClickAttributionV1,
} from "../../shared/click-attribution";
import type { ClickContext } from "../../shared/click-context";
import { buildClickContext } from "./click-context-store";

const miniflarePackage: string = "miniflare";
const esbuildPackage: string = "esbuild";
const wranglerPackage: string = "wrangler";
const { Miniflare } = await import(miniflarePackage);
const { build } = await import(esbuildPackage);
const { experimental_readRawConfig } = await import(wranglerPackage);

interface InspectState {
  keys: string[];
  alarm: number | null;
  count?: number;
}

describe("click attribution in real workerd SQLite Durable Objects", () => {
  let runtime: {
    ready: Promise<URL>;
    dispose(): Promise<void>;
    dispatchFetch(url: string, init: RequestInit): Promise<Response>;
  };
  beforeAll(async () => {
    const { rawConfig } = experimental_readRawConfig({ config: "wrangler.jsonc" });
    const output = await build({
      stdin: {
        contents: `
          import { ClickContextShard as ActualClickContextShard } from "./src/durable/ClickContextShard.ts";
          import { attributionShardName } from "./src/lib/click-context-store.ts";
          export class ClickContextShard extends ActualClickContextShard {
            async inspect() {
              return { keys: [...(await this.ctx.storage.list()).keys()], alarm: await this.ctx.storage.getAlarm(), count: await this.ctx.storage.get("meta:count") };
            }
            async setSentinel() { await this.ctx.storage.put("unrelated:sentinel", "keep"); }
            async seedCount(count) { await this.ctx.storage.put("meta:count", count); }
            async seedAttr(record) { await this.ctx.storage.put("attr:" + record.clickId, record); }
            async seedContext(context) {
              const result = await this.putContext(context);
              if (result.status !== "captured") throw new Error("seed context failed: " + result.status);
            }
          }
          export default { async fetch(request, env) {
            const input = await request.json();
            const shardName = input.shardName || await attributionShardName(input.record?.clickId ?? input.clickId);
            const stub = env.CONTEXT.get(env.CONTEXT.idFromName(shardName));
            if (input.inspect) return Response.json(await stub.inspect());
            if (input.sentinel) { await stub.setSentinel(); return Response.json({ ok: true }); }
            if (input.seedCount !== undefined) { await stub.seedCount(input.seedCount); return Response.json({ ok: true }); }
            if (input.seedAttr) { await stub.seedAttr(input.seedAttr); return Response.json({ ok: true }); }
            if (input.seedContext) { await stub.seedContext(input.seedContext); return Response.json({ ok: true }); }
            const output = input.record ? await stub.putAttribution(input.record) : await stub.getAttribution(input.clickId);
            return Response.json(output);
          }};`,
        resolveDir: ".",
        loader: "ts",
      },
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2022",
      external: ["cloudflare:workers"],
      write: false,
      logLevel: "silent",
    });
    runtime = new Miniflare({
      workers: [
        {
          config: {
            name: "attribution-workerd-test",
            compatibilityDate: "2026-11-01",
            manifest: {
              mainModule: "index.js",
              modules: { "index.js": { type: "esm", contents: output.outputFiles[0].text } },
            },
            env: {
              CONTEXT: { type: "durable-object", worker: "attribution-workerd-test", exportName: "ClickContextShard" },
              CLICK_CONTEXT_CLEANUP_ENABLED: {
                type: "json",
                value: rawConfig.vars?.CLICK_CONTEXT_CLEANUP_ENABLED ?? "false",
              },
            },
            exports: { ClickContextShard: { type: "durable-object", storage: "sqlite" } },
          },
        },
      ],
    });
    await runtime.ready;
  }, 30_000);
  afterAll(async () => {
    await runtime?.dispose();
  }, 20_000);
  const rpc = async <T>(body: Record<string, unknown>): Promise<T> => {
    const response = await runtime.dispatchFetch("https://attribution.local/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as T;
  };
  const put = (record: ClickAttributionV1, shardName?: string) => rpc<ClickAttributionCapture>({ record, shardName });
  const get = (clickId: string, shardName?: string) => rpc<ClickAttributionLookup>({ clickId, shardName });
  const inspect = (clickId: string, shardName?: string) => rpc<InspectState>({ clickId, inspect: true, shardName });
  const seedCount = (clickId: string, count: number, shardName?: string) =>
    rpc<{ ok: boolean }>({ clickId, seedCount: count, shardName });
  const seedAttr = (record: ClickAttributionV1, shardName?: string) =>
    rpc<{ ok: boolean }>({ clickId: record.clickId, seedAttr: record, shardName });
  const seedContext = (context: ClickContext, shardName: string) =>
    rpc<{ ok: boolean }>({ clickId: context.clickId, shardName, seedContext: context });
  // Each test uses a dedicated shard name so the 256-shard space (Phase-2 convergence) can never
  // hand two tests the same shard; a shared random shard could leak an attr: key or a count and
  // make a later test's isolation assertions flaky.
  it("captures and reads an attribution record", async () => {
    const shardName = "attr-test-read";
    const record = buildClickAttribution({
      clickId: crypto.randomUUID(),
      campaignId: "12",
      offerId: "34",
      flowId: "5",
      landingId: "67",
      sourceId: "fb-ads",
    });
    expect(await put(record, shardName)).toBe("captured");
    expect(await get(record.clickId, shardName)).toEqual({ status: "captured", record });
    expect(await get(crypto.randomUUID(), shardName)).toEqual({ status: "pending" });
  });
  it("overwrites the same clickId with the final offer and preserves the first capturedAt/expiresAt", async () => {
    const shardName = "attr-test-overwrite";
    const clickId = crypto.randomUUID();
    const first = buildClickAttribution({
      clickId,
      campaignId: "12",
      offerId: "34",
      capturedAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const final = buildClickAttribution({ clickId, campaignId: "12", offerId: "99", flowId: "5", sourceId: "cta" });
    expect(await put(first, shardName)).toBe("captured");
    expect(await put(final, shardName)).toBe("captured");
    expect(await get(clickId, shardName)).toEqual({
      status: "captured",
      record: { ...final, capturedAt: first.capturedAt, expiresAt: first.expiresAt },
    });
    const state = await inspect(clickId, shardName);
    expect(state.count).toBe(1);
    expect(state.keys.filter((key) => key.startsWith("attr:"))).toHaveLength(1);
    expect(state.keys.filter((key) => key.startsWith("aexpiry:"))).toHaveLength(1);
  });
  it("returns expired after the seven-day TTL", async () => {
    const shardName = "attr-test-expired";
    const clickId = crypto.randomUUID();
    const stale = buildClickAttribution({
      clickId,
      campaignId: "1",
      capturedAt: new Date(Date.now() - CLICK_ATTRIBUTION_TTL_MS - 1000).toISOString(),
    });
    expect(await put(stale, shardName)).toBe("expired");
    await seedAttr(stale, shardName);
    expect(await get(clickId, shardName)).toEqual({ status: "expired" });
  });
  it("returns capacity when meta:count is already at 4096", async () => {
    const shardName = "attr-test-capacity";
    const clickId = crypto.randomUUID();
    await seedCount(clickId, 4096, shardName);
    expect(await put(buildClickAttribution({ clickId, campaignId: "1" }), shardName)).toBe("capacity");
    const state = await inspect(clickId, shardName);
    expect(state.count).toBe(4096);
    expect(state.keys.some((key) => key.startsWith("attr:"))).toBe(false);
  });
  it("alarm deletes only attr: keys and decrements meta:count", async () => {
    const shardName = "attr-alarm-test";
    const expired = buildClickAttribution({
      clickId: crypto.randomUUID(),
      campaignId: "1",
      capturedAt: new Date(Date.now() - CLICK_ATTRIBUTION_TTL_MS + 4000).toISOString(),
    });
    const future = buildClickAttribution({ clickId: crypto.randomUUID(), campaignId: "2" });
    const context = await buildClickContext({
      clickId: "mixed-context",
      campaignIds: ["1"],
      capturedAt: new Date(Date.now() - 3600_000).toISOString(),
      network: {},
      client: {},
      dimensions: {},
      subIds: [],
    });
    expect(await put(expired, shardName)).toBe("captured");
    expect(await put(future, shardName)).toBe("captured");
    await seedContext(context, shardName);
    await rpc<{ ok: boolean }>({ clickId: future.clickId, shardName, sentinel: true });
    expect(await inspect(future.clickId, shardName)).toMatchObject({ alarm: expired.expiresAt, count: 3 });
    await expect
      .poll(async () => (await inspect(future.clickId, shardName)).keys, { timeout: 10_000, interval: 250 })
      .not.toContain("attr:" + expired.clickId);
    const remaining = await inspect(future.clickId, shardName);
    expect(remaining.keys).toContain("attr:" + future.clickId);
    expect(remaining.keys).toContain("context:mixed-context");
    expect(remaining.keys).toContain("unrelated:sentinel");
    expect(remaining.keys.filter((key) => key.startsWith("aexpiry:"))).toHaveLength(1);
    expect(remaining).toMatchObject({ count: 2, alarm: context.expiresAt });
  });
});
