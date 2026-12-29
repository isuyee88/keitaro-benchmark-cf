// conversions.test.ts —— M4.1 转化明细：真实 SQLite 写→读、复合游标、过滤、鉴权。
import { afterEach, describe, it, expect, beforeAll, vi } from "vitest";

import { app } from "../app";
import { conversionLogQuery, mapConversionRows } from "../lib/conversion-log";
import { insertConversion, writeConversion } from "../lib/conversions";
import { drainPostbackOutbox } from "../lib/postback-outbox";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { defaultRuntimeSettings } from "../lib/runtime-settings";

const SECRET = "test-admin-secret-0123456789abcdef";
let AUTH: { headers: { authorization: string } };

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH = { headers: { authorization: `Bearer ${token}` } };
});

function env(db: unknown) {
  return { ADMIN_JWT_SECRET: SECRET, DB: db } as any;
}

async function seed() {
  const db = await createTestD1();
  // a/b 同毫秒：验证 (created_at, id) 复合游标不重不漏。
  await writeConversion(db, {
    conversionId: "conv-a",
    clickId: "click-a",
    campaignId: "camp-1",
    offerId: "offer-a",
    flowId: "flow-1",
    landingId: "landing-1",
    revenue: 10,
    payout: 4,
    cost: 1.5,
    currency: "EUR",
    isUnique: true,
    status: "sale",
  });
  await insertConversion(db, {
    conversionId: "conv-b",
    clickId: "click-b",
    campaignId: "camp-1",
    offerId: "offer-b",
    revenue: 0,
    status: "rejected",
  });
  await insertConversion(db, {
    conversionId: "conv-c",
    clickId: "click-c",
    campaignId: "camp-2",
    offerId: "offer-a",
    revenue: 5,
    status: "sale",
  });
  await db
    .prepare("UPDATE conversions SET created_at = ? WHERE conversion_id = ?")
    .bind("2026-11-03T10:00:00.000Z", "conv-a")
    .run();
  await db
    .prepare("UPDATE conversions SET created_at = ? WHERE conversion_id = ?")
    .bind("2026-11-03T10:00:00.000Z", "conv-b")
    .run();
  await db
    .prepare("UPDATE conversions SET created_at = ? WHERE conversion_id = ?")
    .bind("2026-11-03T09:00:00.000Z", "conv-c")
    .run();
  return db;
}

function url(qs: string) {
  return `/api/admin/conversions?since_iso=2026-11-01T00:00:00Z&${qs}`;
}

describe("conversionLogQuery", () => {
  it("默认时间下界 + DESC 排序 + limit+1，无过滤不拼额外条件", () => {
    const { sql, params } = conversionLogQuery({
      sinceISO: "2026-11-01T00:00:00Z",
      limit: 50,
      expiresAfterMs: 0, // 本用例只测翻页/过滤形状，关闭过期过滤的确定性
    });
    expect(sql).toContain("c.created_at >= ?");
    expect(sql).toContain("ORDER BY c.created_at DESC, c.id DESC");
    expect(sql).toContain("LIMIT ?");
    expect(params).toEqual([0, "2026-11-01T00:00:00Z", 51]);
    expect(sql).not.toContain("c.campaign_id = ?");
  });

  it("复合游标 + 过滤全部参数化", () => {
    const { sql, params } = conversionLogQuery({
      sinceISO: "2026-11-01T00:00:00Z",
      beforeISO: "2026-11-03T10:00:00.000Z",
      beforeId: 7,
      campaignId: "camp-1",
      offerId: "offer-a",
      status: "approved",
      conversionId: "conv-a",
      expiresAfterMs: 0,
      limit: 10,
    });
    expect(sql).toContain("(c.created_at < ? OR (c.created_at = ? AND c.id < ?))");
    expect(sql).toContain("c.status = ?");
    expect(params).toEqual([
      0,
      "2026-11-01T00:00:00Z",
      "camp-1",
      "offer-a",
      "approved",
      "conv-a",
      "2026-11-03T10:00:00.000Z",
      "2026-11-03T10:00:00.000Z",
      7,
      11,
    ]);
  });

  it("#53 可选 until 上界（左闭右开）：插在 conversionId 后、before 游标前（params 序列敏感）", () => {
    const { sql, params } = conversionLogQuery({
      sinceISO: "2026-11-01T00:00:00Z",
      untilISO: "2026-11-02T00:00:00Z",
      campaignId: "camp-1",
      beforeISO: "2026-11-03T10:00:00.000Z",
      beforeId: 7,
      expiresAfterMs: 0,
      limit: 10,
    });
    expect(sql).toContain("c.created_at >= ?");
    expect(sql).toContain("c.created_at < ?");
    expect(sql).toContain("c.campaign_id = ?");
    expect(sql).toContain("(c.created_at < ? OR (c.created_at = ? AND c.id < ?))");
    // 序列：expires 截止(x) → since → campaign → until → before → before_id → limit+1
    expect(params).toEqual([
      0,
      "2026-11-01T00:00:00Z",
      "camp-1",
      "2026-11-02T00:00:00Z",
      "2026-11-03T10:00:00.000Z",
      "2026-11-03T10:00:00.000Z",
      7,
      11,
    ]);
  });

  it("类型过滤走 conversion_type 列（桶值走 status）", () => {
    const typeQ = conversionLogQuery({
      sinceISO: "2026-11-01T00:00:00Z",
      status: "lead",
      expiresAfterMs: 0,
      limit: 10,
    });
    expect(typeQ.sql).toContain("c.conversion_type = ?");
    expect(typeQ.sql).not.toContain("c.status = ?");
    expect(typeQ.params).toEqual([0, "2026-11-01T00:00:00Z", "lead", 11]);

    const bucketQ = conversionLogQuery({
      sinceISO: "2026-11-01T00:00:00Z",
      status: "rejected",
      expiresAfterMs: 0,
      limit: 10,
    });
    expect(bucketQ.sql).toContain("c.status = ?");
    expect(bucketQ.params).toEqual([0, "2026-11-01T00:00:00Z", "rejected", 11]);
  });

  it("#141-B 排序模式：白名单列 + (created_at, id) 同向兜底构成全序，LIMIT/OFFSET 全绑定", () => {
    const { sql, params } = conversionLogQuery({
      sinceISO: "2026-11-01T00:00:00Z",
      limit: 10,
      sortCol: "revenue",
      sortDir: "desc",
      offset: 25,
    });
    expect(sql).toContain("ORDER BY c.revenue DESC, c.created_at DESC, c.id DESC");
    expect(sql).toContain("LIMIT ?");
    expect(sql).toContain("OFFSET ?");
    expect(params.slice(-2)).toEqual([11, 25]);
    // 排序列必须来自白名单映射，不允许原始用户输入进 ORDER BY。
    expect(sql).not.toContain("revenue;DROP");
  });

  it("mapConversionRows 归一数值/布尔/null", () => {
    const [row] = mapConversionRows([
      {
        id: "3",
        conversionId: "c",
        clickId: "k",
        campaignId: null,
        offerId: "o",
        status: "approved",
        conversionType: "lead",
        revenue: "12.5",
        attributed: "1",
      },
    ]);
    expect(row).toMatchObject({
      id: 3,
      campaignId: null,
      revenue: 12.5,
      attributed: true,
      currency: "USD",
      cost: 0,
      isUnique: false,
      conversionType: "lead",
    });
    // 旧行/缺列回退到 status（migration 前数据兼容）
    const [legacy] = mapConversionRows([{ status: "approved" }]);
    expect(legacy.conversionType).toBe("approved");
    expect(legacy.contextState).toBe("legacy_unknown");
  });

  it("mapConversionRows 在无 DO 快照时用 conversions 已回填维度合成 captured 上下文（不报 legacy_unknown）", () => {
    const [row] = mapConversionRows([
      {
        id: 366,
        conversionId: "8216924581403997",
        clickId: "8498f5b2bf.0my7x1hnw0vs8bsye12",
        campaignId: "61",
        status: "approved",
        contextState: "legacy_unknown",
        clickDatetime: "2026-12-29T00:10:00.000Z",
        createdAt: "2026-12-29T00:19:47.665Z",
        country: "US",
        device: "desktop",
        os: "macos",
        browser: "chrome",
        subId1: "190609624",
        subId2: "594a025fc3ec5f2aebd99ff2429b6c07",
        mobileOperator: "Lockheed Martin Corporation",
        site: "198",
      },
    ]);
    expect(row.contextState).toBe("captured");
    expect(row.contextAvailability).toBe("available");
    expect(row.contextCapturedAt).toBe("2026-12-29T00:10:00.000Z");
    expect(row.clickDimensions).toEqual({ country: "US", device: "desktop", os: "macos", browser: "chrome" });
    expect(row.requestContext).toEqual({ mobileOperator: "Lockheed Martin Corporation", site: "198" });
    expect(row.subIds).toEqual(["190609624", "594a025fc3ec5f2aebd99ff2429b6c07", "", "", "", "", "", "", "", ""]);
  });
});

describe("writeConversion", () => {
  const rec = {
    conversionId: "conv-retry",
    clickId: "click-retry",
    campaignId: "camp-1",
    offerId: "offer-a",
    flowId: "flow-1",
    revenue: 9,
    payout: 3,
    status: "sale",
  };

  it("归因写失败回滚转化，重试后两表原子恢复", async () => {
    const db = await createTestD1();
    db.raw.exec(
      "CREATE TRIGGER fail_attribution BEFORE INSERT ON conversion_attribution BEGIN SELECT RAISE(ABORT, 'attribution down'); END;",
    );
    await expect(writeConversion(db, rec)).rejects.toThrow("attribution down");
    expect(
      await db.prepare("SELECT click_id FROM conversions WHERE conversion_id = ?").bind(rec.conversionId).first(),
    ).toBeNull();
    expect(
      await db.prepare("SELECT click_id FROM conversion_attribution WHERE click_id = ?").bind(rec.clickId).first(),
    ).toBeNull();
    db.raw.exec("DROP TRIGGER fail_attribution");
    expect(await writeConversion(db, rec)).toEqual({ inserted: true, changes: 1, attribution: "updated" });
    expect(
      await db
        .prepare("SELECT campaign_id, offer_id FROM conversion_attribution WHERE click_id = ?")
        .bind(rec.clickId)
        .first(),
    ).toEqual({ campaign_id: "camp-1", offer_id: "offer-a" });
  });

  it("重复回传不覆盖首写的 campaign/offer（与 conversions DO NOTHING 一致）", async () => {
    const db = await createTestD1();
    await writeConversion(db, rec);
    await expect(
      writeConversion(db, { ...rec, campaignId: "camp-2", offerId: "offer-b", flowId: undefined }),
    ).rejects.toThrow("attribution conflict");

    expect(
      await db
        .prepare("SELECT campaign_id, offer_id FROM conversions WHERE conversion_id = ?")
        .bind(rec.conversionId)
        .first(),
    ).toEqual({
      campaign_id: "camp-1",
      offer_id: "offer-a",
    });
    // 归因维度同样保留首写；flow 缺失时不抹掉已有值。
    expect(
      await db
        .prepare("SELECT campaign_id, offer_id, flow_id FROM conversion_attribution WHERE click_id = ?")
        .bind(rec.clickId)
        .first(),
    ).toEqual({
      campaign_id: "camp-1",
      offer_id: "offer-a",
      flow_id: "flow-1",
    });
  });
});

describe("POST /api/admin/conversions/import", () => {
  const rows = [
    { conversionId: "bulk-a", clickId: "click-a", status: "sale", revenue: "9.5", currency: "eur" },
    { conversionId: "bulk-b", clickId: "click-b", cost: "-1", revenue: 0 },
  ];

  function post(body: unknown, db: unknown, auth = true) {
    return app.request(
      "/api/admin/conversions/import",
      {
        method: "POST",
        headers: { "content-type": "application/json", ...(auth ? AUTH.headers : {}) },
        body: JSON.stringify(body),
      },
      env(db),
    );
  }

  it("需要 JWT；坏 body → 400", async () => {
    const db = await createTestD1();
    expect((await post({ rows }, db, false)).status).toBe(401);
    expect((await post({ rows: "nope" }, db)).status).toBe(400);
    expect((await post(null, db)).status).toBe(400);
    expect((await post({ rows: [] }, db)).status).toBe(400);
    expect((await post({ rows: Array.from({ length: 201 }, () => ({})) }, db)).status).toBe(400);
  });

  it("导入有效行并返回计数；重复请求 skipped", async () => {
    const db = await createTestD1();
    const r = await post({ rows }, db);
    expect(r.status).toBe(200);
    const body: any = await r.json();
    // #346：cost=-1 现在合法（rejected 扣回对冲，Keitaro 口径），两行均入账。
    expect(body).toMatchObject({ ok: true, dryRun: false, total: 2, valid: 2, inserted: 2, skipped: 0, failed: 0 });
    expect(
      await db
        .prepare("SELECT conversion_type, currency FROM conversions WHERE conversion_id = ?")
        .bind("bulk-a")
        .first(),
    ).toEqual({ conversion_type: "sale", currency: "EUR" });
    expect(
      await db
        .prepare("SELECT conversion_type, currency, cost FROM conversions WHERE conversion_id = ?")
        .bind("bulk-b")
        .first(),
    ).toEqual({ conversion_type: "sale", currency: "USD", cost: -1 });

    const again = (await (await post({ rows: [rows[0]] }, db)).json()) as any;
    expect(again).toMatchObject({ inserted: 0, skipped: 1, failed: 0 });
  });

  it("dryRun 只校验不写", async () => {
    const db = await createTestD1();
    const body = (await (await post({ rows: [rows[0]], dryRun: true }, db)).json()) as any;
    expect(body).toMatchObject({ dryRun: true, valid: 1, inserted: 0, skipped: 0, failed: 0 });
    expect(await db.prepare("SELECT COUNT(*) AS n FROM conversions").first()).toEqual({ n: 0 });
  });

  it("passes the same configured conversion capacity effects used by postbacks into imports", async () => {
    const db = await createTestD1();
    try {
      const runtime = {
        ...defaultRuntimeSettings(),
        conversionTypes: [
          { id: "sale", name: "Sale", values: ["sale"], offerCapacity: "ignore", nextStatuses: [] },
          { id: "settled", name: "Settled", values: ["settlement"], offerCapacity: "increase", nextStatuses: [] },
        ],
      };
      const response = await app.request(
        "/api/admin/conversions/import",
        {
          method: "POST",
          headers: { "content-type": "application/json", ...AUTH.headers },
          body: JSON.stringify({
            rows: [
              { conversionId: "configured-sale", clickId: "one", status: "sale", revenue: 5 },
              { conversionId: "configured-custom", clickId: "two", status: "settlement", revenue: 5 },
            ],
          }),
        },
        { ...env(db), DOMAIN_CONFIG_CACHE: { get: vi.fn().mockResolvedValue(JSON.stringify(runtime)) } },
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ inserted: 2, failed: 0 });
      expect(
        db.raw.prepare("SELECT conversion_type, capacity_counted FROM conversions ORDER BY conversion_id").all(),
      ).toEqual([
        { conversion_type: "settled", capacity_counted: 1 },
        { conversion_type: "sale", capacity_counted: 0 },
      ]);
    } finally {
      db.close();
    }
  });

  it("queues and immediately sends outbound callbacks for imported conversions", async () => {
    const db = await createTestD1();
    await db
      .prepare("INSERT INTO campaigns (id, name, s2s_postbacks) VALUES (?, ?, ?)")
      .bind(
        902,
        "Imported conversion campaign",
        JSON.stringify([
          {
            name: "sale",
            value: "https://partner.example/postback?tid={conversion_id}&click={click_id}",
            method: "GET",
            statuses: ["sale"],
          },
        ]),
      )
      .run();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await post(
      {
        rows: [
          {
            conversionId: "bulk-postback",
            clickId: "click-bulk-postback",
            campaignId: "902",
            status: "sale",
            revenue: 5,
          },
        ],
      },
      db,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://partner.example/postback?tid=bulk-postback&click=click-bulk-postback",
    );
    expect(
      await db
        .prepare("SELECT state, attempts FROM postback_outbox WHERE conversion_id = ?")
        .bind("bulk-postback")
        .first(),
    ).toEqual({ state: "delivered", attempts: 1 });
  });

  it("#640: a no-target import does not claim an unrelated due outbox; Cron global drain still sends it", async () => {
    const db = await createTestD1();
    try {
      await writeConversion(db, { conversionId: "unrelated-Y", clickId: "y-click" }, [
        { url: "https://partner.example/y", method: "GET" },
      ]);
      const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
      vi.stubGlobal("fetch", fetchMock);

      const response = await post({ rows: [{ conversionId: "no-target-X", clickId: "x-click", revenue: 5 }] }, db);
      expect(response.status).toBe(200);
      expect((await response.json()) as any).toMatchObject({ inserted: 1, skipped: 0 });
      // 无目标导入绝不领走无关 due 任务，也不外发。
      expect(fetchMock).not.toHaveBeenCalled();
      expect(
        await db
          .prepare("SELECT state, attempts FROM postback_outbox WHERE conversion_id = ?")
          .bind("unrelated-Y")
          .first(),
      ).toMatchObject({ state: "pending", attempts: 0 });
      // 原全局 Cron drain 仍能投递 Y。
      const drained = await drainPostbackOutbox(db);
      expect(drained.attempted).toBe(1);
      expect(
        await db.prepare("SELECT state FROM postback_outbox WHERE conversion_id = ?").bind("unrelated-Y").first(),
      ).toMatchObject({ state: "delivered" });
    } finally {
      db.close();
    }
  });

  it("#640: an import with a target drains only its scoped conversion, leaving a prior due unrelated Y untouched", async () => {
    const db = await createTestD1();
    try {
      // 先入队一个无关且较早日期的 due 任务 Y。
      await writeConversion(db, { conversionId: "unrelated-Y2", clickId: "y2-click" }, [
        { url: "https://partner.example/y2", method: "GET" },
      ]);
      await db
        .prepare("INSERT INTO campaigns (id, name, s2s_postbacks) VALUES (?, ?, ?)")
        .bind(
          902,
          "Imported conversion campaign",
          JSON.stringify([
            {
              name: "sale",
              value: "https://partner.example/postback?tid={conversion_id}&click={click_id}",
              method: "GET",
              statuses: ["sale"],
            },
          ]),
        )
        .run();
      const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
      vi.stubGlobal("fetch", fetchMock);
      const response = await post(
        {
          rows: [{ conversionId: "bulk-scoped", clickId: "sc-click", campaignId: "902", status: "sale", revenue: 5 }],
        },
        db,
      );
      expect(response.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe("https://partner.example/postback?tid=bulk-scoped&click=sc-click");
      expect(
        await db
          .prepare("SELECT state, attempts FROM postback_outbox WHERE conversion_id = ?")
          .bind("unrelated-Y2")
          .first(),
      ).toMatchObject({ state: "pending", attempts: 0 });
    } finally {
      db.close();
    }
  });
});

describe("GET /api/admin/conversions", () => {
  it("需要 JWT：无 token → 401", async () => {
    const db = await seed();
    const r = await app.request(url("limit=10"), {}, env(db));
    expect(r.status).toBe(401);
  });

  it("同毫秒复合游标：第一页 2 行，第二页接上且不重不漏", async () => {
    const db = await seed();
    const p1 = await app.request(url("limit=2"), AUTH, env(db));
    expect(p1.status).toBe(200);
    expect(p1.headers.get("cache-control")).toBe("no-store");
    const b1: any = await p1.json();
    expect(b1.rows.map((r: any) => r.conversionId)).toEqual(["conv-b", "conv-a"]);
    expect(b1.rows[0].attributed).toBe(false); // conv-b 走 insertConversion，无归因
    expect(b1.rows[1].attributed).toBe(true); // conv-a 走 writeConversion，有归因
    expect(b1.rows[1]).toMatchObject({ currency: "EUR", cost: 1.5, isUnique: true }); // F5
    expect(b1.rows[0]).toMatchObject({ currency: "USD", cost: 0, isUnique: false });
    expect(b1.rows[1]).toMatchObject({ conversionType: "sale" }); // F5 转化类型
    expect(b1.rows[0]).toMatchObject({ conversionType: "rejected" });
    expect(b1.next_before).toBe("2026-11-03T10:00:00.000Z");
    expect(b1.next_before_id).toBe(b1.rows[1].id);

    const p2 = await app.request(
      url(`limit=2&before=${encodeURIComponent(b1.next_before)}&before_id=${b1.next_before_id}`),
      AUTH,
      env(db),
    );
    const b2: any = await p2.json();
    expect(b2.rows.map((r: any) => r.conversionId)).toEqual(["conv-c"]);
    expect(b2.next_before).toBeNull();
    expect(b2.next_before_id).toBeNull();
  });

  it("过滤：campaign / offer / status / conversion_id", async () => {
    const db = await seed();
    for (const [qs, expected] of [
      ["campaign_id=camp-1", ["conv-b", "conv-a"]],
      ["offer_id=offer-a", ["conv-a", "conv-c"]],
      ["status=rejected", ["conv-b"]],
      ["status=approved", ["conv-a", "conv-c"]],
      ["status=sale", ["conv-a", "conv-c"]],
      ["status=trash", []],
      ["conversion_id=conv-c", ["conv-c"]],
    ] as const) {
      const r = await app.request(url(`limit=50&${qs}`), AUTH, env(db));
      expect(r.status).toBe(200);
      const body: any = await r.json();
      expect(body.rows.map((x: any) => x.conversionId)).toEqual(expected);
    }
  });

  it("非法参数 → 400", async () => {
    const db = await seed();
    for (const qs of [
      "limit=0",
      "limit=201",
      "before=nope",
      "before_id=0",
      "before_id=abc",
      "status=pending",
      `conversion_id=${"x".repeat(129)}`,
    ]) {
      const r = await app.request(url(qs), AUTH, env(db));
      expect(r.status, qs).toBe(400);
    }
    const r = await app.request("/api/admin/conversions?since_iso=nope", AUTH, env(db));
    expect(r.status).toBe(400);
  });

  it("D1 失败 → 502", async () => {
    const db = {
      prepare: () => ({
        bind: () => ({
          all: async () => {
            throw new Error("d1 down");
          },
        }),
      }),
    };
    const r = await app.request(url("limit=10"), AUTH, env(db));
    expect(r.status).toBe(502);
  });

  // #141-B 服务端排序：白名单键 + asc/desc + OFFSET 分页；默认排序保持存量不变。
  it("#141-B 排序参数校验：未知 sort / 非法 order / 非法 offset → 400", async () => {
    const db = await seed();
    for (const qs of [
      "sort=blob7", // 原始列名不在白名单
      "sort=revenue;DROP TABLE conversions", // 拼接注入必须被白名单拒绝
      "sort=revenue&order=down",
      "sort=revenue&offset=-1",
      "sort=revenue&offset=abc",
    ]) {
      const r = await app.request(url(`limit=10&${qs}`), AUTH, env(db));
      expect(r.status, qs).toBe(400);
    }
  });

  it("#141-B sort=revenue&order=asc 按收入升序，sort 模式走 OFFSET 翻页", async () => {
    const db = await seed();
    const p1 = await app.request(url("limit=2&sort=revenue&order=asc"), AUTH, env(db));
    expect(p1.status).toBe(200);
    const b1: any = await p1.json();
    expect(b1.rows.map((r: any) => r.conversionId)).toEqual(["conv-b", "conv-c"]); // 0, 5
    // 第 2 页：offset=2 取最后一条
    const p2 = await app.request(url("limit=2&sort=revenue&order=asc&offset=2"), AUTH, env(db));
    const b2: any = await p2.json();
    expect(b2.rows.map((r: any) => r.conversionId)).toEqual(["conv-a"]); // 10
  });

  it("#141-B sort 模式忽略 before 游标（游标只对默认 created_at 排序有效）", async () => {
    const db = await seed();
    const r = await app.request(
      url(`limit=10&sort=revenue&order=asc&before=${encodeURIComponent("2026-11-03T09:30:00.000Z")}&before_id=1`),
      AUTH,
      env(db),
    );
    expect(r.status).toBe(200);
    const body: any = await r.json();
    // before 若生效会过滤掉 conv-c/conv-a；排序模式必须返回全量 3 行升序。
    expect(body.rows.map((x: any) => x.conversionId)).toEqual(["conv-b", "conv-c", "conv-a"]);
  });

  it("#281 privacy off: 缺失快照在 API 读模型标记 privacy_disabled，collecting 时不标记", async () => {
    // 全部走 writeConversion：每行都有 pending 的 conversion_context_jobs，且无快照。
    const db = await createTestD1();
    for (let i = 0; i < 3; i++)
      await writeConversion(db, {
        conversionId: `conv-p${i}`,
        clickId: `click-p${i}`,
        campaignId: "camp-1",
        status: "sale",
      });
    const request = (raw: string) =>
      app.request(url("limit=10"), AUTH, {
        ...env(db),
        DOMAIN_CONFIG_CACHE: { get: vi.fn().mockResolvedValue(raw) },
      });
    // privacy off：非 captured → privacy_disabled。
    const r = await request(JSON.stringify({ privacy: { allowCollectingData: false } }));
    expect(r.status).toBe(200);
    const body: any = await r.json();
    for (const row of body.rows) {
      expect(row.contextState).not.toBe("captured");
      expect(row.contextAvailability).toBe("not_collected");
      expect(row.contextStateReason).toBe("privacy_disabled");
    }
    // collecting=true（隐私开启）→ 未缺失、pending 归「未采集」且无隐私原因。
    const r2 = await request(JSON.stringify({ privacy: { allowCollectingData: true } }));
    const body2: any = await r2.json();
    for (const row of body2.rows) {
      expect(row.contextAvailability).toBe("not_collected");
      expect(row.contextStateReason).toBeNull();
    }
  });

  it("E03 #618：未知查询失败 → 502 安全信封（保留 status:502 兼容字段，catch 271）", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const db = {
        prepare: () => ({
          bind: () => ({ all: vi.fn().mockRejectedValue(new Error("MARKER_E03_CONVERSIONS")) }),
        }),
      };
      const r = await app.request(
        "/api/admin/conversions?since_iso=2026-11-01T00:00:00Z",
        { headers: { ...AUTH.headers, "cf-ray": "0d1e2f3041526374-LAX" } },
        env(db),
      );
      expect(r.status).toBe(502);
      const text = await r.text();
      expect(text).not.toContain("MARKER_E03_CONVERSIONS");
      const body = JSON.parse(text) as Record<string, unknown>;
      expect(body).toMatchObject({
        ok: false,
        status: 502,
        code: "query_failed",
        error: "query failed",
        request_id: "0d1e2f3041526374-LAX",
      });
      const record = warn.mock.calls
        .map((call) => call[0] as Record<string, unknown>)
        .find((entry) => entry.event === "query_error");
      expect(record).toBeDefined();
      expect(record).toMatchObject({
        event: "query_error",
        code: "query_failed",
        requestId: "0d1e2f3041526374-LAX",
        method: "GET",
        route: "/api/admin/conversions",
      });
      expect(JSON.stringify(warn.mock.calls)).not.toContain("MARKER_E03_CONVERSIONS");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("#616 401-row import-POST recovery fixture (real route + migrated SQLite)", () => {
  it("idempotent replay across a second-chunk gap keeps 400 facts / 4 outbox and error row 18", async () => {
    const db = await createTestD1();
    await db
      .prepare("INSERT INTO campaigns (id, name, s2s_postbacks) VALUES (?, ?, ?)")
      .bind(
        901,
        "Fixture only",
        JSON.stringify([
          { name: "sale", value: "https://partner.example/pb?tid={conversion_id}", method: "GET", statuses: ["sale"] },
        ]),
      )
      .run();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const targets = new Set([1, 201, 235, 401]);
    const rows = Array.from({ length: 401 }, (_, i) => ({
      conversionId: `i616-${i + 1}`,
      clickId: `click-${i + 1}`,
      status: "sale",
      revenue: i === 17 ? "bad" : "11",
      currency: "USD",
      campaignId: targets.has(i + 1) ? "901" : "",
    }));
    const post = (body: unknown) =>
      app.request(
        "/api/admin/conversions/import",
        {
          method: "POST",
          headers: { "content-type": "application/json", ...AUTH.headers },
          body: JSON.stringify(body),
        },
        env(db),
      );
    try {
      // file row 235 pre-exists before the task starts
      expect((await (await post({ rows: [rows[234]] })).json()) as any).toMatchObject({ inserted: 1 });
      const first = (await (await post({ rows: rows.slice(0, 200) })).json()) as any;
      expect(first).toMatchObject({ inserted: 199, failed: 1 });
      expect(first.errors[0]).toMatchObject({ row: 18, conversionId: "i616-18" });
      // second chunk commits; an idempotent replay (write-before-fault recovery) must not duplicate
      const second = (await (await post({ rows: rows.slice(200, 400) })).json()) as any;
      expect(second).toMatchObject({ inserted: 199, skipped: 1 });
      const replay = (await (await post({ rows: rows.slice(200, 400) })).json()) as any;
      expect(replay).toMatchObject({ inserted: 0, skipped: 200 });
      expect((await (await post({ rows: rows.slice(400) })).json()) as any).toMatchObject({ inserted: 1, skipped: 0 });
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM conversions").get().n).toBe(400);
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM postback_outbox").get().n).toBe(4);
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM conversions WHERE conversion_id = ?").get("i616-18").n).toBe(0);
    } finally {
      db.close();
      vi.unstubAllGlobals();
    }
  });
});
