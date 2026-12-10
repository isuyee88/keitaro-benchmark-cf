// direct-visit.workerd.test.ts —— 真实 workerd HTMLRewriter 下的「直访 LP ⇒ CTA 可归因」验收（#1194 P0-4）。
//
// 审计 F1：编辑器展示的 Access URL 三条入口（`/lp/<alias>`、`<域名>/<alias>`、`/lp/site/<id>`）
// 返回的 HTML 里 CTA 仍是发布契约强制的字面量 `<a href="{offer}">`，访客点击跳到
// `/当前路径/{offer}` → 零转化零归因。
//
// 本用例把 landing-alias.ts / site-routes.ts 一起打进真实 workerd 跑：
//   - CTA 重写必须走 HTMLRewriter（Node 单测无 HTMLRewriter，纯字符串替换会漏掉
//     脚本/注释/URL 上下文，且无法安全处理入站 query）；
//   - `/lp/<alias>` 与 `/lp/site/<id>` 必须输出同一语义：`/c/<campaignId>` + 原 query；
//   - 没有 Campaign 归属时绝不能生成破损链接，也不能再吐 `{offer}` 字面量。
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Keep Node runtime package types out of the Worker's ambient binding types.
const miniflarePackage: string = "miniflare";
const esbuildPackage: string = "esbuild";
const { Miniflare } = await import(miniflarePackage);
const { build } = await import(esbuildPackage);

const ALIAS_HTML = '<h1>Alias {offer_name}</h1><a class="cta" href="{offer}">Continue</a>';
const SITE_HTML = '<h1>Site {offer_name}</h1><p>{offer_value:payout}</p><a class="cta" href="{offer}">Continue</a>';

function fixtureCode(): string {
  return `
import { deliverLandingByAlias } from "../landing-alias";
import { createLandingSiteRouter } from "../../modules/landings/site-routes";

const ALIAS_HTML = ${JSON.stringify(ALIAS_HTML)};
const SITE_HTML = ${JSON.stringify(SITE_HTML)};

// 只读 D1 桩：landings.id = 1 关联 Campaign 1；其余 landing 没有 Campaign 归属。
function rowFor(sql, params) {
  const key = String(params[0]);
  if (sql.indexOf("FROM landings") >= 0) return { campaign_id: key === "1" ? "1" : null };
  if (sql.indexOf("FROM campaigns c") >= 0) {
    if (key !== "1") return null;
    return {
      default_offer_id: "9",
      offer_name: "Offer A",
      offer_values: '[{"name":"payout","value":"5"}]',
    };
  }
  return null;
}
const DB = {
  prepare(sql) {
    return {
      bind(...params) {
        return { first: async () => rowFor(sql, params) };
      },
    };
  },
};

// 站点 KV：id=1 与 id=2 使用同一份 SITE_HTML，只有 D1 的 Campaign 归属不同。
const store = new Map();
function seed(id, html) {
  store.set("landing-site:" + id + ":index", JSON.stringify({
    v: 1,
    files: [{ path: "index.html", type: "text/html", size: html.length, isHtml: true }],
    index: "index.html",
    uploadedAt: "2026-12-10T00:00:00.000Z",
  }));
  store.set("landing-site:" + id + ":file:index.html", btoa(html));
}
seed("1", SITE_HTML);
seed("2", SITE_HTML);
const ENV = {
  DB,
  LANDING_PAGE_CACHE: {
    get: async (key) => store.get(key) ?? null,
    put: async (key, value) => { store.set(key, value); },
    delete: async (key) => { store.delete(key); },
  },
};

const router = createLandingSiteRouter();
const aliasRow = (campaignId) => ({
  id: 1,
  campaign_id: campaignId,
  name: "Alias LP",
  type: "local",
  html: ALIAS_HTML,
  url: null,
  redirect_type: "302",
  action_type: null,
  action_payload: null,
  domain_id: null,
  alias: "promo",
  state: "active",
});

async function inspect(response) {
  const body = await response.text();
  const anchors = [];
  await new HTMLRewriter()
    .on("a", { element(element) { anchors.push(Object.fromEntries(element.attributes)); } })
    .transform(new Response(body))
    .text();
  return Response.json({ status: response.status, headers: Object.fromEntries(response.headers), body, anchors });
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const qs = url.searchParams.get("qs") || "";
    if (url.pathname.indexOf("/alias/") === 0) {
      const campaign = url.searchParams.get("campaign");
      const row = aliasRow(campaign === "none" ? null : campaign);
      return inspect(await deliverLandingByAlias(ENV, row, new Request("https://lp.example/promo" + qs)));
    }
    return inspect(await router.request("https://tracker.example" + url.pathname + qs, {}, ENV));
  },
};
`;
}

interface Inspected {
  status: number;
  headers: Record<string, string>;
  body: string;
  anchors: Record<string, string>[];
}

describe("直访 Landing 的 CTA 在真实 workerd 下可归因（#1194）", () => {
  let runtime: {
    ready: Promise<URL>;
    dispose(): Promise<void>;
    dispatchFetch(url: string, init?: RequestInit): Promise<Response>;
  };

  beforeAll(async () => {
    const { outputFiles } = await build({
      stdin: {
        contents: fixtureCode(),
        resolveDir: "src/lib/landing-site",
        loader: "ts",
      },
      bundle: true,
      write: false,
      format: "esm",
      platform: "neutral",
      // ipaddr.js（flow filters）只有 CommonJS main 字段；workerd 不需要 node 条件。
      mainFields: ["module", "main"],
      conditions: ["worker", "browser", "import"],
    });
    const code = outputFiles[0].text;
    runtime = new Miniflare({
      workers: [
        {
          config: {
            name: "landing-direct-visit-test",
            compatibilityDate: "2026-11-10",
            manifest: {
              mainModule: "index.js",
              modules: { "index.js": { type: "esm", contents: code } },
            },
          },
        },
      ],
    });
    await runtime.ready;
  }, 20000);

  afterAll(async () => {
    await runtime?.dispose();
  });

  async function inspect(path: string): Promise<Inspected> {
    const response = await runtime.dispatchFetch(`https://local.test${path}`, { method: "GET" });
    return (await response.json()) as Inspected;
  }

  const ctaAnchors = (result: Inspected) => result.anchors.filter((anchor) => anchor.class === "cta");

  it("GET /lp/<alias>：CTA 指向 /c/<campaignId>、保留入站 query，且不再吐 {offer}", async () => {
    const result = await inspect(`/alias/1?campaign=1&qs=${encodeURIComponent("?sub_id_1=zone9&source=42")}`);
    expect(result.status).toBe(200);
    expect(result.body).not.toContain("{offer}");
    expect(result.headers["cache-control"]).toBe("private, no-store");
    expect(result.headers["referrer-policy"]).toBe("no-referrer");
    expect(result.headers["x-content-type-options"]).toBe("nosniff");
    expect(result.headers["content-type"]).toContain("text/html");
    // 直访也能拿到该 Campaign 默认 Offer 的宏值（不再是裸占位符）。
    expect(result.body).toContain("Alias Offer A");
    expect(ctaAnchors(result)).toEqual([{ class: "cta", href: "/c/1?sub_id_1=zone9&source=42" }]);
  });

  it("GET <域名>/<alias>：同一条渲染链（host-policy 与 /lp/<alias> 共用 deliverLandingByAlias）", async () => {
    // host-policy 的根路径别名交付就是调用 deliverLandingByAlias，故此处以同一函数 + 无 query 验证。
    const result = await inspect(`/alias/1?campaign=1&qs=${encodeURIComponent("")}`);
    expect(result.status).toBe(200);
    expect(result.body).not.toContain("{offer}");
    expect(ctaAnchors(result)).toEqual([{ class: "cta", href: "/c/1" }]);
  });

  it("GET /lp/site/<id>：同样把 CTA 重写为 /c/<campaignId> 并保留入站 query", async () => {
    const result = await inspect(`/site/1/?qs=${encodeURIComponent("?sub_id_1=zone9&source=42")}`);
    expect(result.status).toBe(200);
    expect(result.body).not.toContain("{offer}");
    expect(result.headers["cache-control"]).toBe("private, no-store");
    expect(result.headers["referrer-policy"]).toBe("no-referrer");
    expect(result.headers["x-content-type-options"]).toBe("nosniff");
    expect(result.body).toContain("Site Offer A");
    expect(result.body).toContain("5");
    expect(ctaAnchors(result)).toEqual([{ class: "cta", href: "/c/1?sub_id_1=zone9&source=42" }]);
  });

  it("无 Campaign 归属时不吐 {offer}、也不生成破损链接（明确标记未配置）", async () => {
    for (const path of [
      `/alias/1?campaign=none&qs=${encodeURIComponent("?sub_id_1=zone9")}`,
      `/site/2/?qs=${encodeURIComponent("?sub_id_1=zone9")}`,
    ]) {
      const result = await inspect(path);
      expect(result.status).toBe(200);
      expect(result.body).not.toContain("{offer}");
      const [cta] = ctaAnchors(result);
      expect(cta).toBeDefined();
      // 没有 href 就不会跳到 /当前路径/{offer}；标记让运营/排障一眼看出未配置。
      expect(cta).not.toHaveProperty("href");
      expect(cta["data-lp-cta"]).toBe("unconfigured");
      expect(ctaAnchors(result).some((anchor) => (anchor.href ?? "").includes("/c/"))).toBe(false);
    }
  });
});
