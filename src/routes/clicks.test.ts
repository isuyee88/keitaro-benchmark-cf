// clicks.test.ts —— G6 点击明细：SQL 白名单/游标分页 + 路由契约。
import { describe, it, expect, vi, beforeAll } from "vitest";

import { app } from "../app";
import { clickDetailQuery, mapClickRows } from "../lib/clicks";
import { signJwt } from "../lib/jwt";

const SECRET = "test-admin-secret-0123456789abcdef";
let AUTH: { headers: { authorization: string } };

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH = { headers: { authorization: `Bearer ${token}` } };
});

function env(over: Record<string, unknown>) {
  return { ADMIN_JWT_SECRET: SECRET, ...over } as any;
}

describe("clickDetailQuery", () => {
  it("默认只带时间下界，white-list 列 + DESC + limit+1", () => {
    const { sql, params } = clickDetailQuery({ sinceISO: "2026-11-01T00:00:00Z", limit: 50 });
    expect(params).toEqual({ since: "2026-11-01T00:00:00Z" });
    expect(sql).toContain("blob1      AS clickId");
    expect(sql).toContain("index1     AS campaignId");
    expect(sql).toContain("blob6      AS country");
    expect(sql).toContain("ORDER BY timestamp DESC, blob1 DESC");
    expect(sql).toContain("LIMIT 51"); // 多取 1 行判断 hasMore
    expect(sql).not.toContain("$campaign");
    expect(sql).not.toContain("accountTag"); // binding 自带 scope
  });

  it("游标 + 过滤条件走命名参数（不拼接用户输入）", () => {
    const { sql, params } = clickDetailQuery({
      sinceISO: "2026-11-01T00:00:00Z",
      beforeISO: "2026-11-02T00:00:00Z",
      beforeId: "click-9",
      campaignId: "camp-1",
      offerId: "offer-1",
      country: "US",
      limit: 10,
    });
    expect(params).toEqual({
      since: "2026-11-01T00:00:00Z",
      before: "2026-11-02T00:00:00Z",
      beforeId: "click-9",
      campaign: "camp-1",
      offer: "offer-1",
      country: "US",
    });
    expect(sql).toContain("timestamp < $before OR (timestamp = $before AND blob1 < $beforeId)");
    expect(sql).toContain("index1 = $campaign");
    expect(sql).toContain("blob2 = $offer");
    expect(sql).toContain("blob6 = $country");
    expect(sql).toContain("LIMIT 11");
  });

  it("同秒并列：只给 before 时退化为 timestamp < before（旧游标兼容）", () => {
    const { sql, params } = clickDetailQuery({
      sinceISO: "2026-11-01T00:00:00Z",
      beforeISO: "2026-11-02T00:00:00Z",
      limit: 5,
    });
    expect(params.beforeId).toBeUndefined();
    expect(sql).toContain("timestamp < $before");
    expect(sql).not.toContain("$beforeId");
  });

  it("#35 排序模式：白名单列 + 同方向 (timestamp, blob1) 兜底 + OFFSET 分页", () => {
    const { sql, params } = clickDetailQuery({
      sinceISO: "2026-11-01T00:00:00Z",
      sortCol: "country",
      sortDir: "desc",
      offset: 50,
      limit: 25,
    });
    expect(sql).toContain("ORDER BY blob6 DESC, timestamp DESC, blob1 DESC");
    expect(sql).toContain("LIMIT 26");
    expect(sql).toContain("OFFSET 50");
    expect(sql).not.toContain("$before"); // 排序模式走 OFFSET，不拼游标谓词
    expect(params.before).toBeUndefined();
  });

  it("#35 排序 + until 上界（#118 改左闭右开）：timestamp < $until 冻结窗口", () => {
    const { sql, params } = clickDetailQuery({
      sinceISO: "2026-11-01T00:00:00Z",
      untilISO: "2026-11-02T00:00:00Z",
      sortCol: "isUnique",
      sortDir: "asc",
      offset: 0,
      limit: 10,
    });
    expect(params.until).toBe("2026-11-02T00:00:00Z");
    expect(sql).toContain("timestamp < $until");
    expect(sql).toContain("ORDER BY double1 ASC, timestamp ASC, blob1 ASC");
    expect(sql).not.toContain("OFFSET"); // offset 0 不拼 OFFSET 子句
  });

  it("#118 恰落日界整点：until 左闭右开——timestamp == until 的行被排除（与 D1 created_at < until 同口径）", () => {
    const { sql } = clickDetailQuery({
      sinceISO: "2026-11-01T00:00:00Z",
      untilISO: "2026-11-02T00:00:00Z",
      sortCol: "isUnique",
      sortDir: "asc",
      limit: 10,
    });
    // 严格小于：昨天 23:59:59.999 计入 Yesterday，今天 00:00:00 整点排除。
    expect(sql).toContain("timestamp < $until");
    expect(sql).not.toContain("timestamp <= $until");
  });

  it("mapClickRows 归一布尔/空值", () => {
    const [row] = mapClickRows([
      { ts: "t", clickId: "c", campaignId: "camp", offerId: "o", isBot: "1", isUnique: "1", country: null },
    ]);
    expect(row.isBot).toBe(true);
    expect(row.isUnique).toBe(true);
    expect(row.country).toBeNull();
  });

  it("maps the request context blob, preserving the complete IPv6 address", () => {
    const [row] = mapClickRows([
      {
        requestContext: JSON.stringify({ ip: "2001:db8:0:1::1234", asn: "64512", colo: "HKG", region: "Hong Kong" }),
      },
    ]);
    expect(row.requestContext).toMatchObject({
      ip: "2001:db8:0:1::1234",
      asn: "64512",
      colo: "HKG",
      region: "Hong Kong",
    });
  });
});

describe("GET /api/admin/clicks", () => {
  it("returns request metadata with distinct entity IDs and labels", async () => {
    const query = vi.fn().mockResolvedValue({
      data: [
        {
          ts: "2026-11-03T10:00:00Z",
          clickId: "c-fetch",
          campaignId: "camp-id",
          requestContext: JSON.stringify({
            secFetchMode: "navigate",
            secFetchDest: "document",
            secFetchSite: "same-origin",
          }),
        },
      ],
    });
    const response = await app.request("/api/admin/clicks", AUTH, env({ ANALYTICS_SQL: { query } }));
    expect(response.status).toBe(200);
    const body: any = await response.json();
    expect(body.rows[0]).toMatchObject({
      campaignId: "camp-id",
      requestContext: {
        secFetchMode: "navigate",
        secFetchDest: "document",
        secFetchSite: "same-origin",
      },
    });
    expect(query.mock.calls[0][0].query).toMatch(/blob19\s+AS requestContext/);
  });
  it.each([
    ["referrer", "blob11"],
    ["cost", "double2"],
  ])("exposes captured click fields and supports sorting by %s", async (key, slot) => {
    const query = vi.fn().mockResolvedValue({
      data: [
        {
          ts: "2026-11-03T10:00:00Z",
          clickId: "c1",
          campaignId: "camp",
          referrer: "https://publisher.example/article",
          cost: "0.75",
        },
      ],
    });
    const response = await app.request(
      `/api/admin/clicks?sort=${key}&order=desc`,
      AUTH,
      env({ ANALYTICS_SQL: { query } }),
    );
    expect(response.status).toBe(200);
    const body: any = await response.json();
    expect(body.rows[0]).toMatchObject({
      referrer: "https://publisher.example/article",
      cost: 0.75,
    });
    const sql = query.mock.calls[0][0].query as string;
    expect(sql).toMatch(/blob11\s+AS referrer/);
    expect(sql).toMatch(/double2\s+AS cost/);
    expect(sql).toContain(`ORDER BY ${slot} DESC, timestamp DESC, blob1 DESC`);
  });

  it("attaches current entity names to click rows", async () => {
    const labels: Record<string, string> = {
      campaigns: "Camp One",
      offers: "Offer One",
      flows: "Flow One",
      landings: "Landing One",
      sources: "Source One",
    };
    const db = {
      prepare: (sql: string) => ({
        bind: () => ({
          all: async () => {
            const table = Object.keys(labels).find((name) => sql.includes(`FROM ${name}`));
            return { results: table ? [{ id: "1", name: labels[table] }] : [] };
          },
        }),
      }),
    };
    const query = vi.fn().mockResolvedValue({
      data: [
        {
          ts: "2026-11-03T10:00:00Z",
          clickId: "c1",
          campaignId: "1",
          offerId: "1",
          flowId: "1",
          landingId: "1",
          sourceId: "1",
        },
      ],
    });
    const response = await app.request("/api/admin/clicks", AUTH, env({ ANALYTICS_SQL: { query }, DB: db }));
    expect(response.status).toBe(200);
    const body: any = await response.json();
    expect(body.rows[0].labels).toEqual({
      campaign: "Camp One",
      offer: "Offer One",
      flow: "Flow One",
      landing: "Landing One",
      source: "Source One",
    });
  });

  it("normalizes absent referrer and zero cost without inventing a referrer", () => {
    expect(mapClickRows([{ cost: 0, referrer: null }])[0]).toMatchObject({
      cost: 0,
      referrer: null,
    });
  });

  it("limit=2 且 AE 返回 3 行 → 只回 2 行并给 next_before", async () => {
    const query = vi.fn().mockResolvedValue({
      data: [
        { ts: "2026-11-03T10:00:00Z", clickId: "c3", campaignId: "camp", offerId: "o", isBot: "1", isUnique: "1" },
        { ts: "2026-11-03T09:00:00Z", clickId: "c2", campaignId: "camp", offerId: "o", isBot: "0", isUnique: "0" },
        { ts: "2026-11-03T08:00:00Z", clickId: "c1", campaignId: "camp", offerId: "o", isBot: "0", isUnique: "1" },
      ],
    });
    const r = await app.request("/api/admin/clicks?limit=2", AUTH, env({ ANALYTICS_SQL: { query } }));
    expect(r.status).toBe(200);
    const body: any = await r.json();
    expect(body.rows).toHaveLength(2);
    expect(body.rows[0].clickId).toBe("c3");
    expect(body.rows[0].isBot).toBe(true);
    expect(body.next_before).toBe("2026-11-03T09:00:00Z");
    expect(body.next_before_id).toBe("c2");
    expect(body.has_more).toBe(true);
    expect(query.mock.calls[0][0].query).toContain("LIMIT 3");
  });

  it("恰好不足一页 → next_before=null", async () => {
    const query = vi.fn().mockResolvedValue({
      data: [
        { ts: "2026-11-03T10:00:00Z", clickId: "c1", campaignId: "camp", offerId: "o", isBot: "0", isUnique: "1" },
      ],
    });
    const r = await app.request("/api/admin/clicks?limit=50", AUTH, env({ ANALYTICS_SQL: { query } }));
    const body: any = await r.json();
    expect(body.next_before).toBeNull();
  });

  it("before_id 透传到 SQL 命名参数", async () => {
    const query = vi.fn().mockResolvedValue({ data: [] });
    const r = await app.request(
      "/api/admin/clicks?before=2026-11-03T09:00:00Z&before_id=c2",
      AUTH,
      env({ ANALYTICS_SQL: { query } }),
    );
    expect(r.status).toBe(200);
    expect(query.mock.calls[0][0].params).toEqual({
      since: expect.any(String),
      before: "2026-11-03T09:00:00Z",
      beforeId: "c2",
    });
  });

  it.each([false, true])("cursor mode preserves the exclusive date bound (with cursor: %s)", async (withCursor) => {
    const query = vi.fn().mockResolvedValue({ data: [] });
    const qs = new URLSearchParams({
      since_iso: "2026-11-01T00:00:00Z",
      until_iso: "2026-11-03T00:00:00Z",
    });
    if (withCursor) {
      qs.set("before", "2026-11-02T09:00:00Z");
      qs.set("before_id", "c2");
    }
    const response = await app.request(`/api/admin/clicks?${qs}`, AUTH, env({ ANALYTICS_SQL: { query } }));
    expect(response.status).toBe(200);
    const sent = query.mock.calls[0][0];
    expect(sent.params).toMatchObject({ since: "2026-11-01T00:00:00Z", until: "2026-11-03T00:00:00Z" });
    expect(sent.query).toContain("timestamp < $until");
    expect(sent.query).not.toContain("timestamp <= $until");
    expect(sent.query).toContain("ORDER BY timestamp DESC, blob1 DESC");
    expect(sent.query).not.toContain("OFFSET");
    if (withCursor) {
      expect(sent.params).toMatchObject({ before: "2026-11-02T09:00:00Z", beforeId: "c2" });
      expect(sent.query).toContain("timestamp < $before OR (timestamp = $before AND blob1 < $beforeId)");
    } else {
      expect(sent.params.before).toBeUndefined();
    }
  });

  it("非法 limit / before → 400", async () => {
    const e = env({ ANALYTICS_SQL: { query: vi.fn() } });
    expect((await app.request("/api/admin/clicks?limit=0", AUTH, e)).status).toBe(400);
    expect((await app.request("/api/admin/clicks?limit=999", AUTH, e)).status).toBe(400);
    expect((await app.request("/api/admin/clicks?before=nope", AUTH, e)).status).toBe(400);
  });

  it("#35 排序参数校验：非白名单 sort / 非法 order / 非法 offset / 非法 until_iso → 400", async () => {
    const e = env({ ANALYTICS_SQL: { query: vi.fn() } });
    expect((await app.request("/api/admin/clicks?sort=blob7", AUTH, e)).status).toBe(400); // 原始 AE 列名不是 API 键
    expect((await app.request("/api/admin/clicks?sort=ip", AUTH, e)).status).toBe(400); // 未采集列不在白名单
    expect((await app.request("/api/admin/clicks?sort=country&order=down", AUTH, e)).status).toBe(400);
    expect((await app.request("/api/admin/clicks?sort=country&offset=-1", AUTH, e)).status).toBe(400);
    expect((await app.request("/api/admin/clicks?sort=country&offset=abc", AUTH, e)).status).toBe(400);
    expect((await app.request("/api/admin/clicks?sort=country&until_iso=nope", AUTH, e)).status).toBe(400);
  });

  it("#35 排序模式：ORDER BY 白名单列 + OFFSET 进 SQL，响应 has_more/next_before=null", async () => {
    const query = vi.fn().mockResolvedValue({
      data: [
        { ts: "2026-11-03T10:00:00Z", clickId: "c1", campaignId: "camp", offerId: "o", isBot: "0", isUnique: "1" },
        { ts: "2026-11-03T09:00:00Z", clickId: "c2", campaignId: "camp", offerId: "o", isBot: "0", isUnique: "1" },
        { ts: "2026-11-03T08:00:00Z", clickId: "c3", campaignId: "camp", offerId: "o", isBot: "0", isUnique: "0" },
      ],
    });
    const r = await app.request(
      "/api/admin/clicks?sort=country&order=desc&offset=50&since_iso=2026-11-01T00:00:00Z&until_iso=2026-11-03T12:00:00Z&limit=2",
      AUTH,
      env({ ANALYTICS_SQL: { query } }),
    );
    expect(r.status).toBe(200);
    const body: any = await r.json();
    const sent = query.mock.calls[0][0].query as string;
    expect(sent).toContain("ORDER BY blob6 DESC, timestamp DESC, blob1 DESC");
    expect(sent).toContain("OFFSET 50");
    expect(sent).toContain("LIMIT 3"); // limit+1 探测下一页
    expect(sent).toContain("timestamp < $until");
    expect(query.mock.calls[0][0].params).toMatchObject({ until: "2026-11-03T12:00:00Z" });
    expect(body.has_more).toBe(true);
    expect(body.rows).toHaveLength(2);
    expect(body.next_before).toBeNull();
    expect(body.next_before_id).toBeNull();
  });

  it("AE 查询失败 → 502", async () => {
    const query = vi.fn().mockRejectedValue(new Error("ae down"));
    const r = await app.request("/api/admin/clicks", AUTH, env({ ANALYTICS_SQL: { query } }));
    expect(r.status).toBe(502);
  });

  it("E03 #618：未知查询失败 → 502 安全信封 + cf-ray 关联（catch 129）", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const query = vi.fn().mockRejectedValue(new Error("MARKER_E03_CLICKS"));
      const db = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) };
      const r = await app.request(
        "/api/admin/clicks?since_iso=2026-11-01T00:00:00Z",
        { headers: { ...AUTH.headers, "cf-ray": "9c0d1e2f30415263-GRU" } },
        env({ ANALYTICS_SQL: { query }, DB: db }),
      );
      expect(r.status).toBe(502);
      const text = await r.text();
      expect(text).not.toContain("MARKER_E03_CLICKS");
      const body = JSON.parse(text) as Record<string, unknown>;
      expect(body).toMatchObject({
        ok: false,
        code: "query_failed",
        error: "query failed",
        request_id: "9c0d1e2f30415263-GRU",
      });
      const record = warn.mock.calls
        .map((call) => call[0] as Record<string, unknown>)
        .find((entry) => entry.event === "query_error");
      expect(record).toBeDefined();
      expect(record).toMatchObject({
        event: "query_error",
        code: "query_failed",
        requestId: "9c0d1e2f30415263-GRU",
        method: "GET",
        route: "/api/admin/clicks",
      });
      expect(JSON.stringify(warn.mock.calls)).not.toContain("MARKER_E03_CLICKS");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("GET /api/admin/clicks/export (#494 / #537 S2 服务端流式导出)", () => {
  it("按游标分页流式导出 CSV，支持公式注入转义与 BOM", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({
        data: [
          {
            clickId: "c1",
            ts: "2026-11-01T10:00:00Z",
            campaignId: "1",
            offerId: "2",
            flowId: "3",
            landingId: "",
            sourceId: "4",
            subId: "=CMD|calc",
            country: "US",
            device: "mobile",
            os: "iOS",
            browser: "Safari",
            isBot: "0",
            isUnique: 1,
            cost: 0.5,
            revenue: 2,
          },
        ],
      })
      .mockResolvedValueOnce({ data: [] });
    const db = {
      prepare: () => ({
        bind: () => ({
          all: async () => ({ results: [] }),
        }),
      }),
    };
    const r = await app.request(
      "/api/admin/clicks/export?since_iso=2026-11-01T00:00:00Z&format=csv&max_rows=5000",
      { headers: AUTH.headers },
      env({ ANALYTICS_SQL: { query }, DB: db }),
    );
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("content-disposition")).toMatch(/^attachment; filename="clicks-.*\.csv"$/);
    const bytes = new Uint8Array(await r.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const body = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(bytes);
    expect(body.startsWith("\uFEFFclickId,ts,")).toBe(true);
    expect(body).toContain("'=CMD|calc");
  });

  it("支持 HTML 转义导出与非法参数 400 校验", async () => {
    const query = vi.fn().mockResolvedValueOnce({
      data: [
        {
          clickId: "c2",
          ts: "2026-11-01T11:00:00Z",
          campaignId: "1",
          offerId: "2",
          subId: "<script>alert(1)</script>",
          country: "DE",
          device: "desktop",
          os: "Linux",
          browser: "Chrome",
          isBot: "0",
          isUnique: 1,
          cost: 0,
          revenue: 0,
        },
      ],
    });
    const db = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) };
    const r = await app.request(
      "/api/admin/clicks/export?since_iso=2026-11-01T00:00:00Z&format=html",
      { headers: AUTH.headers },
      env({ ANALYTICS_SQL: { query }, DB: db }),
    );
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const html = await r.text();
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>");

    const badFormat = await app.request(
      "/api/admin/clicks/export?since_iso=2026-11-01T00:00:00Z&format=xlsx",
      { headers: AUTH.headers },
      env({ ANALYTICS_SQL: { query }, DB: db }),
    );
    expect(badFormat.status).toBe(400);
  });
});

describe("mapClickRows workerMs (#1091 缓解)", () => {
  it("keeps an explicit 0 (sub-ms fast path) and blanks only absent values", () => {
    const [withNull] = mapClickRows([{ workerMs: null }]);
    expect(withNull.workerMs).toBeUndefined();
    const [withUndefined] = mapClickRows([{}]);
    expect(withUndefined.workerMs).toBeUndefined();
    const [withZero] = mapClickRows([{ workerMs: 0 }]);
    expect(withZero.workerMs).toBe(0);
    const [positive] = mapClickRows([{ workerMs: 23 }]);
    expect(positive.workerMs).toBe(23);
  });
});
