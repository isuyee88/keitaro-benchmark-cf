import { describe, it, expect, vi } from "vitest";
import { app, isLikelyProbeNotFoundPath } from "../src/app";

// M1 单元测试：health 路由（纯 Hono app.request，不落真实 DB）。
// 注意：测试环境没有 c.env.DB binding → 返回 degraded(unbound) 且 200；DB 绑定存在但探测失败 → 503。
describe("GET /api/health", () => {
  it("returns 200 with status field", async () => {
    const res = await app.request("/api/health", {}, { DB: null as never, ENVIRONMENT: "test" });
    expect(res.status).toBe(200);
    // 探针要求实时，不进入任何缓存层
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as Record<string, string>;
    expect(["ok", "degraded"]).toContain(body["status"]);
    expect(body["version"]).toBe("0.1.0");
    expect(body["ts"]).toBeTruthy();
  });

  it("degraded and still 200 when DB binding is absent", async () => {
    const res = await app.request("/api/health", {}, { DB: null as never, ENVIRONMENT: "test" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, string>;
    expect(body["status"]).toBe("degraded");
    expect(body["db"]).toBe("unbound");
  });

  it("returns 503 degraded when DB binding is present but unreachable", async () => {
    const failingDb = {
      prepare: () => {
        throw new Error("d1 down");
      },
    } as never;
    const res = await app.request("/api/health", {}, { DB: failingDb, ENVIRONMENT: "test" });
    expect(res.status).toBe(503);
    const body = (await res.json()) as Record<string, string>;
    expect(body["status"]).toBe("degraded");
    expect(body["db"]).toBe("error");
  });

  it("responds 404 on unknown api path (not swallowed by assets)", async () => {
    const res = await app.request("/api/nope", {}, { DB: null as never, ENVIRONMENT: "test" });
    expect(res.status).toBe(404);
  });
});

// #974 S1：D1 用量归因默认关闭；仅当 header 与 D1_USAGE_TOKEN 完全一致时才包装并回响应头。
describe("D1 usage attribution (opt-in)", () => {
  const fakeDb = {
    prepare: () => ({
      bind: () => ({ first: async () => ({ value: "1.0.0" }) }),
      first: async () => ({ value: "1.0.0" }),
    }),
  } as never;

  it("无 token 时即使带 header 也不包装", async () => {
    const res = await app.request(
      "/api/health",
      { headers: { "x-d1-usage": "tok" } },
      {
        DB: fakeDb,
        ENVIRONMENT: "test",
      },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("x-d1-usage")).toBeNull();
  });

  it("token 不匹配时不包装", async () => {
    const res = await app.request(
      "/api/health",
      { headers: { "x-d1-usage": "wrong" } },
      {
        DB: fakeDb,
        D1_USAGE_TOKEN: "tok",
        ENVIRONMENT: "test",
      },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("x-d1-usage")).toBeNull();
  });

  it("header 与 token 一致时回 x-d1-usage 与 Server-Timing", async () => {
    const res = await app.request(
      "/api/health",
      { headers: { "x-d1-usage": "tok" } },
      {
        DB: fakeDb,
        D1_USAGE_TOKEN: "tok",
        ENVIRONMENT: "test",
      },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("x-d1-usage")).toMatch(/^q=\d+ r=\d+ w=\d+$/);
    expect(res.headers.get("server-timing") ?? "").toContain("db;desc=");
    const body = (await res.json()) as Record<string, string>;
    expect(body["db"]).toBe("1.0.0");
  });
});

describe("Probe fast-404 & SPA CSP cache", () => {
  it("isLikelyProbeNotFoundPath 拦截扫描探针（含隐藏点文件与调试端点）但放行合法 SPA 深链与静态根文件", () => {
    expect(isLikelyProbeNotFoundPath("/wp-login.php")).toBe(true);
    expect(isLikelyProbeNotFoundPath("/.env")).toBe(true);
    expect(isLikelyProbeNotFoundPath("/.npmrc")).toBe(true);
    expect(isLikelyProbeNotFoundPath("/.htaccess")).toBe(true);
    expect(isLikelyProbeNotFoundPath("/.aws/credentials")).toBe(true);
    expect(isLikelyProbeNotFoundPath("/.git/config")).toBe(true);
    expect(isLikelyProbeNotFoundPath("/.git-credentials")).toBe(true);
    expect(isLikelyProbeNotFoundPath("/_profiler/phpinfo")).toBe(true);
    expect(isLikelyProbeNotFoundPath("/_profiler")).toBe(true);
    expect(isLikelyProbeNotFoundPath("/debug/vars")).toBe(true);
    expect(isLikelyProbeNotFoundPath("/debug/pprof/cmdline")).toBe(true);
    expect(isLikelyProbeNotFoundPath("/_debugbar/open")).toBe(true);
    expect(isLikelyProbeNotFoundPath("/phpinfo")).toBe(true);
    expect(isLikelyProbeNotFoundPath("/actuator/env")).toBe(true);
    expect(isLikelyProbeNotFoundPath("/server-status")).toBe(true);
    expect(isLikelyProbeNotFoundPath("/@id/react")).toBe(true);
    expect(isLikelyProbeNotFoundPath("/README.md")).toBe(true);
    expect(isLikelyProbeNotFoundPath("/package.json")).toBe(true);

    expect(isLikelyProbeNotFoundPath("/.well-known/acme-challenge/token")).toBe(false);
    expect(isLikelyProbeNotFoundPath("/campaigns/61")).toBe(false);
    expect(isLikelyProbeNotFoundPath("/robots.txt")).toBe(false);
    expect(isLikelyProbeNotFoundPath("/manifest.json")).toBe(false);
    expect(isLikelyProbeNotFoundPath("/favicon.ico")).toBe(false);
    expect(isLikelyProbeNotFoundPath("/assets/index.js")).toBe(false);
  });

  it("扫描探针路径直接 404，不触发 D1 查域与 ASSETS.fetch", async () => {
    const assetsFetch = vi.fn(
      async () =>
        new Response('<html><div id="root"></div></html>', {
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    );
    const dbPrepare = vi.fn(() => {
      throw new Error("should not query DB on probe path");
    });
    const env = {
      DB: { prepare: dbPrepare } as never,
      ENVIRONMENT: "test",
      ASSETS: { fetch: assetsFetch } as never,
    };

    const wpProbe = await app.request("/wp-login.php", {}, env);
    expect(wpProbe.status).toBe(404);
    const npmrcProbe = await app.request("/.npmrc", {}, env);
    expect(npmrcProbe.status).toBe(404);
    const profilerProbe = await app.request("/_profiler/phpinfo", {}, env);
    expect(profilerProbe.status).toBe(404);
    const debugVarsProbe = await app.request("/debug/vars", {}, env);
    expect(debugVarsProbe.status).toBe(404);
    expect(assetsFetch).not.toHaveBeenCalled();
    expect(dbPrepare).not.toHaveBeenCalled();

    const spa = await app.request("/campaigns/61", {}, { DB: null as never, ENVIRONMENT: "test", ASSETS: env.ASSETS });
    expect(spa.status).toBe(200);
    expect(assetsFetch).toHaveBeenCalledOnce();
  });

  it("本地 Vite dev 放行 /web/src/*.json 模块请求，生产域名仍快速 404", async () => {
    const assetsFetch = vi.fn(
      async () => new Response('export default {"ok":true};', { headers: { "content-type": "text/javascript" } }),
    );
    const localEnv = { DB: null as never, ENVIRONMENT: "local-fixture", ASSETS: { fetch: assetsFetch } as never };
    const prodEnv = { DB: null as never, ENVIRONMENT: "prod", ASSETS: { fetch: assetsFetch } as never };

    const devLocale = await app.request("http://127.0.0.1:8811/web/src/locales/en-US.json?import", {}, localEnv);
    expect(devLocale.status).toBe(200);
    expect(assetsFetch).toHaveBeenCalledOnce();

    const prodLocale = await app.request("https://p.isuyee.com/web/src/locales/en-US.json?import", {}, prodEnv);
    expect(prodLocale.status).toBe(404);
    expect(assetsFetch).toHaveBeenCalledOnce();
  });

  it("相同内联脚本的 SPA 响应复用 CSP 哈希缓存，仅计算一次 SHA-256", async () => {
    const html =
      '<!doctype html><html><head><script>window.__BOOT__="csp-cache-test-v1";</script></head><body><div id="root"></div></body></html>';
    const assetsFetch = vi.fn(async () => new Response(html, { headers: { "content-type": "text/html" } }));
    const env = { DB: null as never, ENVIRONMENT: "test", ASSETS: { fetch: assetsFetch } as never };
    const digestSpy = vi.spyOn(crypto.subtle, "digest");
    try {
      const r1 = await app.request("/dashboard", {}, env);
      const r2 = await app.request("/reports", {}, env);
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(r1.headers.get("Content-Security-Policy")).toContain("sha256-");
      expect(r2.headers.get("Content-Security-Policy")).toBe(r1.headers.get("Content-Security-Policy"));
      expect(digestSpy).toHaveBeenCalledTimes(1);
    } finally {
      digestSpy.mockRestore();
    }
  });
});
