// host-policy.test.ts —— #147：Host 策略（字段→真实 Host 入口消费者）纯判定 + 中间件集成。
// 覆盖 admin_dashboard gate / catch_not_found 兜底 / allow_indexing robots / https_only 跳转。
import { describe, it, expect, beforeEach } from "vitest";

import { app } from "../app";
import { createTestD1 } from "./testing/sqlite-d1";
import {
  resolveHostPolicy,
  robotsTxtBody,
  isAdminEntryPath,
  isAssetPath,
  isServicePath,
  loadHostPolicyCached,
  invalidateHostPolicyCache,
  type HostTrackingDomainRow,
} from "./host-policy";

let DB: any;

const base = (over: Partial<HostTrackingDomainRow> = {}): HostTrackingDomainRow => ({
  hostname: "track.example.com",
  status: "active",
  cf_status: "attached",
  admin_dashboard: 0,
  catch_not_found: 0,
  default_campaign_id: null,
  allow_indexing: 0,
  https_only: 1,
  index_page: "disabled",
  ...over,
});

const req = (
  path: string,
  scheme: "http" | "https" = "https",
): { host: string; path: string; scheme: "http" | "https" } => ({
  host: "track.example.com",
  path,
  scheme,
});

beforeEach(async () => {
  DB = await createTestD1();
});

async function seedDomain(hostname: string, o: Partial<HostTrackingDomainRow> = {}) {
  const row = base({ ...o, hostname });
  DB.raw.exec(
    `INSERT INTO domains (hostname, status, cf_status, admin_dashboard, catch_not_found, default_campaign_id, allow_indexing, https_only, index_page, is_primary)
     VALUES ('${hostname}', '${row.status}', '${row.cf_status}', ${Number(row.admin_dashboard)}, ${Number(row.catch_not_found)}, ${
       row.default_campaign_id ? `'${row.default_campaign_id}'` : "NULL"
     }, ${Number(row.allow_indexing)}, ${Number(row.https_only)}, '${row.index_page}', 0)`,
  );
}

describe("resolveHostPolicy（纯判定）", () => {
  it("未命中域 → 全 passthrough（不设 noindex，不放管理/gate/兜底）", () => {
    const p = resolveHostPolicy(null, req("/"));
    expect(p.matched).toBe(false);
    expect(p.noindex).toBe(false);
    expect(p.adminDashboardAllowed).toBe(false);
    expect(p.catchNotFoundCampaignId).toBeNull();
  });

  it("admin_dashboard 默认关（字段 0/缺失 → 不允许暴露管理面板）", () => {
    expect(resolveHostPolicy(base(), req("/")).adminDashboardAllowed).toBe(false);
    expect(resolveHostPolicy(base({ admin_dashboard: 0 }), req("/")).adminDashboardAllowed).toBe(false);
    expect(resolveHostPolicy(base({ admin_dashboard: 1 }), req("/")).adminDashboardAllowed).toBe(true);
  });

  it("allow_indexing!==1 → noindex（隐私默认）；=1 → 允许索引", () => {
    expect(resolveHostPolicy(base({ allow_indexing: 0 }), req("/")).noindex).toBe(true);
    expect(resolveHostPolicy(base(), req("/")).noindex).toBe(true); // 缺省不索引
    expect(resolveHostPolicy(base({ allow_indexing: 1 }), req("/")).noindex).toBe(false);
  });

  it("https_only=1 + http → 301 到 https；https 不重定向", () => {
    expect(resolveHostPolicy(base({ https_only: 1 }), req("/", "http")).redirectToHttps).toBe(true);
    expect(resolveHostPolicy(base({ https_only: 1 }), req("/", "https")).redirectToHttps).toBe(false);
    expect(resolveHostPolicy(base({ https_only: 0 }), req("/", "http")).redirectToHttps).toBe(false);
  });

  it("catch_not_found=1 → 兜底默认 Campaign；缺 id → null；=0 → 不兜底", () => {
    expect(
      resolveHostPolicy(base({ catch_not_found: 1, default_campaign_id: "7" }), req("/junk")).catchNotFoundCampaignId,
    ).toBe("7");
    expect(
      resolveHostPolicy(base({ catch_not_found: 1, default_campaign_id: null }), req("/junk")).catchNotFoundCampaignId,
    ).toBeNull();
    expect(resolveHostPolicy(base({ catch_not_found: 0 }), req("/junk")).catchNotFoundCampaignId).toBeNull();
  });

  it("非服务态（external/paused/归档）→ 不 gate/admin、不兜底、不跳转", () => {
    const p = resolveHostPolicy(base({ cf_status: "external", admin_dashboard: 1 }), req("/"));
    expect(p.served).toBe(false);
    expect(p.adminDashboardAllowed).toBe(false);
    expect(p.redirectToHttps).toBe(false);
    expect(p.catchNotFoundCampaignId).toBeNull();
  });
});

describe("robotsTxtBody / 路径分类", () => {
  it("noindex → Disallow", () => {
    expect(robotsTxtBody(true)).toContain("Disallow: /");
    expect(robotsTxtBody(false)).toContain("Allow: /");
  });
  it("管理入口/服务路径分类", () => {
    expect(isAdminEntryPath("/")).toBe(true);
    expect(isAdminEntryPath("/assets/app.js")).toBe(true);
    expect(isAdminEntryPath("/login")).toBe(true);
    expect(isServicePath("/c/abc")).toBe(true);
    expect(isServicePath("/api/admin/domains")).toBe(true);
    expect(isServicePath("/junk")).toBe(false);
  });
});

describe("Host 策略中间件（真实 Host 入口，集成 app.request）", () => {
  const env = () => ({ DB });

  it("/robots.txt 尊重 allow_indexing：关闭 → Disallow", async () => {
    await seedDomain("track.example.com", { allow_indexing: 0 });
    const res = await app.request("http://track.example.com/robots.txt", {}, env() as never);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Disallow: /");
  });

  it("allow_indexing=1 → Allow", async () => {
    await seedDomain("track.example.com", { allow_indexing: 1 });
    const res = await app.request("http://track.example.com/robots.txt", {}, env() as never);
    expect(await res.text()).toContain("Allow: /");
  });

  it("https_only → http 请求 301 到 https", async () => {
    await seedDomain("track.example.com", { https_only: 1 });
    const res = await app.request("http://track.example.com/somepath", {}, env() as never);
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("https://track.example.com/somepath");
  });

  it("admin_dashboard=0 → 管理入口显式 404（不靠隐藏前端冒充受控）", async () => {
    await seedDomain("track.example.com", { admin_dashboard: 0 });
    const res = await app.request("https://track.example.com/", {}, env() as never);
    expect(res.status).toBe(404);
    const body = (await res.json()) as any;
    expect(body.error).toMatch(/admin panel is not enabled/);
  });

  it("admin_dashboard=1 → 管理入口放行（不再拦截，交给下游/app）", async () => {
    await seedDomain("track.example.com", { admin_dashboard: 1, catch_not_found: 0 });
    // "/" 无路由 → app.notFound 404，但没有 "admin panel is not enabled" 拦截文案。
    const res = await app.request("https://track.example.com/", {}, env() as never);
    expect(res.status).toBe(404);
    const body = (await res.json()) as any;
    // 未被中间件拦截：app.notFound 的 404 不带 "admin panel" 错误文案。
    expect(body.error).toBeUndefined();
  });

  it("catch_not_found=1 → 未知路径 302 到默认 Campaign，并带 X-Robots-Tag: noindex", async () => {
    await seedDomain("track.example.com", { catch_not_found: 1, default_campaign_id: "7", allow_indexing: 0 });
    const res = await app.request("https://track.example.com/junk?src=fb", {}, env() as never);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/c/7?src=fb");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("catch_not_found=1 但缺默认 campaign → 显式 404（不放流量）", async () => {
    await seedDomain("track.example.com", { catch_not_found: 1, default_campaign_id: null });
    const res = await app.request("https://track.example.com/junk", {}, env() as never);
    expect(res.status).toBe(404);
    const body = (await res.json()) as any;
    expect(body.error).toMatch(/no default campaign/);
  });

  it("未开启 catch_not_found → 未知路径保持 404（app.notFound）", async () => {
    await seedDomain("track.example.com", { catch_not_found: 0 });
    const res = await app.request("https://track.example.com/junk", {}, env() as never);
    expect(res.status).toBe(404);
  });

  it("非服务态（external）即使 admin_dashboard=1 也 passthrough（不 gate、不兜底）", async () => {
    await seedDomain("track.example.com", { cf_status: "external", admin_dashboard: 1 });
    // 非服务态域不会路由到本 Worker → 中间件不拦截（交给下游/app.notFound 404，但无 gate 文案）。
    const res = await app.request("https://track.example.com/", {}, env() as never);
    expect(res.status).toBe(404);
    const body = (await res.json()) as any;
    expect(body.error).toBeUndefined();
  });

  it("既有路由不受影响（回归）：/api 服务路径在 served+caught 域上也 passthrough", async () => {
    await seedDomain("track.example.com", { catch_not_found: 1, default_campaign_id: "7" });
    const envFull = { ...env(), ENVIRONMENT: "test" } as never;
    // /api/health 是服务路径 → 不被 catch，交给既有路由（200）。
    const svc = await app.request("https://track.example.com/api/health", {}, envFull);
    expect(svc.status).toBe(200);
    // 对照：非服务路径 /junk 才会被 catch 兜底到 /c/7。
    const caught = await app.request("https://track.example.com/junk", {}, env() as never);
    expect(caught.status).toBe(302);
    expect(caught.headers.get("location")).toBe("/c/7");
  });
});

describe("#147 gate 硬化：扩展名路径不得绕过管理入口 gate（QA Major）", () => {
  const env = () => ({ DB });

  it("isAssetPath 只认 /assets/* 与显式白名单，不再按任意扩展名放行", () => {
    expect(isAssetPath("/assets/index-abc.js")).toBe(true);
    expect(isAssetPath("/favicon.ico")).toBe(true);
    expect(isAssetPath("/anything.html")).toBe(false);
    expect(isAssetPath("/x.js")).toBe(false);
    expect(isAssetPath("/index.html")).toBe(false);
  });

  it("served + admin_dashboard=0：/anything.html 显式 404（不返回 SPA 外壳）", async () => {
    await seedDomain("track.example.com", { admin_dashboard: 0 });
    const res = await app.request("https://track.example.com/anything.html", {}, env() as never);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  it("served + admin_dashboard=0：/assets/* 仍可服务（不属于管理入口）", async () => {
    await seedDomain("track.example.com", { admin_dashboard: 0 });
    const res = await app.request("https://track.example.com/assets/app.js", {}, env() as never);
    // 下游 notFound 在测试环境无 ASSETS 绑定 → JSON 404；关键断言是未被 gate 提前拦截为入口 404。
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBeUndefined();
  });

  it("served + admin_dashboard=1：/anything.html 交给下游（不被 gate 拦截）", async () => {
    await seedDomain("track.example.com", { admin_dashboard: 1 });
    const res = await app.request("https://track.example.com/anything.html", {}, env() as never);
    expect(res.status).toBe(404);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBeUndefined();
  });

  it("catch 域扩展名路径仍走 catch 兜底（不被误判为资产）", async () => {
    await seedDomain("track.example.com", { catch_not_found: 1, default_campaign_id: "9" });
    const res = await app.request("https://track.example.com/page.html", {}, env() as never);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/c/9");
  });

  it("精确服务路径 /api /c /cta /click_api 不再回落 SPA", () => {
    for (const p of ["/api", "/c", "/cta", "/click_api", "/lp-redirect"]) expect(isServicePath(p)).toBe(true);
  });
});

describe("#147 语义：管理面板开启时 catch 不得劫持 SPA 深链", () => {
  it("admin_dashboard=1 + catch_not_found=1：未知深链交给 SPA（不 302 到 Campaign）", async () => {
    await seedDomain("track.example.com", {
      admin_dashboard: 1,
      catch_not_found: 1,
      default_campaign_id: "42",
    });
    const res = await app.request("https://track.example.com/campaigns/42/flows/new", {}, { DB } as never);
    // 管理面板开启 → 深链由 SPA 接管；测试环境无 ASSETS 绑定，下游 JSON 404 且无 catch 重定向。
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(404);
  });

  it("admin_dashboard=0 + catch_not_found=1：仍按策略兜底到 Campaign（对照）", async () => {
    await seedDomain("track.example.com", {
      admin_dashboard: 0,
      catch_not_found: 1,
      default_campaign_id: "42",
    });
    const res = await app.request("https://track.example.com/campaigns/42/flows/new", {}, { DB } as never);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/c/42");
  });
});

describe("loadHostPolicyCached（持久快照 + 负缓存 TTL + isolate 内存缓存）", () => {
  it("命中域写入持久 KV（无短 TTL），重复读走 isolate 内存；失效后重新回源", async () => {
    const store = new Map<string, string>();
    const kv = {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string, opts?: unknown) => {
        store.set(k, v);
        putCalls.push({ k, v, opts });
      },
      delete: async (k: string) => {
        store.delete(k);
      },
    };
    const putCalls: Array<{ k: string; v: string; opts?: unknown }> = [];
    let loads = 0;
    const loader = async () => {
      loads += 1;
      return base({ hostname: "cached.example.com" });
    };
    const env = { DB, DOMAIN_CONFIG_CACHE: kv } as never;
    const first = await loadHostPolicyCached(env, "cached.example.com", loader, kv);
    const second = await loadHostPolicyCached(env, "cached.example.com", loader, kv);
    expect(first?.hostname).toBe("cached.example.com");
    expect(second?.hostname).toBe("cached.example.com");
    expect(loads).toBe(1);
    expect(putCalls).toHaveLength(1);
    expect(putCalls[0]?.opts).toBeUndefined();

    await invalidateHostPolicyCache(env, "cached.example.com");
    await loadHostPolicyCached(env, "cached.example.com", loader, kv);
    expect(loads).toBe(2);
  });

  it("未命中域写入 1h 负缓存 TTL", async () => {
    const putCalls: Array<{ k: string; v: string; opts?: unknown }> = [];
    const kv = {
      get: async () => null,
      put: async (k: string, v: string, opts?: unknown) => {
        putCalls.push({ k, v, opts });
      },
      delete: async () => {},
    };
    const env = { DB, DOMAIN_CONFIG_CACHE: kv } as never;
    const res = await loadHostPolicyCached(env, "unknown.example.com", async () => null, kv);
    expect(res).toBeNull();
    expect(putCalls).toHaveLength(1);
    expect(putCalls[0]?.v).toBe("");
    expect(putCalls[0]?.opts).toEqual({ expirationTtl: 3600 });
  });
});
