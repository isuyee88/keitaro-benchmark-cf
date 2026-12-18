import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signCtaToken } from "../lib/cta-token";

// Use the real workerd asset router and bundled production entry, not app.request().
const miniflarePackage: string = "miniflare";
const esbuildPackage: string = "esbuild";
const wranglerPackage: string = "wrangler";
const { Miniflare } = await import(miniflarePackage);
const { build } = await import(esbuildPackage);
const { experimental_readRawConfig } = await import(wranglerPackage);
// @ts-ignore Worker typecheck excludes Node types; vitest runs this in Node.
const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
// @ts-ignore Worker typecheck excludes Node types; vitest runs this in Node.
const { tmpdir } = await import("node:os");
// @ts-ignore Worker typecheck excludes Node types; vitest runs this in Node.
const { basename, dirname, join, resolve } = await import("node:path");

const SECRET = "assets-navigation-local-test-secret-00000000";
const ORIGIN = "https://assets-navigation.example";
const SPA = '<!doctype html><html><body><div id="root">SPA_NAVIGATION_FIXTURE</div></body></html>';
const headers = { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document", Accept: "text/html" };

describe("production assets routing with browser navigation headers", () => {
  let directory = "";
  let runtime: {
    ready: Promise<URL>;
    dispose(): Promise<void>;
    dispatchFetch(url: string, init: RequestInit): Promise<Response>;
    getD1Database(binding: string): Promise<D1Database>;
  };
  beforeAll(async () => {
    const { rawConfig: config } = experimental_readRawConfig({ config: "wrangler.jsonc" });
    directory = mkdtempSync(join(tmpdir(), "track-assets-navigation-"));
    writeFileSync(join(directory, "index.html"), SPA);
    const output = await build({
      entryPoints: ["src/index.ts"],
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
            name: "assets-navigation-test",
            compatibilityDate: config.compatibility_date,
            compatibilityFlags: config.compatibility_flags,
            manifest: {
              mainModule: "index.js",
              modules: { "index.js": { type: "esm", contents: output.outputFiles[0].text } },
            },
            env: {
              DB: { type: "d1", id: "assets-navigation-local" },

              CLICK_TOKEN_SECRET: { type: "json", value: SECRET },
              CLICK_TOKEN_SECRET_PREVIOUS: { type: "json", value: "" },
              ENVIRONMENT: { type: "json", value: "test" },
            },
            assets: {
              directory,
              hasUserWorker: true,
              notFoundHandling: config.assets.not_found_handling,
              runWorkerFirst: config.assets.run_worker_first,
            },
          },
        },
      ],
    });
    await runtime.ready;
    const db = await runtime.getD1Database("DB");
    await db.exec(
      "CREATE TABLE runtime_flow_versions(flow_id TEXT,flow_version_id TEXT,schema_revision TEXT,payload_json TEXT)",
    );
    await db.exec("CREATE TABLE app_meta(key TEXT PRIMARY KEY,value TEXT)");
    await db.prepare("INSERT INTO app_meta(key,value) VALUES('schema_version','assets-test')").run();
  }, 30_000);
  afterAll(async () => {
    const [disposal] = await Promise.allSettled([runtime?.dispose()]);
    if (directory) {
      const target = resolve(directory);
      if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("track-assets-navigation-"))
        throw new Error("Unexpected assets fixture cleanup path");
      rmSync(target, { recursive: true, force: true });
    }
    if (disposal.status === "rejected") throw disposal.reason;
  }, 20_000);

  it("routes an invalid CTA navigation to the CTA verifier instead of the SPA", async () => {
    const response = await runtime.dispatchFetch(`${ORIGIN}/cta/invalid`, { headers });
    expect(response.status).toBe(422);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await response.json()).toEqual({ ok: false, status: 422 });
  });

  it("routes a valid CTA with a missing immutable version to the business 404", async () => {
    const issuedAt = Math.floor(Date.now() / 1000);
    const token = await signCtaToken(
      {
        v: 1,
        purpose: "landing-cta",
        aud: ORIGIN,
        campaignId: "1",
        flowId: "2",
        schemaRevision: "revision",
        flowVersionId: "a".repeat(64),
        landingId: "3",
        landingVersionId: "b".repeat(64),
        rootClickId: "root",
        nonce: crypto.randomUUID(),
        stage: "after_click",
        sourceId: "",
        macros: {},
        privacy: false,
        collectClicks: false,
        issuedAt,
        expiresAt: issuedAt + 60,
      },
      SECRET,
    );
    const response = await runtime.dispatchFetch(`${ORIGIN}/cta/${token}`, { headers });
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await response.json()).toEqual({ ok: false, status: 404 });
  });

  it.each(["/campaigns/", "/campaigns/123/flows/new"])(
    "hands SPA navigations to the Worker's assets fallback at %s",
    async (path) => {
      const response = await runtime.dispatchFetch(`${ORIGIN}${path}`, { headers });
      // run_worker_first=true 后所有请求先过 Worker；本 fixture 未注入 ASSETS 绑定，
      // 因此断言的是 Worker 的确定兜底（JSON 404），而不是旧资产层直供的 SPA HTML。
      // SPA 可达性由部署后 smoke（GET / 与深链返回 text/html）+ 配置级断言共同证明：
      // 见 src/routes/assets-navigation.test.ts 顶部配置断言与 vite.config.test.ts。
      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.json()).toEqual({ ok: false, status: 404 });
    },
  );

  it("keeps click navigations on the signed click route", async () => {
    const response = await runtime.dispatchFetch(`${ORIGIN}/c/invalid`, { headers });
    expect(response.status).toBe(422);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ ok: false, status: 422 });
  });

  it("keeps API navigations on the Worker", async () => {
    const response = await runtime.dispatchFetch(`${ORIGIN}/api/health`, { headers });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toMatchObject({ status: "ok", environment: "test", db: "assets-test" });
  });

  it("routes Click API requests to the Worker instead of the SPA", async () => {
    const response = await runtime.dispatchFetch(`${ORIGIN}/click_api/v3`, { headers });
    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ error: "Unauthorized" });
  });
});
