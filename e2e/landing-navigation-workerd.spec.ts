import { test, expect, type Browser, type BrowserContext } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { externalLandingOfferExample } from "../web/src/lib/landing-delivery-form";

const miniflarePackage: string = "miniflare";
const esbuildPackage: string = "esbuild";
const wranglerPackage: string = "wrangler";
// Worker modules are checked by tsconfig.json, outside the browser DOM type graph.
const sqliteFixtureModule: string = "../src/lib/testing/sqlite-d1";
const clickTokenModule: string = "../src/lib/ct3";
const adminTokenModule: string = "../src/lib/jwt";
const { createTestD1 } = await import(sqliteFixtureModule);
const { createCt3 } = await import(clickTokenModule);
const { signJwt } = await import(adminTokenModule);
const { Miniflare } = await import(miniflarePackage);
const { build } = await import(esbuildPackage);
const { experimental_readRawConfig } = await import(wranglerPackage);
const secret = "local-navigation-click-secret-000000000000";
const adminSecret = "local-navigation-admin-secret-000000000000";
const spaMarker = "LOCAL_NAVIGATION_SPA_ASSET_FALLBACK";
const modes = ["paired", "independent"] as const;
const stages = ["before_click", "after_click"] as const;
const redirectTypes = ["302", "meta", "js", "double_meta", "without_referrer"] as const;
type Point = { indexes: string[]; blobs: string[]; doubles: number[] };
type Observations = { clicks: Point[]; progression: Point[]; uniqueCalls: number };
type ExternalRequest = { path: string; query: string; referer: string; kind: "landing" | "offer" | "asset" };
type NavigationResponse = { path: string; status: number; cache: string; referrer: string };
type LocalD1Statement = { bind(...values: unknown[]): LocalD1Statement; run(): Promise<unknown> };
type LocalD1Database = {
  prepare(sql: string): LocalD1Statement;
  batch(statements: LocalD1Statement[]): Promise<unknown[]>;
};

test.describe("real workerd assets and Chromium Landing delivery navigation", () => {
  let runtime: {
    ready: Promise<URL>;
    dispose(): Promise<void>;
    getD1Database(binding: string): Promise<LocalD1Database>;
  };
  let external: Server;
  let fixtureDirectory: string;
  let trackerOrigin: string;
  let externalOrigin: string;
  let DB: LocalD1Database;
  let token: string;
  const requests: ExternalRequest[] = [];

  test.beforeAll(async () => {
    test.setTimeout(60_000);
    fixtureDirectory = await mkdtemp(join(tmpdir(), "track-navigation-"));
    const assetDirectory = join(fixtureDirectory, "assets");
    await mkdir(assetDirectory);
    await writeFile(join(assetDirectory, "index.html"), `<h1>${spaMarker}</h1>`, "utf8");
    external = createServer((request, response) => {
      const url = new URL(request.url!, externalOrigin);
      const kind = url.pathname.startsWith("/landing/")
        ? "landing"
        : url.pathname.startsWith("/offer/")
          ? "offer"
          : "asset";
      requests.push({ path: url.pathname, query: url.search, referer: request.headers.referer ?? "", kind });
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.setHeader("Cache-Control", "no-store");
      if (kind === "landing") {
        // Use the exact snippet exported by the UI: no test-only rewriting or sanitization.
        response.end(
          `<!doctype html>${externalLandingOfferExample(trackerOrigin)}<h1>External Landing</h1><img src="/asset/${url.pathname.split("/").at(-1)}" alt="Fixture asset">`,
        );
      } else if (kind === "offer") response.end("<!doctype html><h1>Offer reached</h1>");
      else response.end("fixture asset");
    });
    await new Promise<void>((resolve) => external.listen(0, "127.0.0.1", resolve));
    const address = external.address();
    if (!address || typeof address === "string") throw new Error("External fixture did not listen");
    externalOrigin = `http://127.0.0.1:${address.port}`;
    const { rawConfig } = experimental_readRawConfig({ config: "wrangler.jsonc" });
    const output = await build({
      entryPoints: ["src/lib/testing/landing-navigation-worker.ts"],
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2022",
      external: ["cloudflare:workers"],
      write: false,
      logLevel: "silent",
    });
    runtime = new Miniflare({
      host: "127.0.0.1",
      port: 0,
      workers: [
        {
          config: {
            name: "landing-navigation-local-test",
            compatibilityDate: rawConfig.compatibility_date,
            compatibilityFlags: rawConfig.compatibility_flags,
            manifest: {
              mainModule: "index.js",
              modules: { "index.js": { type: "esm", contents: output.outputFiles[0].text } },
            },
            assets: {
              directory: assetDirectory,
              hasUserWorker: true,
              notFoundHandling: rawConfig.assets.not_found_handling,
              runWorkerFirst: rawConfig.assets.run_worker_first,
            },
            env: {
              DB: { type: "d1", id: "landing-navigation-local" },
              DOMAIN_CONFIG_CACHE: { type: "kv", id: "landing-navigation-domain-local" },
              LANDING_PAGE_CACHE: { type: "kv", id: "landing-navigation-landing-local" },
              AE_STATS_CACHE: { type: "kv", id: "landing-navigation-stats-local" },
              CLICK_AE: { type: "analytics-engine-dataset", name: "local_navigation_clicks" },
              PROGRESSION_AE: { type: "analytics-engine-dataset", name: "local_navigation_progression" },
              ENVIRONMENT: { type: "json", value: "preview" },
              LANDING_DELIVERY_PUBLISHER: { type: "json", value: "2" },
              CLICK_TOKEN_SECRET: { type: "json", value: secret },
              CLICK_TOKEN_SECRET_PREVIOUS: { type: "json", value: "" },
              ADMIN_JWT_SECRET: { type: "json", value: adminSecret },
              CF_VERSION_METADATA: {
                type: "json",
                value: {
                  id: "00000000-0000-4000-8000-000000000001",
                  tag: `gh-${"0".repeat(40)}`,
                  timestamp: new Date().toISOString(),
                },
              },
              UNIQUE_DO: { type: "durable-object", worker: "landing-navigation-local-test", exportName: "UniqueShard" },
              CLICK_CONTEXT_DO: {
                type: "durable-object",
                worker: "landing-navigation-local-test",
                exportName: "ClickContextShard",
              },
            },
            exports: {
              UniqueShard: { type: "durable-object", storage: "sqlite" },
              ClickContextShard: { type: "durable-object", storage: "sqlite" },
            },
          },
        },
      ],
    });
    trackerOrigin = (await runtime.ready).origin;
    DB = await runtime.getD1Database("DB");
    const migrated = await createTestD1();
    try {
      const schema = migrated.raw
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type IN ('table','index','trigger','view') AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'trigger' THEN 2 ELSE 3 END",
        )
        .all() as { sql: string }[];
      await DB.batch(schema.map(({ sql }) => DB.prepare(sql)));
    } finally {
      migrated.close();
    }
    await DB.prepare(
      "INSERT INTO app_settings(key,value) VALUES('privacy',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    )
      .bind(JSON.stringify({ allowCollectingData: true }))
      .run();
    token = (await signJwt("local-navigation-test", adminSecret)).token;
  });

  test.afterAll(async () => {
    await runtime?.dispose();
    if (external)
      await new Promise<void>((resolve, reject) => external.close((error) => (error ? reject(error) : resolve())));
    if (fixtureDirectory) {
      const target = resolve(fixtureDirectory);
      if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("track-navigation-"))
        throw new Error("Unexpected local navigation fixture cleanup path");
      await rm(target, { recursive: true, force: true });
    }
  });

  async function create(entity: string, body: Record<string, unknown>) {
    const response = await fetch(`${trackerOrigin}/api/admin/${entity}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const result = (await response.json()) as { row: Record<string, unknown> };
    expect(result, `${entity} creation status ${response.status}`).toHaveProperty("row");
    expect(response.status).toBe(201);
    return result.row;
  }
  const observations = (campaignId: string) =>
    fetch(`${trackerOrigin}/api/__navigation_test/observations?campaignId=${campaignId}`).then(
      (response) => response.json() as Promise<Observations>,
    );

  test("measures a fixed local 302 first-hop sample without following redirects", async () => {
    const label = "local-first-hop-302";
    const destination = `${externalOrigin}/offer/${label}`;
    const offer = await create("offers", { name: label, url: destination, redirect_type: "302" });
    const campaign = await create("campaigns", {
      name: label,
      state: "active",
      default_offer_id: String(offer.id),
      cost_model: "cpc",
      cost: 1.25,
    });
    const sampleCount = 30;
    const result = await new Promise<{ code: number; stdout: string }>((resolveResult, reject) => {
      execFile(
        process.execPath,
        [
          resolve("ops/scripts/dev/latency-probe.mjs"),
          `${trackerOrigin}/c/${campaign.id}`,
          String(sampleCount),
          "3000",
          destination,
        ],
        { timeout: 25_000, env: { ...process.env, NODE_USE_ENV_PROXY: "0", NO_PROXY: "127.0.0.1,localhost" } },
        (error, stdout) => {
          if (!error) resolveResult({ code: 0, stdout });
          else if (typeof error.code === "number") resolveResult({ code: error.code, stdout });
          else reject(error);
        },
      );
    });
    const sample = JSON.parse(result.stdout) as { p95: number; acceptance: { passed: boolean } };
    const evidence = {
      environment: "local-workerd",
      fixture: label,
      concurrency: 1,
      probeExitCode: result.code,
      sample,
    };
    await test.info().attach("local-first-hop-evidence", {
      contentType: "application/json",
      body: JSON.stringify(evidence, null, 2),
    });
    console.log(JSON.stringify(evidence));
    expect(sample).toMatchObject({
      n: sampleCount,
      successful: sampleCount,
      failed: 0,
      status_counts: { 302: sampleCount },
    });
    expect(Number.isFinite(sample.p95)).toBe(true);
    // Report the threshold result without making workstation speed a functional test dependency.
    expect(sample.acceptance.passed).toBe(sample.p95 < 300);
    expect(result.code).toBe(sample.acceptance.passed ? 0 : 1);
    expect(requests.some((request) => request.path === `/offer/${label}`)).toBe(false);
    expect((await observations(String(campaign.id))).clicks).toHaveLength(sampleCount);
  });

  for (const mode of modes)
    for (const stage of stages)
      for (const redirectType of redirectTypes) {
        test(`${mode} ${stage} ${redirectType}: external Landing through fixed CTA to Offer`, async ({
          browser,
        }, testInfo) => {
          const label = `${mode}-${stage}-${redirectType}`;
          const offer = await create("offers", {
            name: label,
            url: `${externalOrigin}/offer/${label}?keep=offer&keyword={keyword}&cost={cost}&sub_id_1={sub_id_1}`,
            redirect_type: "302",
          });
          const campaign = await create("campaigns", {
            name: label,
            state: "active",
            default_offer_id: String(offer.id),
            cost_model: "cpc",
            cost: 1.25,
          });
          const landing = await create("landings", {
            name: label,
            type: "redirect",
            state: "active",
            url: `${externalOrigin}/landing/${label}?keep=landing&keyword={keyword}`,
            redirect_type: redirectType,
          });
          const flow = await create("flows", {
            name: label,
            campaign_id: String(campaign.id),
            state: "active",
            landing_offer_mode: mode,
            offer_selection: stage,
            ...(mode === "paired"
              ? { rows: [{ landing_id: String(landing.id), offer_id: String(offer.id), weight: 100, position: 0 }] }
              : {
                  landing_pool: [{ landing_id: String(landing.id), weight: 100, position: 0 }],
                  offer_pool: [{ offer_id: String(offer.id), weight: 100, position: 0 }],
                }),
          });
          const captureResponse = await fetch(`${trackerOrigin}/api/__navigation_test/capture`, {
            method: "POST",
            body: JSON.stringify({ campaignId: String(campaign.id), flowId: String(flow.id) }),
          });
          expect(await captureResponse.json()).toEqual({ registered: { ok: true }, enabled: { ok: true } });
          const context: BrowserContext = await (browser as Browser).newContext();
          const page = await context.newPage();
          const trackerResponses: NavigationResponse[] = [];
          page.on("response", (response) => {
            const url = new URL(response.url());
            if (url.origin === trackerOrigin && response.request().isNavigationRequest())
              trackerResponses.push({
                path: url.pathname,
                status: response.status(),
                cache: response.headers()["cache-control"] ?? "",
                referrer: response.headers()["referrer-policy"] ?? "",
              });
          });
          try {
            await page.goto(
              `${trackerOrigin}/c/${campaign.id}?keyword=${encodeURIComponent("café & + test")}&sub_id_1=root-sub-1`,
            );
            await expect(page.getByRole("heading", { name: "External Landing" })).toBeVisible();
            const atLanding = await observations(String(campaign.id));
            expect(atLanding.clicks).toHaveLength(1);
            expect(atLanding.uniqueCalls).toBe(1);
            expect(atLanding.progression.map((point) => point.blobs[1])).toEqual(["landing_view"]);
            const cta = new URL((await page.locator("#offer-link").getAttribute("href"))!);
            expect(cta.origin).toBe(trackerOrigin);
            expect(cta.pathname).toMatch(/^\/cta\/cte2\./);
            await page.locator("#offer-link").click();
            await expect(page.getByRole("heading", { name: "Offer reached" })).toBeVisible();
            const finalUrl = new URL(page.url());
            expect(finalUrl.origin).toBe(externalOrigin);
            expect(finalUrl.pathname).toBe(`/offer/${label}`);
            expect(finalUrl.searchParams.get("keyword")).toBe("café & + test");
            expect(finalUrl.searchParams.get("cost")).toBe("1.25");
            expect(finalUrl.searchParams.get("sub_id_1")).toBe("root-sub-1");
            expect(finalUrl.searchParams.has("_cta")).toBe(false);
            expect(finalUrl.toString()).not.toContain("cte2.");
            const final = await observations(String(campaign.id));
            expect(final.clicks).toHaveLength(1);
            expect(final.uniqueCalls).toBe(atLanding.uniqueCalls);
            expect(final.clicks[0].doubles.slice(0, 2)).toEqual([1, 1.25]);
            expect(final.progression.map((point) => point.blobs[1])).toEqual(["landing_view", "offer_visit"]);
            const root = await createCt3().verify(finalUrl.searchParams.get("subid")!, secret, "");
            expect(root).toMatchObject({
              clickId: final.clicks[0].blobs[0],
              campaignId: String(campaign.id),
              flowId: String(flow.id),
              landingId: String(landing.id),
              offerId: String(offer.id),
            });
            expect(final.progression.map((point) => point.blobs[3])).toEqual([root!.clickId, root!.clickId]);
            expect(JSON.stringify(final)).not.toContain("cte2.");
            const externalVisits = requests.filter((request) => request.path.endsWith(`/${label}`));
            expect(externalVisits.filter((request) => request.kind !== "asset").map((request) => request.kind)).toEqual(
              ["landing", "offer"],
            );
            expect(externalVisits.every((request) => request.referer === "")).toBe(true);
            expect(trackerResponses.filter((response) => response.path.startsWith("/c/"))).toHaveLength(1);
            expect(trackerResponses.filter((response) => response.path.startsWith("/cta/"))).toHaveLength(1);
            expect(trackerResponses.filter((response) => response.path.startsWith("/lp-redirect/"))).toHaveLength(
              redirectType === "double_meta" ? 1 : 0,
            );
            expect(
              trackerResponses.every(
                (response) => response.cache.includes("no-store") && response.referrer === "no-referrer",
              ),
            ).toBe(true);
            await testInfo.attach("local-navigation-evidence", {
              contentType: "application/json",
              body: JSON.stringify(
                {
                  label,
                  trackerResponses: trackerResponses.map((response) => ({
                    ...response,
                    path: response.path.replace(/(cta|lp-redirect)\/.*/, "$1/[opaque]"),
                  })),
                  externalVisits: externalVisits.map(({ query: _query, ...request }) => request),
                  final,
                },
                null,
                2,
              ),
            });
          } finally {
            await context.close();
          }
        });
      }
});
