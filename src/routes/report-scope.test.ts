// report-scope.test.ts —— #46 E01：/api/report/over 的 entity_scope 白名单扩展（campaigns/offers/landings）。
// 400 族一律在查询前拦截；合法 scope+dim+metrics 组合通过校验（AE 绑定缺失时走 502/503，不再是旧的 sources-only 400）。
import { beforeEach, describe, expect, it, vi } from "vitest";

import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "test-admin-secret-0123456789abcdef";
let AUTH: { headers: { authorization: string } };
let DB: any;

beforeEach(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH = { headers: { authorization: `Bearer ${token}` } };
  DB = await createTestD1();
});

function env() {
  return { DB, ADMIN_JWT_SECRET: SECRET } as any;
}

function over(query: string) {
  return app.request(`/api/report/over?${query}`, { method: "GET", headers: AUTH.headers }, env());
}

function overWith(query: string, analytics: unknown) {
  return app.request(
    `/api/report/over?${query}`,
    { method: "GET", headers: AUTH.headers },
    { ...env(), ANALYTICS_SQL: analytics },
  );
}

/** #46：20,002 个可分页默认匹配实体 + 少量 AE 分组（独立评审同构复现）。 */
function seedLargeCampaigns(db: any) {
  db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<20002)
    INSERT INTO campaigns(id,name,state,default_source_id) SELECT i, 'Campaign ' || i, 'active', CASE WHEN i <= 10 THEN 's1' ELSE 's2' END FROM n`);
  db.exec("INSERT INTO campaigns(id,name,state,default_source_id) VALUES(20003,'Campaign paused','inactive','s1')");
  db.exec(
    // conversion 置于查询窗口 [since, until) 内（2026-11-02 00:00Z 前），保留真实时间过滤。
    "INSERT INTO conversions(conversion_id,click_id,source_id,offer_id,campaign_id,conversion_type,status,revenue,payout,created_at) VALUES ('conv-only','c1','s1','1','20000','sale','approved',10,2,'2026-11-01T12:00:00Z')",
  );
}

function aeGroups(count: number) {
  return vi.fn(async () => ({
    data: Array.from({ length: count }, (_, index) => ({
      campaignId: String(index + 1),
      clicks: 2,
      uniques: 1,
      cost: 1,
    })),
  }));
}

const SINCE = "since_iso=2026-11-01T00:00:00Z";
const UNTIL = "until_iso=2026-11-02T00:00:00Z";

describe("#46 E01 entity_scope 白名单", () => {
  it("未知 scope 400", async () => {
    const res = await over(`${SINCE}&dim=sourceId&entity_scope=unknown&metrics=1`);
    expect(res.status).toBe(400);
  });

  it("scope 与 dim 不匹配 400（offers 的正确维度是 offerId）", async () => {
    const res = await over(`${SINCE}&dim=sourceId&entity_scope=offers&metrics=1`);
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(String(body.error)).toContain("offerId");
  });

  it("metrics 缺失 400", async () => {
    const res = await over(`${SINCE}&dim=offerId&entity_scope=offers`);
    expect(res.status).toBe(400);
  });

  it("landings 合法组合通过校验（不再因 sources-only 被 400）", async () => {
    const res = await over(`${SINCE}&${UNTIL}&dim=landingId&entity_scope=landings&metrics=1`);
    // 通过校验后进入查询；无 ANALYTICS_SQL 绑定时降级 502/503，均不再是旧的 400 白名单拒绝。
    expect([502, 503, 200]).toContain(res.status);
  });

  it("campaigns 合法组合通过校验", async () => {
    const res = await over(`${SINCE}&${UNTIL}&dim=campaignId&entity_scope=campaigns&metrics=1`);
    expect([502, 503, 200]).toContain(res.status);
  });

  it("sources 既有组合保持通过", async () => {
    const res = await over(`${SINCE}&${UNTIL}&dim=sourceId&entity_scope=sources&metrics=1`);
    expect([502, 503, 200]).toContain(res.status);
  });
});

describe("#46 大列表默认 scope（>20k 可分页实体）", () => {
  const base = `${SINCE}&${UNTIL}&dim=campaignId&metrics=1&entity_scope=campaigns`;

  it("20,002 匹配 + 少量 AE 分组：200，跨页总量不变，转化独有行保留，不再 502", async () => {
    seedLargeCampaigns(DB);
    const query = aeGroups(33);
    const res = await overWith(base, { query });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    const body = (await res.json()) as any;
    const ids = (body.rows as any[]).map((row) => String(row.campaignId)).sort((a, b) => Number(a) - Number(b));
    expect(ids).toHaveLength(34); // 33 个 AE 分组 + 1 个仅转化对象
    expect(ids.filter((id) => id === "20000")).toHaveLength(1);
    const converted = (body.rows as any[]).find((row) => row.campaignId === "20000");
    expect(converted).toMatchObject({ clicks: 0, sales: 1, revenue: 10 });
    expect(query).toHaveBeenCalledTimes(1);

    // 活动对象列表仍可分页，两页的 total 都是 20,002。
    const page = (query: string) =>
      app.request(`/api/admin/campaigns?limit=25&${query}`, { method: "GET", headers: AUTH.headers }, env());
    const [first, second, unfiltered] = await Promise.all([
      page("state=active&offset=0"),
      page("state=active&offset=25"),
      page("offset=0"),
    ]);
    expect([first.status, second.status, unfiltered.status]).toEqual([200, 200, 200]);
    const [firstPage, secondPage, unfilteredPage] = (await Promise.all([
      first.json(),
      second.json(),
      unfiltered.json(),
    ])) as any[];
    expect(firstPage.total).toBe(20002);
    expect(secondPage.total).toBe(20002);
    expect(firstPage.rows).toHaveLength(25);
    expect(secondPage.rows).toHaveLength(25);
    // 无 state 筛选的列表还包含未归档的 paused 对象。
    expect(unfilteredPage.total).toBe(20003);
  });

  it("组合过滤（source+state）只保留匹配成员；名单与报表共享谓词", async () => {
    seedLargeCampaigns(DB);
    const res = await overWith(`${base}&source=s1&state=active`, { query: aeGroups(33) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    const ids = (body.rows as any[]).map((row) => String(row.campaignId)).sort((a, b) => Number(a) - Number(b));
    expect(ids).toEqual(Array.from({ length: 10 }, (_, index) => String(index + 1)));
  });

  it("零匹配：存在性预判先短路 → 200 空行，AE 调用 0", async () => {
    seedLargeCampaigns(DB);
    const query = aeGroups(33);
    const res = await overWith(`${base}&q=__no_match__`, { query });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.rows).toEqual([]);
    expect(query).toHaveBeenCalledTimes(0);
  });

  it("零 AE 分组：200 空行（零匹配先判空，转化聚合也不触发）", async () => {
    seedLargeCampaigns(DB);
    const query = aeGroups(0);
    const res = await overWith(`${base}&q=__no_match__`, { query });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).rows).toEqual([]);
    expect(query).toHaveBeenCalledTimes(0);
  });

  it("D1 读取边界：成员按 json_each 批投影，不做全量匹配 ID 枚举", async () => {
    seedLargeCampaigns(DB);
    const prepareSpy = vi.spyOn(DB, "prepare");
    const res = await overWith(base, { query: aeGroups(33) });
    expect(res.status).toBe(200);
    const sqls = prepareSpy.mock.calls.map((call) => String(call[0]));
    expect(sqls.some((sql) => sql.includes("json_each"))).toBe(true); // 成员批核实
    expect(
      sqls.some((sql) => sql.includes("CAST(id AS TEXT) AS id FROM campaigns") && !sql.includes("json_each")),
    ).toBe(false); // 未走全量 20,001 ID 扫描
    expect(prepareSpy.mock.calls.length).toBeLessThanOrEqual(30);
    prepareSpy.mockRestore();
  });

  it("路由级 >5000 点击候选 + 仅转化：同一 session 对象、batch 预算与全匹配 Σ", async () => {
    seedLargeCampaigns(DB);
    const candidateCounts: number[] = [];
    const session = {
      prepare(sql: string) {
        const statement = DB.prepare(sql);
        if (!sql.includes("json_each")) return statement;
        return {
          bind(...params: unknown[]) {
            const candidateIds = String(params.at(-1));
            candidateCounts.push((JSON.parse(candidateIds) as string[]).length);
            return statement.bind(...params);
          },
        };
      },
      batch: vi.fn((statements: unknown[]) => DB.batch(statements)),
    };
    const withSession = vi.fn(() => session);
    const clickRows = Array.from({ length: 5001 }, (_, index) => ({
      campaignId: String(index + 1),
      clicks: 2,
      uniques: 1,
      cost: 1,
    }));
    const pages: number[][] = [];
    const query = vi.fn(async ({ query: sql }: { query: string }) => {
      const limit = Number(sql.match(/\bLIMIT (\d+)/i)?.[1]);
      const offset = Number(sql.match(/\bOFFSET (\d+)/i)?.[1] ?? 0);
      const data = clickRows.slice(offset, offset + limit);
      pages.push([offset, limit, data.length]);
      return { data };
    });
    const res = await app.request(
      `/api/report/over?${base}`,
      { method: "GET", headers: AUTH.headers },
      { ...env(), DB: { withSession }, ANALYTICS_SQL: { query } },
    );
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    const body = (await res.json()) as any;
    expect(body.rows).toHaveLength(5002); // 5001 点击候选 + 1 仅转化成员合并
    const clicks = (body.rows as any[]).reduce((sum: number, row: any) => sum + (Number(row.clicks) || 0), 0);
    expect(clicks).toBe(10002); // 全匹配 Σ 准确
    expect(body.rows.find((row: any) => row.campaignId === "20000")).toMatchObject({
      clicks: 0,
      sales: 1,
      revenue: 10,
    });
    expect(query).toHaveBeenCalledTimes(3);
    expect(pages).toEqual([
      [0, 2001, 2001],
      [2000, 2001, 2001],
      [4000, 2001, 1001],
    ]);
    // 成员核实：ceil(5002/99)=51 条语句 → 20/20/11 共 3 次 batch RPC（预算远小于串行 51）
    expect(withSession).toHaveBeenCalledExactlyOnceWith("first-unconstrained");
    expect(session.batch.mock.calls.map(([statements]) => statements.length)).toEqual([20, 20, 11]);
    expect(candidateCounts).toHaveLength(51);
    expect(Math.max(...candidateCounts)).toBe(99);
    expect(candidateCounts.reduce((sum, count) => sum + count, 0)).toBe(5002);
  });
});

describe.each([
  ["campaigns", "campaignId"],
  ["offers", "offerId"],
  ["landings", "landingId"],
] as const)("#46 零匹配不依赖 AE（%s）", (scope, dim) => {
  const base = `${SINCE}&${UNTIL}&dim=${dim}&metrics=1&entity_scope=${scope}&q=__no_match__`;

  it("AE 健康：200 空行且 AE 调用 0", async () => {
    const query = aeGroups(3);
    const res = await overWith(base, { query });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).rows).toEqual([]);
    expect(query).toHaveBeenCalledTimes(0);
  });

  it("AE 故障：200 空行且 AE 调用 0（不再 502）", async () => {
    const query = vi.fn().mockRejectedValue(new Error("ae down"));
    const res = await overWith(base, { query });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).rows).toEqual([]);
    expect(query).toHaveBeenCalledTimes(0);
  });
});

describe("#46-C20 未知 workbench 异常→safeQueryError", () => {
  const seedOne = (scope: string) => {
    if (scope === "campaigns") DB.exec("INSERT INTO campaigns(id,name,state) VALUES(1,'C1','active')");
    if (scope === "offers") {
      DB.exec("INSERT INTO networks(id,name) VALUES(1,'N1')");
      DB.exec("INSERT INTO offers(id,name,url,network_id) VALUES(1,'O1','https://o.test','1')");
    }
    if (scope === "landings") DB.exec("INSERT INTO landings(id,name,html) VALUES(1,'L1','<p>L1</p>')");
    if (scope === "sources")
      DB.exec("INSERT INTO sources(id,name,status,group_name,archived_at) VALUES(1,'S1','active','Paid',NULL)");
  };
  describe.each([
    ["campaigns", "campaignId"],
    ["offers", "offerId"],
    ["landings", "landingId"],
  ] as const)("%s（dense scope）", (scope, dim) => {
    it("AE 未知故障：502 + code=query_failed + request_id，不回显原始错误", async () => {
      seedOne(scope);
      const query = vi.fn().mockRejectedValue(new Error("ae boom secret"));
      const res = await overWith(`${SINCE}&${UNTIL}&dim=${dim}&metrics=1&entity_scope=${scope}`, { query });
      expect(res.status).toBe(502);
      const body = (await res.json()) as any;
      expect(body.code).toBe("query_failed");
      expect(body.error).toBe("query failed");
      expect(typeof body.request_id).toBe("string");
      expect(body.request_id.length).toBeGreaterThan(0);
      expect(JSON.stringify(body)).not.toContain("ae boom secret");
    });
  });
  it("sources（旧 scope）AE 未知故障同样走安全映射", async () => {
    seedOne("sources");
    const res = await overWith(`${SINCE}&${UNTIL}&dim=sourceId&metrics=1&entity_scope=sources`, {
      query: vi.fn().mockRejectedValue(new Error("boom secret")),
    });
    expect(res.status).toBe(502);
    const body = (await res.json()) as any;
    expect(body.code).toBe("query_failed");
    expect(body.error).toBe("workbench metrics unavailable; retry");
    expect(typeof body.request_id).toBe("string");
    expect(JSON.stringify(body)).not.toContain("boom secret");
  });
});

it("#46 keeps late postbacks with a legacy UUID, including conversion-only objects", async () => {
  const currentAlias = "45f879ac-f23e-4314-8ebe-5f99b1368041";
  const conversionOnlyAlias = "45f879ac-f23e-4314-8ebe-5f99b1368042";
  DB.exec(`INSERT INTO campaigns(id,legacy_id,name) VALUES
    (7,'${currentAlias}','Migrated Campaign 7'), (8,'${conversionOnlyAlias}','Migrated Campaign 8')`);
  DB.exec(`INSERT INTO conversions(conversion_id,click_id,source_id,offer_id,campaign_id,conversion_type,status,revenue,payout,created_at)
    VALUES
    ('current-sale','c1','s1','1','7','sale','approved',10,2,'2026-11-01T12:00:00Z'),
    ('legacy-sale','c2','s1','1','${currentAlias}','sale','approved',20,4,'2026-11-01T13:00:00Z'),
    ('legacy-only-sale','c3','s1','1','${conversionOnlyAlias}','sale','approved',40,8,'2026-11-01T14:00:00Z')`);
  const query = vi.fn().mockResolvedValue({ data: [{ campaignId: "7", clicks: 15, uniques: 5, cost: 3 }] });
  const res = await overWith(`${SINCE}&${UNTIL}&dim=campaignId&metrics=1&entity_scope=campaigns`, { query });
  expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
  const body = (await res.json()) as { rows: Array<{ campaignId: string }> };
  expect(body.rows).toHaveLength(2);
  expect(body.rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ campaignId: "7", clicks: 15, sales: 2, conversions: 2, revenue: 30, payout: 6 }),
      expect.objectContaining({ campaignId: "8", clicks: 0, sales: 1, conversions: 1, revenue: 40, payout: 8 }),
    ]),
  );
});

it.each([
  ["campaigns", "campaignId", undefined, 24, 24],
  ["offers", "offerId", 24, 24, 24],
  ["landings", "landingId", 36, 24, undefined],
  ["campaigns", "campaignId", undefined, undefined, undefined],
  ["campaigns", "campaignId", 0, undefined, 0],
] as const)(
  "#46 %s：旧 UUID 与当前 ID 合并（%s TTB %s / %s）",
  async (scope, dim, legacyTtb, currentTtb, combinedTtb) => {
    const legacyId = "45f879ac-f23e-4314-8ebe-5f99b1368031";
    const archivedId = "45f879ac-f23e-4314-8ebe-5f99b1368032";
    const filteredId = "45f879ac-f23e-4314-8ebe-5f99b1368033";
    DB.exec("INSERT INTO networks(id,name) VALUES(1,'N1')");
    for (const [table, extraColumns, extraValues] of [
      ["campaigns", "", ""],
      ["offers", ",url,network_id", ",'https://o.test','1'"],
      ["landings", ",html", ",'<p>Landing</p>'"],
    ]) {
      DB.exec(`INSERT INTO ${table}(id,legacy_id,name,archived_at${extraColumns}) VALUES
      (7,'${legacyId}','Included active',NULL${extraValues}),
      (8,'${archivedId}','Included archived','2026-11-01T08:00:00Z'${extraValues}),
      (9,'${filteredId}','Filtered',NULL${extraValues})`);
    }
    DB.exec(`INSERT INTO conversions(conversion_id,click_id,source_id,offer_id,campaign_id,landing_id,conversion_type,status,revenue,payout,created_at)
    VALUES ('current-sale','c1','s1','7','7','7','sale','approved',10,2,'2026-11-01T12:00:00Z')`);
    const query = vi.fn().mockResolvedValue({
      data: [
        { [dim]: legacyId, clicks: 12, uniques: 5, cost: 2, ttbAvg: legacyTtb },
        { [dim]: "7", clicks: 3, uniques: 1, cost: 1, ttbAvg: currentTtb },
        { [dim]: archivedId, clicks: 600, uniques: 80, cost: 50 },
        { [dim]: filteredId, clicks: 700, uniques: 90, cost: 60 },
      ],
    });
    const res = await overWith(`${SINCE}&${UNTIL}&dim=${dim}&metrics=1&entity_scope=${scope}&q=Included`, { query });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    const body = (await res.json()) as { rows: Array<{ cr: number; ttbAvg?: number }> };
    expect(body.rows).toHaveLength(1);
    expect(body.rows[0]).toMatchObject({
      [dim]: "7",
      clicks: 15,
      uniques: 6,
      cost: 3,
      sales: 1,
      conversions: 1,
      revenue: 10,
    });
    expect(body.rows[0].cr).toBeCloseTo(1 / 15);
    expect(body.rows[0].ttbAvg).toBe(combinedTtb);
    expect(Object.hasOwn(body.rows[0], "ttbAvg")).toBe(combinedTtb !== undefined);
  },
);

it.each([
  ["campaigns", "campaignId"],
  ["offers", "offerId"],
  ["landings", "landingId"],
  ["sources", "sourceId"],
] as const)("#46 %s：D1 withSession 同步失败返回安全错误，不查询 AE", async (scope, dim) => {
  const detail = "synthetic private D1 initialization detail";
  const withSession = vi.fn(() => {
    throw new Error(detail);
  });
  const query = vi.fn();
  const res = await app.request(
    `/api/report/over?${SINCE}&${UNTIL}&dim=${dim}&metrics=1&entity_scope=${scope}`,
    { method: "GET", headers: AUTH.headers },
    { ...env(), DB: { withSession }, ANALYTICS_SQL: { query } },
  );
  expect(res.status).toBe(502);
  const body = await res.json();
  expect(body).toMatchObject({
    ok: false,
    code: "query_failed",
    error: scope === "sources" ? "workbench metrics unavailable; retry" : "query failed",
    request_id: expect.stringMatching(/.+/),
  });
  expect(JSON.stringify(body)).not.toContain(detail);
  expect(withSession).toHaveBeenCalledExactlyOnceWith("first-unconstrained");
  expect(query).not.toHaveBeenCalled();
});
