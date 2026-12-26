import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildClickContext, clickContextShardName } from "./click-context-store";
import type { ClickContext, ClickContextLookup } from "../../shared/click-context";
import { CLICK_CONTEXT_TTL_MS } from "../../shared/click-context";

const miniflarePackage: string = "miniflare";
const esbuildPackage: string = "esbuild";
const wranglerPackage: string = "wrangler";
const { Miniflare } = await import(miniflarePackage);
const { build } = await import(esbuildPackage);
const { experimental_readRawConfig } = await import(wranglerPackage);

describe("click context in real workerd SQLite Durable Objects", () => {
  let cleanupConfig: { production: unknown; preview: unknown };
  let runtime: {
    ready: Promise<URL>;
    dispose(): Promise<void>;
    dispatchFetch(url: string, init: RequestInit): Promise<Response>;
    unsafeEvictDurableObject(worker: string, className: string, options: { name: string }): Promise<void>;
  };
  beforeAll(async () => {
    const { rawConfig } = experimental_readRawConfig({ config: "wrangler.jsonc" });
    cleanupConfig = {
      production: rawConfig.vars?.CLICK_CONTEXT_CLEANUP_ENABLED,
      preview: rawConfig.previews?.vars?.CLICK_CONTEXT_CLEANUP_ENABLED,
    };
    const output = await build({
      stdin: {
        contents: `
          import { ClickContextShard as ActualClickContextShard } from "./src/durable/ClickContextShard.ts";
          import { clickContextShardName } from "./src/lib/click-context-store.ts";
          export class ClickContextShard extends ActualClickContextShard {
            async inspect() {
              return { keys: [...(await this.ctx.storage.list()).keys()], alarm: await this.ctx.storage.getAlarm(), count: await this.ctx.storage.get("meta:count") };
            }
            async setSentinel() { await this.ctx.storage.put("unrelated:sentinel", "keep"); }
          }
          export default { async fetch(request, env) {
            const input = await request.json();
            const stub = env.CONTEXT.get(env.CONTEXT.idFromName(input.shardName || await clickContextShardName(input.clickId)));
            if (input.inspect) return Response.json(await stub.inspect());
            if (input.sentinel) { await stub.setSentinel(); return Response.json({ ok: true }); }
            const output = input.context
              ? await stub.putContext(input.context)
              : await stub.getContext(input.clickId, input.campaignId);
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
            name: "context-workerd-test",
            compatibilityDate: "2026-11-01",
            manifest: {
              mainModule: "index.js",
              modules: { "index.js": { type: "esm", contents: output.outputFiles[0].text } },
            },
            env: {
              CONTEXT: { type: "durable-object", worker: "context-workerd-test", exportName: "ClickContextShard" },
              CLICK_CONTEXT_CLEANUP_ENABLED: { type: "json", value: cleanupConfig.production ?? "false" },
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
  const request = async (clickId: string, context?: ClickContext, campaignId = "1") => {
    const response = await runtime.dispatchFetch("https://context.local/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clickId, context, campaignId }),
    });
    expect(response.status).toBe(200);
    return response.json() as Promise<ClickContextLookup>;
  };
  it("enables the approved seven-day cleanup for production and Preview", () => {
    expect(cleanupConfig).toEqual({ production: "true", preview: "true" });
    expect(CLICK_CONTEXT_TTL_MS).toBe(30 * 86400_000);
  });
  it("runs the real scheduled alarm only against expired context keys in its own shard", async () => {
    const rpc = async (body: Record<string, unknown>) => {
      const response = await runtime.dispatchFetch("https://context.local/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clickId: "expired-by-alarm", shardName: "alarm-cleanup-test", ...body }),
      });
      expect(response.status).toBe(200);
      return response.json() as Promise<Record<string, unknown>>;
    };
    const expired = await buildClickContext({
      clickId: "expired-by-alarm",
      campaignIds: ["1"],
      capturedAt: new Date(Date.now() - CLICK_CONTEXT_TTL_MS + 2000).toISOString(),
      network: {},
      client: {},
      dimensions: {},
      subIds: [],
    });
    const future = await buildClickContext({
      ...expired,
      clickId: "not-yet-expired",
      capturedAt: new Date().toISOString(),
    });
    expect(await rpc({ context: expired })).toEqual({ status: "captured" });
    expect(await rpc({ clickId: future.clickId, context: future })).toEqual({ status: "captured" });
    await rpc({ sentinel: true });
    await rpc({ shardName: "other-shard", sentinel: true });
    expect(await rpc({ inspect: true })).toMatchObject({ alarm: expired.expiresAt, count: 2 });
    await expect
      .poll(async () => (await rpc({ inspect: true })).keys, { timeout: 8000, interval: 250 })
      .not.toContain("context:expired-by-alarm");
    const remaining = await rpc({ inspect: true });
    expect(remaining.keys).toContain("context:not-yet-expired");
    expect(remaining.keys).toContain("unrelated:sentinel");
    expect(remaining).toMatchObject({ count: 1, alarm: future.expiresAt });
    expect((await rpc({ shardName: "other-shard", inspect: true })).keys).toContain("unrelated:sentinel");
  });
  it("durably confirms data, rejects conflicting concurrent writes, and survives object eviction", async () => {
    const first = await buildClickContext({
      clickId: "workerd-root",
      campaignIds: ["1", "2"],
      capturedAt: new Date().toISOString(),
      network: { ip: "2001:db8::1234", asn: "64512", tlsVersion: "TLSv1.3" },
      client: {},
      dimensions: {},
      subIds: ["one", "two"],
      rawCf: { nested: { raw: true } },
    });
    const conflict = await buildClickContext({ ...first, network: { asn: "999" } });
    expect(await request(first.clickId, first)).toEqual({ status: "captured" });
    expect(await Promise.all([request(first.clickId, first), request(first.clickId, conflict)])).toEqual([
      { status: "captured" },
      { status: "conflict" },
    ]);
    await runtime.unsafeEvictDurableObject("context-workerd-test", "ClickContextShard", {
      name: await clickContextShardName(first.clickId),
    });
    expect(await request(first.clickId)).toMatchObject({
      status: "captured",
      context: { payloadHash: first.payloadHash, network: { asn: "64512" }, rawCf: { nested: { raw: true } } },
    });
    expect(await request(first.clickId, undefined, "other-campaign")).toEqual({ status: "not_linked" });
  });
});
