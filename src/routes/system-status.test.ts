// system-status.test.ts —— M6.4 Status 弹层数据源：计数、实体、组件与 AE 降级。
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";

import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "test-admin-secret-0123456789abcdef";
let AUTH: { headers: { authorization: string } };
let DB: any;

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH = { headers: { authorization: `Bearer ${token}` } };
});

beforeEach(async () => {
  DB = await createTestD1();
});

function env(aeQuery: () => Promise<unknown> = async () => ({ data: [{ clicks: 7 }] })) {
  return {
    DB,
    ADMIN_JWT_SECRET: SECRET,
    ENVIRONMENT: "test",
    ANALYTICS_SQL: { query: aeQuery },
    DOMAIN_CONFIG_CACHE: { get: async () => null },
  } as any;
}

describe("GET /api/admin/system/status", () => {
  it("聚合 schema、转化、汇总、实体数量与组件状态", async () => {
    await DB.prepare(
      `INSERT INTO conversions (conversion_id, click_id, campaign_id, status, status_raw, revenue, created_at)
       VALUES ('c1', 'click-1', 'camp-1', 'approved', 'sale', 10, '2026-11-04T01:00:00.000Z')`,
    ).run();
    await DB.prepare(
      `INSERT INTO conversions (conversion_id, click_id, campaign_id, status, status_raw, revenue, created_at)
       VALUES ('c2', 'click-2', 'camp-1', 'rejected', 'trash', 0, '2026-11-04T02:00:00.000Z')`,
    ).run();
    await DB.prepare(
      `INSERT INTO click_stats_hourly (hour_utc, campaign_id, updated_at, clicks, uniques)
       VALUES ('2026-11-04T00:00:00.000Z', 'camp-1', '2026-11-04T01:00:00.000Z', 120, 100)`,
    ).run();
    await DB.prepare(
      `INSERT INTO rollup_runs (hour_utc, rows, ok, error, updated_at)
       VALUES ('2026-11-04T00:00:00.000Z', 1, 1, NULL, '2026-11-04T01:00:00.000Z')`,
    ).run();
    // #60：campaigns.id 为 INTEGER 自增，直插绑数字；clicks/conversions 的 campaign_id 引用列保持 TEXT。
    await DB.prepare(`INSERT INTO campaigns (id, name, state) VALUES (1, 'Demo', 'active')`).run();

    const fixtureSchema = "9.8.7";
    await DB.prepare("UPDATE app_meta SET value = ? WHERE key = 'schema_version'").bind(fixtureSchema).run();
    const res = await app.request("/api/admin/system/status", AUTH, env());
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;

    expect(body.ok).toBe(true);
    expect(body.runtime).toMatchObject({ environment: "test", version: "0.1.0", schema: fixtureSchema });
    expect(body.counters).toMatchObject({
      clicksRolled: 120,
      uniquesRolled: 100,
      conversions: 2,
      approved: 1,
      rejected: 1,
      latestConversionAt: "2026-11-04T02:00:00.000Z",
      rollupRuns: 1,
      rollupOkRuns: 1,
      lastRollupHour: "2026-11-04T00:00:00.000Z",
      lastRollupError: null,
      aeClicks24h: 7,
    });
    expect(body.entities).toMatchObject({ campaigns: 1, offers: 0, flows: 0, domains: 0 });

    const components = Object.fromEntries(body.components.map((c: any) => [c.name, c.status]));
    expect(components.D1).toBe("OK");
    expect(components["Worker runtime"]).toBe("OK");
    expect(components["Analytics Engine"]).toContain("7 clicks");
    expect(components.Cron).toBe("OK");
    expect(body.cacheTelemetry).toMatchObject({ targetHitRate: 0.95 });
  });

  it("AE 不可达时只降级该组件，不拖垮 Status", async () => {
    const res = await app.request(
      "/api/admin/system/status",
      AUTH,
      env(async () => {
        throw new Error("AE down");
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.counters.aeClicks24h).toBeNull();
    const ae = body.components.find((c: any) => c.name === "Analytics Engine");
    expect(ae.status).toBe("UNREACHABLE");
  });

  it("无 token → 401", async () => {
    expect((await app.request("/api/admin/system/status", {}, env())).status).toBe(401);
  });

  it("reads deployed version from CF_VERSION_METADATA when bound (#1746 E-8)", async () => {
    const withTag = await app.request("/api/admin/system/status", AUTH, {
      ...env(),
      CF_VERSION_METADATA: { id: "v-uuid-123", tag: "gh-abcdef1234", timestamp: "2026-12-24T00:00:00Z" },
    });
    expect(withTag.status).toBe(200);
    expect(((await withTag.json()) as any).runtime.version).toBe("gh-abcdef1234");

    const withIdOnly = await app.request("/api/admin/system/status", AUTH, {
      ...env(),
      CF_VERSION_METADATA: { id: "v-uuid-456", tag: "", timestamp: "2026-12-24T00:00:00Z" },
    });
    expect(withIdOnly.status).toBe(200);
    expect(((await withIdOnly.json()) as any).runtime.version).toBe("v-uuid-456");
  });

  it("#753-C4 聚合走 Cache API：miss 回填，命中直接返回不再回源（去全表 COUNT/SUM）", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("caches", {
      open: async () => ({
        match: async (req: Request) => (store.has(req.url) ? new Response(store.get(req.url)!) : null),
        put: async (req: Request, resp: Response) => {
          store.set(req.url, await resp.text());
        },
      }),
    });
    try {
      // miss → 回源聚合并回填
      const r1 = await app.request("/api/admin/system/status", AUTH, env());
      const b1 = (await r1.json()) as any;
      expect(b1.counters.conversions).toBe(0);
      expect(store.size).toBeGreaterThan(0);

      // 命中缓存：即使源表新增数据，聚合结果仍来自缓存（不再全表查询）
      await DB.prepare(
        `INSERT INTO conversions (conversion_id, click_id, campaign_id, status, status_raw, revenue, created_at)
         VALUES ('cached-skip', 'click-c', 'camp-1', 'approved', 'sale', 5, '2026-11-05T01:00:00.000Z')`,
      ).run();
      const r2 = await app.request("/api/admin/system/status", AUTH, env());
      const b2 = (await r2.json()) as any;
      expect(b2.ok).toBe(true);
      expect(b2.counters.conversions).toBe(0);
      expect(store.size).toBeGreaterThan(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
