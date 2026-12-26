import { afterEach, describe, it, expect, vi } from "vitest";
import { Hono } from "hono";
import { timing } from "hono/timing";

import { createLandingSiteRouter } from "./site-routes";
import { renderSmartOfferDemoLanding } from "./smart-demo";
import { unpackZip } from "../../lib/landing-site/zip";
import { replaceLandingSite, readLandingSiteIndex, readSiteFile } from "../../lib/landing-site/store";
import { buildZip } from "../../lib/testing/zip-fixture";
import type { Env } from "../../types";

function makeKv() {
  const store = new Map<string, string>();
  const getCalls: string[] = [];
  return {
    get: vi.fn(async (key: string) => {
      getCalls.push(key);
      return store.get(key) ?? null;
    }),
    put: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    delete: vi.fn(async (key: string) => {
      store.delete(key);
    }),
    __store: store,
    __getCalls: getCalls,
  } as unknown as Env["LANDING_PAGE_CACHE"] & { __store: Map<string, string>; __getCalls: string[] };
}

function withImmutableHeaders(res: Response): Response {
  const immutableHeaders = new Proxy(res.headers, {
    get(target, prop) {
      if (prop === "append" || prop === "set" || prop === "delete") {
        return () => {
          throw new TypeError("Can't modify immutable headers.");
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return new Proxy(res, {
    get(target, prop) {
      if (prop === "headers") return immutableHeaders;
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function makeMemoryCache(opts: { immutable?: boolean } = {}) {
  const map = new Map<string, Response>();
  return {
    match: vi.fn(async (req: Request) => {
      const hit = map.get(req.url);
      if (!hit) return undefined;
      const cloned = hit.clone();
      return opts.immutable ? withImmutableHeaders(cloned) : cloned;
    }),
    put: vi.fn(async (req: Request, res: Response) => {
      map.set(req.url, res.clone());
    }),
    __map: map,
  };
}

function env(kv: ReturnType<typeof makeKv>): Env {
  return { LANDING_PAGE_CACHE: kv } as unknown as Env;
}

const decoder = new TextDecoder();
const originalCaches = (globalThis as { caches?: unknown }).caches;

afterEach(() => {
  if (originalCaches === undefined) {
    delete (globalThis as { caches?: unknown }).caches;
  } else {
    (globalThis as { caches?: unknown }).caches = originalCaches;
  }
});

async function seedSite(kv: ReturnType<typeof makeKv>, entries: Parameters<typeof buildZip>[0]) {
  const zip = await buildZip(entries);
  const unpacked = await unpackZip(zip);
  const id = "lp1";
  await replaceLandingSite(env(kv), id, unpacked.files);
  return { id, unpacked };
}

/** 带 Env bindings 调用独立路由（Hono request 第三参提供 Bindings，否则 c.env 为 undefined）。 */
function request(
  router: ReturnType<typeof createLandingSiteRouter>,
  kv: ReturnType<typeof makeKv>,
  url: string,
  init: RequestInit = {},
) {
  return router.request(url, init, env(kv));
}

describe("landing site store + serve (createLandingSiteRouter)", () => {
  it("serves index.html on root and subdir assets with correct content type", async () => {
    const kv = makeKv();
    const router = createLandingSiteRouter();
    const { id } = await seedSite(kv, [
      { path: "index.html", content: "<h1 id=s-title>Hello</h1><link rel=stylesheet href=css/app.css>" },
      { path: "css/app.css", content: "body{color:red}" },
      { path: "assets/img/logo.webp", content: new Uint8Array([255, 216, 255, 224]) },
    ]);

    const index = await request(router, kv, `http://tracker.example/site/${id}/`);
    expect(index.status).toBe(200);
    expect(index.headers.get("content-type")).toContain("text/html");
    // #1194：HTML 含按请求的 CTA query / Offer 宏，必须 private,no-store（不得按站点缓存复用给别的访客）。
    expect(index.headers.get("cache-control")).toBe("private, no-store");
    expect(index.headers.get("referrer-policy")).toBe("no-referrer");
    expect(index.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await index.text()).toContain("<h1 id=s-title>Hello</h1>");

    const rootToo = await request(router, kv, `http://tracker.example/site/${id}`);
    expect(rootToo.status).toBe(200);
    expect(await rootToo.text()).toContain("Hello");

    const css = await request(router, kv, `http://tracker.example/site/${id}/css/app.css`);
    expect(css.status).toBe(200);
    expect(css.headers.get("content-type")).toBe("text/css; charset=utf-8");
    // 非 HTML 资产不受宏/CTA 影响，保持既有公共缓存头并附带 ETag。
    expect(css.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(css.headers.get("etag")).toBeTruthy();
    expect(await css.text()).toBe("body{color:red}");

    const img = await request(router, kv, `http://tracker.example/site/${id}/assets/img/logo.webp`);
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/webp");
    expect(Array.from(new Uint8Array(await img.arrayBuffer()))).toEqual([255, 216, 255, 224]);
  });

  it("serves 304 Not Modified on If-None-Match and uses edge cache for non-HTML assets", async () => {
    const cache = makeMemoryCache();
    (globalThis as { caches?: unknown }).caches = { default: cache };

    const kv = makeKv();
    const router = createLandingSiteRouter();
    const { id } = await seedSite(kv, [
      { path: "index.html", content: "<h1>Hi</h1>" },
      { path: "css/app.css", content: "body{color:green}" },
    ]);

    const first = await request(router, kv, `http://tracker.example/site/${id}/css/app.css`);
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();
    expect(cache.put).toHaveBeenCalledTimes(1);

    // Conditional request returns 304 without reading file payload again
    const fileGetsBefore = kv.__getCalls.filter((k) => k.includes(":file:")).length;
    const notMod = await request(router, kv, `http://tracker.example/site/${id}/css/app.css`, {
      headers: { "If-None-Match": etag as string },
    });
    expect(notMod.status).toBe(304);
    const fileGetsAfter = kv.__getCalls.filter((k) => k.includes(":file:")).length;
    expect(fileGetsAfter).toBe(fileGetsBefore);

    // Unconditional second request hits caches.default without reading file payload again
    const cachedRes = await request(router, kv, `http://tracker.example/site/${id}/css/app.css`);
    expect(cachedRes.status).toBe(200);
    expect(await cachedRes.text()).toBe("body{color:green}");
    const fileGetsAfterHit = kv.__getCalls.filter((k) => k.includes(":file:")).length;
    expect(fileGetsAfterHit).toBe(fileGetsBefore);
  });

  it("clones immutable caches.default site asset responses for Hono timing() middleware", async () => {
    const cache = makeMemoryCache({ immutable: true });
    (globalThis as { caches?: unknown }).caches = { default: cache };

    const kv = makeKv();
    const { id } = await seedSite(kv, [
      { path: "index.html", content: "<h1>Hi</h1>" },
      { path: "css/app.css", content: "body{color:blue}" },
    ]);
    const app = new Hono<{ Bindings: Env }>();
    app.use("*", timing());
    app.route("/lp", createLandingSiteRouter());

    const first = await app.request(`http://tracker.example/lp/site/${id}/css/app.css`, {}, env(kv));
    expect(first.status).toBe(200);
    expect(first.headers.get("server-timing")).toBeTruthy();

    const second = await app.request(`http://tracker.example/lp/site/${id}/css/app.css`, {}, env(kv));
    expect(second.status).toBe(200);
    expect(second.headers.get("server-timing")).toBeTruthy();
    expect(await second.text()).toBe("body{color:blue}");
  });

  it("rejects path traversal on serve (both bare and URL-encoded)", async () => {
    const kv = makeKv();
    const router = createLandingSiteRouter();
    const { id } = await seedSite(kv, [{ path: "index.html", content: "ok" }]);
    const attempts = [
      `http://tracker.example/site/${id}/../secret`,
      `http://tracker.example/site/${id}/%2e%2e/secret`,
      `http://tracker.example/site/${id}/..%5csecret`,
      `http://tracker.example/%2e%2e/${id}/index.html`,
    ];
    for (const url of attempts) {
      const res = await request(router, kv, url);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
      expect(await res.text()).not.toBe("ok");
    }
  });

  it("returns 404 for missing files and unknown landing", async () => {
    const kv = makeKv();
    const router = createLandingSiteRouter();
    const { id } = await seedSite(kv, [{ path: "index.html", content: "ok" }]);
    expect((await request(router, kv, `http://t/site/${id}/nope.js`)).status).toBe(404);
    expect((await request(router, kv, "http://t/site/unknown/")).status).toBe(404);
  });

  it("applies offer macros to served HTML via resolveOffer", async () => {
    const kv = makeKv();
    const router = createLandingSiteRouter({
      resolveOffer: async () => ({ offerName: "Best <Shoes>", offerValues: { payout: "5 & up" } }),
    });
    const { id } = await seedSite(kv, [
      { path: "index.html", content: "<h1>{offer_name}</h1><p>{offer_value:payout}</p>" },
    ]);
    const res = await request(router, kv, `http://tracker.example/site/${id}/`);
    const html = await res.text();
    expect(html).toContain("Best &lt;Shoes&gt;");
    expect(html).toContain("5 &amp; up");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("leaves macros literal when no offer context resolves", async () => {
    const kv = makeKv();
    const router = createLandingSiteRouter();
    const { id } = await seedSite(kv, [{ path: "index.html", content: "<h1>{offer_name}</h1>" }]);
    const html = await (await request(router, kv, `http://tracker.example/site/${id}/index.html`)).text();
    expect(html).toContain("{offer_name}");
  });

  it("overwriting a new zip clears stale file keys from the previous site", async () => {
    const kv = makeKv();
    const a = await seedSite(kv, [
      { path: "index.html", content: "v1" },
      { path: "old.js", content: "stale" },
    ]);
    await seedSite(kv, [{ path: "index.html", content: "v2" }]);
    expect(await readLandingSiteIndex(env(kv), a.id)).not.toBeNull();
    expect((await readLandingSiteIndex(env(kv), a.id))?.files.map((f) => f.path)).toEqual(["index.html"]);
    expect(await readSiteFile(env(kv), a.id, "old.js")).toBeNull();
    const reload = await readSiteFile(env(kv), a.id, "index.html");
    expect(reload && decoder.decode(reload)).toBe("v2");
  });

  it("serves ad-compliant /smart-offer-demo when demoHandler is mounted and omits it otherwise", async () => {
    const kv = makeKv();
    const slimRouter = createLandingSiteRouter();
    expect((await request(slimRouter, kv, "http://tracker.example/smart-offer-demo")).status).toBe(404);

    const router = createLandingSiteRouter({ demoHandler: renderSmartOfferDemoLanding });
    const res = await request(router, kv, "http://tracker.example/smart-offer-demo?click_id=demo_sub_2026");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const html = await res.text();
    // Ad-policy compliance: editorial methodology, FAQPage JSON-LD, policy drawers, no debug panel by default
    expect(html).toContain("mod-methodology");
    expect(html).toContain("mod-faq");
    expect(html).toContain('"@type":"FAQPage"');
    expect(html).toContain("mod-policy-grid");
    expect(html).toContain("mod-sticky-toc");
    expect(html).toContain("mod-vs-grid");
    expect(html).toContain('data-quiz="1"');
    expect(html).not.toContain("smart-subid-inspector");
    // Smart Sub ID injection across all 5 affiliate networks right after Offer ID
    expect(html).toContain('data-tc-smart-tracker="1"');
    expect(html).toContain("offer_id=88421&amp;aff_sub=demo_sub_2026&amp;aff_id=4012");
    expect(html).toContain("offer_id=55210&amp;subId1=demo_sub_2026");
    expect(html).toContain("oid=33912&amp;sub1=demo_sub_2026&amp;affid=778");
    expect(html).toContain("offer_id=10492&amp;sid=demo_sub_2026");
    expect(html).toContain("awinmid=6610&amp;clickref=demo_sub_2026&amp;awinaffid=99102");

    // Debug inspector only appears when explicitly requested with ?debug=1
    const debugRes = await request(
      router,
      kv,
      "http://tracker.example/smart-offer-demo?click_id=demo_sub_2026&debug=1",
    );
    expect(debugRes.status).toBe(200);
    expect(await debugRes.text()).toContain("smart-subid-inspector");
  });
});
