import { describe, it, expect, vi } from "vitest";

import { createLandingSiteRouter } from "./site-routes";
import { unpackZip } from "../../lib/landing-site/zip";
import { replaceLandingSite, readLandingSiteIndex, readSiteFile } from "../../lib/landing-site/store";
import { buildZip } from "../../lib/testing/zip-fixture";
import type { Env } from "../../types";

function makeKv() {
  const store = new Map<string, string>();
  return {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    put: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    delete: vi.fn(async (key: string) => {
      store.delete(key);
    }),
    __store: store,
  } as unknown as Env["LANDING_PAGE_CACHE"] & { __store: Map<string, string> };
}

function env(kv: ReturnType<typeof makeKv>): Env {
  return { LANDING_PAGE_CACHE: kv } as unknown as Env;
}

const decoder = new TextDecoder();

async function seedSite(kv: ReturnType<typeof makeKv>, entries: Parameters<typeof buildZip>[0]) {
  const zip = await buildZip(entries);
  const unpacked = await unpackZip(zip);
  const id = "lp1";
  await replaceLandingSite(env(kv), id, unpacked.files);
  return { id, unpacked };
}

/** 带 Env bindings 调用独立路由（Hono request 第三参提供 Bindings，否则 c.env 为 undefined）。 */
function request(router: ReturnType<typeof createLandingSiteRouter>, kv: ReturnType<typeof makeKv>, url: string) {
  return router.request(url, {}, env(kv));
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
    // 非 HTML 资产不受宏/CTA 影响，保持既有公共缓存头。
    expect(css.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(await css.text()).toBe("body{color:red}");

    const img = await request(router, kv, `http://tracker.example/site/${id}/assets/img/logo.webp`);
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/webp");
    expect(Array.from(new Uint8Array(await img.arrayBuffer()))).toEqual([255, 216, 255, 224]);
  });

  it("rejects path traversal on serve (both bare and URL-encoded)", async () => {
    const kv = makeKv();
    const router = createLandingSiteRouter();
    const { id } = await seedSite(kv, [{ path: "index.html", content: "ok" }]);
    // 穿越不可达，具体 4xx 由 Hono/URL 规范化决定（裸 `..` 被 URL 解析器折叠、编码形态由路径白名单拒绝），
    // 关键是绝不返回 2xx、绝不放行内容。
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
});
