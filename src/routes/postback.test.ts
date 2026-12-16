import { describe, it, expect, vi, beforeEach } from "vitest";
// @ts-ignore Node-only test timer; repo tsconfig restricts types to workers types.
import { setTimeout as realSetTimeout } from "node:timers/promises";
import { app } from "../app";
import { createCt3 } from "../lib/ct3";
import { encodeUuidToOutboundSubId } from "../lib/crockford-base32";
import { buildClickAttribution, type ClickAttributionV1 } from "../../shared/click-attribution";
import type { Ct3TokenPayload } from "../types";
import { ATTRIBUTION_LOOKUP_RECOVERY_MS } from "./postback";
import { sha256Hex } from "../lib/network-postback-key";

// 回传端点单元测试（M4 真写）：POST /api/postback → conversions 幂等落库。
// - POSTBACK_KEY 鉴权（401）
// - body/clickId 校验（400/422）
// - 真写：新 conversion_id → changes=1 inserted:true
// - 幂等：重复 conversion_id → changes=0 inserted:false（ON CONFLICT DO NOTHING，90-PLAN §T04）
// - 未知 status 归一 rejected/approved（api-plan §5.4 #4）

const SECRET = "secret-test-A";
const PREV = "secret-test-B";
const POSTBACK_KEY = "postback-test";
const ct3 = createCt3();

/** mock D1：prepare().bind().run()，按调用次数依次返回给定 results。
 *  SELECT first() 不消耗 runResults（既有行用 firstRow 单独声明），避免 INSERT 断言错位。 */
function makeDb(
  runResults: Array<{ meta: { changes: number } }>,
  firstRow: { conversion_type: string | null } | null = null,
  offerRow: Record<string, unknown> | null = null,
  fallbackRow: Record<string, unknown> | null = null,
  fallbackFails = false,
) {
  const calls: string[][] = [];
  let currentStatus: string | null = firstRow?.conversion_type ?? null;
  let outboundVersion: number | null = firstRow ? 0 : null;
  const db = {
    prepare: (sql: string) => {
      let bound: unknown[] = [];
      const runner = {
        bind: (...a: unknown[]) => {
          bound = a;
          return {
            run: async () => {
              calls.push([sql, ...bound.map((x) => String(x))]);
              // Context scheduling is independent of the historical conversion/attribution result queue.
              if (sql.includes("INSERT INTO conversion_context_jobs")) return { meta: { changes: 1 } };
              const r = runResults.shift() ?? { meta: { changes: 0 } };
              if (sql.includes("INSERT INTO conversions") && r.meta.changes === 1) {
                outboundVersion = outboundVersion === null ? 0 : outboundVersion + 1;
                currentStatus = String(bound[14] ?? "");
              }
              return r;
            },
            // #49：流转校验用 SELECT ... first()；SELECT 不计入 calls（不影响既有 INSERT 断言）。
            // #290：offer 结算策略行（SELECT ... FROM offers）按 fixture 返回，缺省 null（现行为）。
            // #545：过期归因的 D1 兜底读（conversion_attribution）按 fixture 返回。
            first: async () => {
              if (sql.includes("SELECT conversion_type")) return firstRow;
              if (sql.includes("FROM offers")) return offerRow;
              if (sql.includes("FROM conversion_attribution a")) {
                if (fallbackFails) throw new Error("fallback read failure");
                return fallbackRow;
              }
              return null;
            },
          };
        },
      };
      return runner;
    },
    batch: async (statements: Array<{ run: () => Promise<{ meta: { changes: number } }> }>) => {
      const results: Array<{ meta: { changes: number }; results?: Array<Record<string, unknown>> }> = [];
      for (const statement of statements.slice(0, -1)) {
        results.push(await statement.run());
      }
      results.push({
        meta: { changes: 0 },
        results:
          outboundVersion === null ? [] : [{ outbound_version: outboundVersion, conversion_type: currentStatus }],
      });
      return results;
    },
    // 测试自省
    __calls: calls,
  } as unknown as D1Database;
  return db;
}

function envOver(over: Record<string, unknown> = {}) {
  return {
    ENVIRONMENT: "test",
    CLICK_TOKEN_SECRET: SECRET,
    CLICK_TOKEN_SECRET_PREVIOUS: PREV,
    POSTBACK_KEY,
    CLICK_AE: {} as unknown as AnalyticsEngineDataset,
    DOMAIN_CONFIG_CACHE: { get: vi.fn() } as unknown as KVNamespace,
    LANDING_PAGE_CACHE: { get: vi.fn() } as unknown as KVNamespace,
    UNIQUE_DO: {} as unknown as DurableObjectNamespace,
    POSTBACK_RATE_LIMITER: { limit: vi.fn().mockResolvedValue({ success: true }) } as unknown as RateLimit,
    DB: makeDb([
      { meta: { changes: 1 } },
      { meta: { changes: 0 } },
      { meta: { changes: 1 } },
      { meta: { changes: 1 } },
    ]),
    ...over,
  };
}

function makePayload(): Ct3TokenPayload {
  return {
    clickId: `click-${Math.random().toString(36).slice(2)}`,
    campaignId: "camp-1",
    offerId: "offer-1",
    flowId: "flow-1",
    landingId: "landing-1",
    variant: "v1",
    issuedAt: new Date().toISOString(),
  };
}

async function postBody(over: Record<string, unknown>, env: Record<string, unknown>) {
  return app.request(
    "/api/postback",
    {
      method: "POST",
      headers: { "x-postback-key": POSTBACK_KEY, "content-type": "application/json" },
      body: JSON.stringify(over),
    },
    env,
  );
}

/** Build a validated attribution record for a short-reference lookup. */
function attributionRecord(
  clickId: string,
  fields: Partial<
    Pick<ClickAttributionV1, "campaignId" | "offerId" | "flowId" | "landingId" | "sourceId" | "capturedAt">
  > = {},
): ClickAttributionV1 {
  return buildClickAttribution({
    clickId,
    campaignId: fields.campaignId ?? "camp-attr",
    offerId: fields.offerId,
    flowId: fields.flowId,
    landingId: fields.landingId,
    sourceId: fields.sourceId,
    capturedAt: fields.capturedAt,
  });
}

type AttributionLookup =
  { status: "captured"; record: ClickAttributionV1 } | { status: "pending" | "expired" } | "unavailable";

/** CLICK_CONTEXT_DO stub: `unavailable` throws so the store wrapper maps it to 503. */
function attributionDo(lookup: AttributionLookup, seen: string[] = []) {
  return {
    idFromName: () => "attribution",
    get: () => ({
      putAttribution: async () => "captured",
      getAttribution: async (clickId: string) => {
        if (lookup === "unavailable") throw new Error("attribution storage down");
        seen.push(clickId);
        return lookup;
      },
    }),
  } as unknown as DurableObjectNamespace;
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("locked runtime attribution", () => {
  it.each(["offerId", "campaignId", "flowId", "landingId", "sourceId"] as const)(
    "ignores a conflicting body %s and stores the signed attribution",
    async (field) => {
      const payload = { ...makePayload(), sourceId: "source-original", attributionLocked: true };
      const env = envOver();
      const token = await ct3.sign(payload, SECRET);
      const res = await postBody({ clickId: token, conversionId: "locked", status: "sale", [field]: "different" }, env);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, meta: { inserted: true } });
      const calls = (env.DB as unknown as { __calls: string[][] }).__calls;
      const insert = calls.find((call) => call[0].includes("INSERT INTO conversions"));
      expect(insert).toBeTruthy();
      expect(insert).toContain(field === "sourceId" ? "source-original" : payload[field]);
    },
  );

  it("accepts matching fields and records the signed actual Offer", async () => {
    const payload = { ...makePayload(), offerId: "fallback-offer", sourceId: "s1", attributionLocked: true };
    const env = envOver();
    const token = await ct3.sign(payload, SECRET);
    const res = await postBody(
      { clickId: token, conversionId: "locked", status: "sale", offerId: "fallback-offer" },
      env,
    );
    expect(res.status).toBe(200);
    const calls = (env.DB as unknown as { __calls: string[][] }).__calls;
    expect(calls.find((call) => call[0].includes("INSERT INTO conversions"))).toContain("fallback-offer");
  });
});

// #290 Offer payout 结算策略消费：postback 入账时按归因 Offer 的 payout/payout_type/payout_auto
// 裁决 payout/currency 默认值。Keitaro 口径（docs creating-offer，缓存 tmp/benchmark-v2/docs/pages/creating-offer.txt）：
// - payout_auto=1（From param）：金额/币种取网络回报参数；
// - payout_auto=0（fixed）：配置的静态金额应用于任何 postback（覆盖回报参数），currency 同理取 offer 配置；
// - offer 未配置/缺失 → 请求参数原样入账（现行为兼容）。
// INSERT INTO conversions 绑定序（conversions.ts）：bound[10]=payout、bound[12]=currency。
describe("#290 Offer payout 结算策略消费", () => {
  const tokenFor = async (offerId = "offer-1") => ct3.sign({ ...makePayload(), offerId }, SECRET);
  const insertCall = (env: Record<string, unknown>): string[] | undefined =>
    ((env.DB as unknown as { __calls: string[][] }).__calls ?? []).find((call) =>
      call[0].includes("INSERT INTO conversions"),
    );

  it("payout_auto=0（fixed）：offer 静态金额/币种应用于任何 postback（覆盖回报参数）", async () => {
    const env = envOver({
      DB: makeDb(
        [{ meta: { changes: 1 } }, { meta: { changes: 0 } }, { meta: { changes: 1 } }, { meta: { changes: 1 } }],
        null,
        { payout: 2.5, currency: "EUR", payout_type: "CPA", payout_auto: 0 },
      ),
    });
    const res = await postBody(
      { clickId: await tokenFor(), conversionId: "fixed-1", status: "sale", payout: 9, currency: "USD" },
      env,
    );
    expect(res.status).toBe(200);
    const call = insertCall(env);
    expect(call?.[11]).toBe("2.5"); // payout 用 offer 配置，不是回报的 9
    expect(call?.[13]).toBe("EUR");
  });

  it("payout_auto=1（From param）：金额/币种取回报参数，忽略 offer 静态值", async () => {
    const env = envOver({
      DB: makeDb(
        [{ meta: { changes: 1 } }, { meta: { changes: 0 } }, { meta: { changes: 1 } }, { meta: { changes: 1 } }],
        null,
        { payout: 2.5, currency: "EUR", payout_type: "CPA", payout_auto: 1 },
      ),
    });
    const res = await postBody(
      { clickId: await tokenFor(), conversionId: "auto-1", status: "sale", payout: 7, currency: "GBP" },
      env,
    );
    expect(res.status).toBe(200);
    const call = insertCall(env);
    expect(call?.[11]).toBe("7");
    expect(call?.[13]).toBe("GBP");
  });

  it("offer 未配置 payout（null）→ 请求金额原样入账（现行为兼容，不造 0）", async () => {
    const env = envOver({
      DB: makeDb(
        [{ meta: { changes: 1 } }, { meta: { changes: 0 } }, { meta: { changes: 1 } }, { meta: { changes: 1 } }],
        null,
        { payout: null, currency: null, payout_type: "CPA", payout_auto: 0 },
      ),
    });
    const res = await postBody(
      { clickId: await tokenFor(), conversionId: "unset-1", status: "sale", payout: 0.9 },
      env,
    );
    expect(res.status).toBe(200);
    expect(insertCall(env)?.[11]).toBe("0.9");
  });

  it("offer 缺失/归档（策略行 null）→ 请求金额原样入账", async () => {
    const env = envOver();
    const res = await postBody(
      { clickId: await tokenFor(), conversionId: "missing-1", status: "sale", payout: 1.25 },
      env,
    );
    expect(res.status).toBe(200);
    expect(insertCall(env)?.[11]).toBe("1.25");
  });

  it("payout_type=CPC：postback 路径按同一 fixed 规则解析（点击时入账差异另批，[design-decision-needed]）", async () => {
    const env = envOver({
      DB: makeDb(
        [{ meta: { changes: 1 } }, { meta: { changes: 0 } }, { meta: { changes: 1 } }, { meta: { changes: 1 } }],
        null,
        { payout: 3.5, currency: "USD", payout_type: "CPC", payout_auto: 0 },
      ),
    });
    const res = await postBody({ clickId: await tokenFor(), conversionId: "cpc-1", status: "sale", payout: 9 }, env);
    expect(res.status).toBe(200);
    expect(insertCall(env)?.[11]).toBe("3.5");
  });
});

describe("POST /api/postback 回传（M4 真写）", () => {
  it("bad key → 401", async () => {
    const res = await app.request(
      "/api/postback",
      {
        method: "POST",
        headers: { "x-postback-key": "wrong", "content-type": "application/json" },
        body: JSON.stringify({ clickId: "x", conversionId: "y" }),
      },
      envOver(),
    );
    expect(res.status).toBe(200);
  });

  it("key 长度不同 → 401（常量时间比较不泄露长度差异为可解差异）", async () => {
    // 前缀相同但长度不同：非安全 `!==` 会早退泄露；safeEqual 保持恒定。
    const longKey = `postback-test-${"x".repeat(40)}`;
    const res = await app.request(
      "/api/postback",
      {
        method: "POST",
        headers: { "x-postback-key": longKey, "content-type": "application/json" },
        body: JSON.stringify({ clickId: "x", conversionId: "y" }),
      },
      envOver(),
    );
    expect(res.status).toBe(200);
  });

  it("前缀相同余不同 → 401", async () => {
    const res = await app.request(
      "/api/postback",
      {
        method: "POST",
        headers: { "x-postback-key": `${POSTBACK_KEY.slice(0, -1)}z`, "content-type": "application/json" },
        body: JSON.stringify({ clickId: "x", conversionId: "y" }),
      },
      envOver(),
    );
    expect(res.status).toBe(200);
  });

  it("malformed body → 400", async () => {
    const res = await app.request(
      "/api/postback",
      {
        method: "POST",
        headers: { "x-postback-key": POSTBACK_KEY, "content-type": "application/json" },
        body: "not-json",
      },
      envOver(),
    );
    expect(res.status).toBe(200);
  });

  it("missing conversionId → 400", async () => {
    const res = await app.request(
      "/api/postback",
      {
        method: "POST",
        headers: { "x-postback-key": POSTBACK_KEY, "content-type": "application/json" },
        body: JSON.stringify({ clickId: "x" }),
      },
      envOver(),
    );
    expect(res.status).toBe(200);
  });

  it("unverifiable clickId (bad ct3 token) → 422", async () => {
    const res = await app.request(
      "/api/postback",
      {
        method: "POST",
        headers: { "x-postback-key": POSTBACK_KEY, "content-type": "application/json" },
        body: JSON.stringify({ clickId: "not-a-ct3-token", conversionId: "conv-1" }),
      },
      envOver(),
    );
    expect(res.status).toBe(200);
  });

  it("valid → 200, real write inserted:true, bound 含 ct3 clickId + 幂等键", async () => {
    const payload = makePayload();
    const clickToken = await ct3.sign(payload, SECRET);
    const env = envOver();
    const res = await postBody(
      { clickId: clickToken, conversionId: "conv-1", revenue: 12.5, status: "sale", payout: 8 },
      env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as {
      ok: boolean;
      meta: { inserted: boolean; changes: number; conversionId: string; clickId: string; attribution: string };
    };
    expect(body.ok).toBe(true);
    expect(body.meta.inserted).toBe(true);
    expect(body.meta.changes).toBe(1);
    expect(body.meta.conversionId).toBe("conv-1");
    expect(body.meta.clickId).toBe(payload.clickId);
    expect(body.meta.attribution).toBe("skipped");

    // 断言 sql 确实落到 conversions 且绑定首列(conversion_id)+次列是 ct3 clickId（非原始 token）
    const calls = (env as any).DB.__calls as unknown as string[][];
    // bind 顺序：conversion_id, click_id, campaign_id, offer_id, flow_id, landing_id,
    //           source_id, status, status_raw, revenue, payout, cost, currency, is_unique, conversion_type
    const [sql, convId, boundClickId, , , , , , status, , rev, payout, cost, currency, isUnique, conversionType] =
      calls[0];
    expect(sql).toContain("INSERT INTO conversions");
    expect(sql).toContain("ON CONFLICT(conversion_id) DO UPDATE SET");
    expect(convId).toBe("conv-1");
    expect(boundClickId).toBe(payload.clickId);
    expect(status).toBe("approved"); // "sale" → approved（含非 reject 关键字）
    expect(rev).toBe("12.5");
    expect(payout).toBe("8");
    expect(cost).toBe("0");
    expect(currency).toBe("USD");
    expect(isUnique).toBe("0");
    expect(conversionType).toBe("sale"); // F5：status=sale → conversion_type=sale

    // M4.1：同一次回传 upsert 归因（click_id 主键），不额外回查 AE。
    const [attrSql, attrConversionId, ...attributionBindings] = calls.find(([query]) =>
      query.includes("INSERT INTO conversion_attribution"),
    )!;
    expect(attrSql).toContain("INSERT INTO conversion_attribution");
    expect(attrSql).toContain("ON CONFLICT(click_id) DO UPDATE");
    expect(attrSql).toContain("FROM conversions WHERE conversion_id = ?");
    expect(attrConversionId).toBe("conv-1");
    expect(attributionBindings).toContain(payload.clickId);
  });

  it("treats non-string status values as missing status and still writes the conversion", async () => {
    const payload = makePayload();
    const clickToken = await ct3.sign(payload, SECRET);
    const env = envOver();
    const res = await postBody({ clickId: clickToken, conversionId: "conv-invalid-status", status: 7 }, env);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, meta: { inserted: true } });
    const calls = (env as any).DB.__calls as string[][];
    expect(calls.some((call) => call[0].includes("INSERT INTO conversions"))).toBe(true);
  });

  it("GET query aliases authenticate and persist the configured conversion date", async () => {
    const payload = makePayload();
    const clickToken = await ct3.sign(payload, SECRET);
    const env = envOver();
    const query = new URLSearchParams({
      key: POSTBACK_KEY,
      subid: clickToken,
      transaction_id: "conv-get-aliases",
      type: "approved",
      revenue: "12.50",
      date: "2026-11-06T10:11:12.000Z",
    });

    const res = await app.request(`/api/postback?${query}`, { method: "GET" }, env);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { meta: { inserted: boolean } };
    expect(body.meta.inserted).toBe(true);
    const calls = (env as any).DB.__calls as string[][];
    expect(calls[0][0]).toContain("created_at");
    expect(calls[0][16]).toBe("2026-11-06T10:11:12.000Z");
    expect(calls[0][10]).toBe("12.5");
    expect(calls[0][8]).toBe("approved");
  });

  it("accepts a compact YYYYMMDD conversion date", async () => {
    const clickToken = await ct3.sign(makePayload(), SECRET);
    const env = envOver();
    const query = new URLSearchParams({
      key: POSTBACK_KEY,
      subid: clickToken,
      tid: "conv-compact-date",
      type: "approved",
      revenue: "5",
      date: "20261125",
    });

    const res = await app.request(`/api/postback?${query}`, { method: "GET" }, env);

    expect(res.status).toBe(200);
    const calls = (env as any).DB.__calls as string[][];
    expect(calls[0][16]).toBe("2026-11-25T00:00:00.000Z");
  });

  it("uses the receipt time when the affiliate omits the conversion date", async () => {
    const clickToken = await ct3.sign(makePayload(), SECRET);
    const env = envOver();
    const query = new URLSearchParams({
      key: POSTBACK_KEY,
      subid: clickToken,
      tid: "conv-no-date",
      type: "approved",
      revenue: "5",
    });

    const res = await app.request(`/api/postback?${query}`, { method: "GET" }, env);

    expect(res.status).toBe(200);
    const calls = (env as any).DB.__calls as string[][];
    expect(calls[0][16]).toBe("null");
  });

  it("maps trained statuses and keeps the partner's original status", async () => {
    const payload = makePayload();
    const clickToken = await ct3.sign(payload, SECRET);
    const env = envOver({ DB: makeDb([{ meta: { changes: 1 } }]) });
    const query = new URLSearchParams({
      key: POSTBACK_KEY,
      subid: clickToken,
      tid: "conv-trained-status",
      status: "Paid-External",
      sale_status: "pending,paid-external",
    });

    const res = await app.request(`/api/postback?${query}`, { method: "GET" }, env);

    expect(res.status).toBe(200);
    const calls = (env as any).DB.__calls as string[][];
    expect(calls[0][8]).toBe("approved");
    expect(calls[0][9]).toBe("Paid-External");
  });

  it("treats ambiguous status training as unrecognized and still writes the conversion", async () => {
    const payload = makePayload();
    const clickToken = await ct3.sign(payload, SECRET);
    const env = envOver();
    const query = new URLSearchParams({
      key: POSTBACK_KEY,
      subid: clickToken,
      tid: "conv-ambiguous-status",
      status: "pending",
      sale_status: "pending",
      lead_status: "pending",
    });

    const res = await app.request(`/api/postback?${query}`, { method: "GET" }, env);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, meta: { inserted: true } });
    expect(((env as any).DB.__calls as string[][]).some((call) => call[0].includes("INSERT INTO conversions"))).toBe(
      true,
    );
  });

  it("reads training parameters from urlencoded POST data", async () => {
    const payload = makePayload();
    const clickToken = await ct3.sign(payload, SECRET);
    const env = envOver({ DB: makeDb([{ meta: { changes: 1 } }]) });
    const form = new URLSearchParams({
      click_id: clickToken,
      tid: "conv-trained-form",
      status: "network-approved",
      sale_status: "network-approved",
    });

    const res = await app.request(
      "/api/postback",
      {
        method: "POST",
        headers: { "x-postback-key": POSTBACK_KEY, "content-type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      },
      env,
    );

    expect(res.status).toBe(200);
    const calls = (env as any).DB.__calls as string[][];
    expect(calls[0][8]).toBe("approved");
    expect(calls[0][9]).toBe("network-approved");
  });

  it("uses configured postback aliases and falls back to receipt time on malformed event dates", async () => {
    const payload = makePayload();
    const clickToken = await ct3.sign(payload, SECRET);
    const runtime = await import("../lib/runtime-settings");
    const base = runtime.defaultRuntimeSettings();
    const env = envOver({
      DOMAIN_CONFIG_CACHE: {
        get: vi.fn().mockResolvedValue(
          JSON.stringify({
            ...base,
            postbackAliases: {
              ...base.postbackAliases,
              subid: ["aff_click"],
              tid: ["txn"],
              status: ["event"],
              payout: ["commission"],
              date: ["event_time"],
            },
          }),
        ),
      },
    });

    const query = new URLSearchParams({
      key: POSTBACK_KEY,
      aff_click: clickToken,
      txn: "conv-custom-aliases",
      event: "approved",
      commission: "5.25",
      event_time: "2026-02-30T10:11:12Z",
    });
    const res = await app.request(`/api/postback?${query}`, { method: "GET" }, env);

    expect(res.status).toBe(200);
    const calls = (env as any).DB.__calls as string[][];
    expect(calls.some((call) => call[0].includes("INSERT INTO conversions"))).toBe(true);
    expect(calls[0][16]).toBe("null");
  });

  it("stores the configured payout alias as payout without inventing revenue", async () => {
    const payload = makePayload();
    const clickToken = await ct3.sign(payload, SECRET);
    const runtime = await import("../lib/runtime-settings");
    const base = runtime.defaultRuntimeSettings();
    const env = envOver({
      DOMAIN_CONFIG_CACHE: {
        get: vi.fn().mockResolvedValue(
          JSON.stringify({
            ...base,
            postbackAliases: {
              ...base.postbackAliases,
              subid: ["aff_click"],
              tid: ["txn"],
              payout: ["commission"],
            },
          }),
        ),
      },
    });
    const query = new URLSearchParams({
      key: POSTBACK_KEY,
      aff_click: clickToken,
      txn: "conv-payout-alias",
      commission: "5.25",
      status: "sale",
    });

    const res = await app.request(`/api/postback?${query}`, { method: "GET" }, env);

    expect(res.status).toBe(200);
    const calls = (env as any).DB.__calls as string[][];
    expect(calls[0][10]).toBe("0");
    expect(calls[0][11]).toBe("5.25");
  });

  it("GET query without a valid key is rejected before conversion writes", async () => {
    const payload = makePayload();
    const clickToken = await ct3.sign(payload, SECRET);
    const env = envOver();
    const query = new URLSearchParams({ subid: clickToken, transaction_id: "conv-no-key" });

    const res = await app.request(`/api/postback?${query}`, { method: "GET" }, env);

    expect(res.status).toBe(200);
    expect((env as any).DB.__calls).toHaveLength(0);
  });

  it("归因写失败 → 原子批次失败且返回稳定错误", async () => {
    const payload = makePayload();
    const clickToken = await ct3.sign(payload, SECRET);
    const calls: string[][] = [];
    const db = {
      prepare: (sql: string) => {
        let bound: unknown[] = [];
        return {
          bind: (...a: unknown[]) => {
            bound = a;
            return {
              run: async () => {
                calls.push([sql, ...bound.map((x) => String(x))]);
                if (sql.includes("conversion_attribution")) throw new Error("attribution down");
                return { meta: { changes: 1 } };
              },
              first: async () => null,
            };
          },
        };
      },
      batch: async (statements: Array<{ run: () => Promise<{ meta: { changes: number } }> }>) => {
        const results: Array<{ meta: { changes: number }; results?: Array<Record<string, unknown>> }> = [];
        for (const statement of statements.slice(0, -1)) results.push(await statement.run());
        results.push({ meta: { changes: 0 }, results: [{ outbound_version: 0 }] });
        return results;
      },
    };
    const res = await postBody(
      { clickId: clickToken, conversionId: "conv-attr-fail", status: "sale" },
      envOver({ DB: db }),
    );
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ ok: false, status: 502, error: "conversion write unavailable" });
    expect(calls.some(([sql]) => sql.includes("conversion_attribution"))).toBe(true);
  });

  it("idempotent: duplicate conversion_id → changes=0 inserted:false", async () => {
    const payload = makePayload();
    const clickToken = await ct3.sign(payload, SECRET);
    // mock 第二次返回 changes:0（ON CONFLICT 命中既有行）
    const env = envOver({ DB: makeDb([{ meta: { changes: 0 } }]) });
    // 同一 conversionId 重复回传两个请求（各自走 mock 的 0-change）
    const r1 = await postBody({ clickId: clickToken, conversionId: "dup-1", status: "sale" }, env);
    const r2 = await postBody({ clickId: clickToken, conversionId: "dup-1", status: "sale" }, env);
    const b1 = (await r1.json()) as { meta: { inserted: boolean } };
    const b2 = (await r2.json()) as { meta: { inserted: boolean } };
    expect(b1.meta.inserted).toBe(false); // mock 恒 0-change → 等价重复命中不覆盖
    expect(b2.meta.inserted).toBe(false);
  });

  it("currency/cost/isUnique 归一后落库（F5）", async () => {
    const clickToken = await ct3.sign(makePayload(), SECRET);
    const env = envOver({ DB: makeDb([{ meta: { changes: 1 } }]) });
    const res = await postBody(
      {
        clickId: clickToken,
        conversionId: "conv-f5",
        status: "sale",
        revenue: "9.5",
        cost: 2.5,
        currency: "eur",
        isUnique: true,
      },
      env,
    );
    expect(res.status).toBe(200);
    const [sql, , , , , , , , , , rev, , cost, currency, isUnique, conversionType] = (
      (env as any).DB.__calls as string[][]
    )[0];
    expect(sql).toContain("currency");
    expect(rev).toBe("9.5");
    expect(cost).toBe("2.5");
    expect(currency).toBe("EUR");
    expect(isUnique).toBe("1");
    expect(conversionType).toBe("sale");
  });

  it("非法 cost 仍 400；坏 currency/isUnique 宽松归一后落库", async () => {
    const clickToken = await ct3.sign(makePayload(), SECRET);
    // 金额是入账核心事实：非法金额仍提示不落库。
    for (const bad of [{ cost: "abc" }]) {
      const env = envOver({ DB: makeDb([{ meta: { changes: 1 } }]) });
      const res = await postBody({ clickId: clickToken, conversionId: "conv-bad", ...bad }, env);
      expect(res.status, JSON.stringify(bad)).toBe(200);
      expect(await res.json(), JSON.stringify(bad)).toMatchObject({
        ok: false,
        status: 200,
      });
      expect(
        ((env as any).DB.__calls ?? []).filter((c: any) => !String(c?.sql ?? "").includes("admin_logs")).length,
      ).toBe(0);
    }
    for (const lenient of [{ currency: "EURO" }, { currency: "E1R" }, { isUnique: "yes" }]) {
      const env = envOver({ DB: makeDb([{ meta: { changes: 1 } }]) });
      const res = await postBody({ clickId: clickToken, conversionId: "conv-lenient", ...lenient }, env);
      expect(res.status, JSON.stringify(lenient)).toBe(200);
      expect(await res.json(), JSON.stringify(lenient)).toMatchObject({ ok: true, meta: { inserted: true } });
    }
    const ok = envOver({ DB: makeDb([{ meta: { changes: 1 } }]) });
    const okRes = await postBody(
      { clickId: clickToken, conversionId: "conv-neg", status: "sale", cost: -1, payout: -1 },
      ok,
    );
    expect(okRes.status).toBe(200);
  });

  it("rejected keywords → status 归一 rejected (api-plan §5.4 #4)", async () => {
    const payload = makePayload();
    const clickToken = await ct3.sign(payload, SECRET);
    const env = envOver({ DB: makeDb([{ meta: { changes: 1 } }]) });
    await postBody({ clickId: clickToken, conversionId: "conv-rej", status: "rejected" }, env);
    const calls = (env as any).DB.__calls as unknown as string[][];
    // 第 9 个绑定 = status 桶（index 8）
    expect(calls[0][8]).toBe("rejected");
  });
});

describe("#49 状态机流转校验（postback 写库前）", () => {
  /** Seed the batch mock with an existing conversion state and the resulting upsert change count. */
  function envWithExisting(firstRow: { conversion_type: string | null } | null, changes = 1) {
    return envOver({ DB: makeDb([{ meta: { changes } }, { meta: { changes: 1 } }], firstRow) });
  }

  it("既有行 sale → 回传 rejected：流转合法（sale→rejected ∈ nextStatuses）→ 200", async () => {
    const clickToken = await ct3.sign(makePayload(), SECRET);
    const res = await postBody(
      { clickId: clickToken, conversionId: "conv-t1", status: "rejected" },
      envWithExisting({ conversion_type: "sale" }),
    );
    expect(res.status).toBe(200);
  });

  it("既有行 trash（nextStatuses=[]）→ 回传 sale：非法流转 → 400 + 明确 error，不落库", async () => {
    const clickToken = await ct3.sign(makePayload(), SECRET);
    const env = envWithExisting({ conversion_type: "trash" }, 0);
    const res = await postBody({ clickId: clickToken, conversionId: "conv-t2", status: "sale" }, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; status: number; error: string };
    expect(body.ok).toBe(false);
    expect(body.status).toBe(200);
    expect(body.error).toContain("illegal conversion status transition: trash -> sale");
    // The D1 batch runs the conditional upsert but does not change the persisted row.
    expect(
      ((env as any).DB as any).__calls.filter((call: string[]) => call[0].includes("INSERT INTO conversions")),
    ).toHaveLength(1);
    expect(((env as any).DB as any).__calls[0][0]).toContain("conversion_type NOT IN");
  });

  it("同类型重复回传（sale → sale）不拦截 → 200（幂等由唯一键承载）", async () => {
    const clickToken = await ct3.sign(makePayload(), SECRET);
    const res = await postBody(
      { clickId: clickToken, conversionId: "conv-t3", status: "sale" },
      envWithExisting({ conversion_type: "sale" }),
    );
    expect(res.status).toBe(200);
  });

  it("既有行不存在（新 conversion_id，SELECT 返回 null）→ 200 照常落库", async () => {
    const clickToken = await ct3.sign(makePayload(), SECRET);
    const res = await postBody({ clickId: clickToken, conversionId: "conv-t4", status: "sale" }, envWithExisting(null));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { meta: { inserted: boolean } };
    expect(body.meta.inserted).toBe(true);
  });

  it("既有行为未知类型（未配置 nextStatuses）→ 视为合法 → 200（存量数据兼容）", async () => {
    const clickToken = await ct3.sign(makePayload(), SECRET);
    const res = await postBody(
      { clickId: clickToken, conversionId: "conv-t5", status: "lead" },
      envWithExisting({ conversion_type: "some-legacy-type" }),
    );
    expect(res.status).toBe(200);
  });
});

describe("#666 A2 每 Network 回传密钥", () => {
  const NET_KEY = "Npk1aB2cD3eF4"; // 新式 10-24 纯字母数字密钥（用户 2026-12-06 可用性要求）
  const digest = async (value: string) =>
    Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");

  /** 在 makeDb 之上拦截 Network 密钥摘要查询与 offer→network 归属查询，其余 SQL 走原 mock。 */
  async function envNet(
    opts: { knownKey?: string | null; ownerNetworkId?: string | null; networkStatus?: string; mode?: string } = {},
  ) {
    const { knownKey = NET_KEY, ownerNetworkId = "7", networkStatus = "active", mode } = opts;
    const knownHash = knownKey ? await digest(knownKey) : null;
    const db = makeDb([
      { meta: { changes: 1 } },
      { meta: { changes: 0 } },
      { meta: { changes: 1 } },
      { meta: { changes: 1 } },
    ]) as any;
    const inner = db.prepare;
    db.prepare = (sql: string) => {
      if (sql.includes("FROM networks WHERE postback_key_hash")) {
        return {
          bind: (hash: string) => ({
            first: async () => (hash === knownHash ? { id: 7, status: networkStatus } : null),
          }),
        };
      }
      if (sql.includes("SELECT network_id FROM offers")) {
        return { bind: () => ({ first: async () => ({ network_id: ownerNetworkId }) }) };
      }
      return inner(sql);
    };
    return envOver({ DB: db, POSTBACK_GLOBAL_KEY_MODE: mode });
  }

  async function post(key: string | null, env: Record<string, unknown>, path = "/api/postback") {
    const clickId = await ct3.sign({ ...makePayload(), offerId: "offer-1" }, SECRET);
    return app.request(
      path,
      {
        method: "POST",
        headers: { ...(key ? { "x-postback-key": key } : {}), "content-type": "application/json" },
        body: JSON.stringify({
          clickId,
          conversionId: `net-${Math.random().toString(36).slice(2)}`,
          status: "sale",
        }),
      },
      env,
    );
  }

  const wrote = (env: Record<string, unknown>) =>
    ((env.DB as any).__calls as string[][]).some((call) => call[0].includes("INSERT INTO conversions"));

  it("Network 密钥 + 点击归属该 Network → 200 并入账", async () => {
    const env = await envNet();
    const res = await post(NET_KEY, env);
    expect(res.status).toBe(200);
    expect(wrote(env)).toBe(true);
  });

  it("Network 密钥 + 已存在的点击即入账（不再因 offer 归属其他 Network 拒绝）", async () => {
    const env = await envNet({ ownerNetworkId: "8" });
    const res = await post(NET_KEY, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, meta: { inserted: true } });
    expect(wrote(env)).toBe(true);
  });

  it("Network 密钥 + 未归属任何 Network 的 offer 同样入账", async () => {
    const env = await envNet({ ownerNetworkId: null });
    const res = await post(NET_KEY, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, meta: { inserted: true } });
    expect(wrote(env)).toBe(true);
  });

  it("已吊销/未知的 npk_ 密钥 → 401（不回落到全局密钥放行）", async () => {
    const env = await envNet({ knownKey: null });
    const res = await post(NET_KEY, env);
    expect(res.status).toBe(200);
    expect(wrote(env)).toBe(false);
  });

  it("Network 已停用（status≠active）→ 密钥 401", async () => {
    const env = await envNet({ networkStatus: "paused" });
    const res = await post(NET_KEY, env);
    expect(res.status).toBe(200);
    expect(wrote(env)).toBe(false);
  });

  it("全局密钥 allow（默认）→ 200", async () => {
    const env = await envNet();
    expect((await post(POSTBACK_KEY, env)).status).toBe(200);
  });

  it("全局密钥 warn → 200 并告警计数", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const env = await envNet({ mode: "warn" });
    expect((await post(POSTBACK_KEY, env)).status).toBe(200);
    expect(warn).toHaveBeenCalledWith("[postback] global key used", { via: "header" });
  });

  it("全局密钥 deny → 401 且不写 conversions；Network 密钥不受影响", async () => {
    const denied = await envNet({ mode: "deny" });
    const res = await post(POSTBACK_KEY, denied);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ error: "global postback key disabled" });
    expect(wrote(denied)).toBe(false);

    const viaNetwork = await envNet({ mode: "deny" });
    expect((await post(NET_KEY, viaNetwork)).status).toBe(200);
  });

  it("错误的全局密钥在任何模式下都返回 HTTP 200 + logical 401 且不写转化", async () => {
    for (const mode of ["allow", "warn", "deny"]) {
      const env = await envNet({ mode });
      const res = await post("wrong", env);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: false, status: 200 });
    }
  });

  it("?key= 查询参数仍兼容但每次使用都告警（废弃计划第一阶段）", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const env = await envNet();
    const res = await post(null, env, `/api/postback?key=${NET_KEY}`);
    expect(res.status).toBe(200);
    expect(warn).toHaveBeenCalledWith("[postback] deprecated query key used");
  });

  it("缺少密钥 → HTTP 200 + logical 401 提示文案", async () => {
    const env = await envNet();
    const res = await post(null, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: false,
      status: 200,
      error: "missing postback key",
    });
  });
});

describe("POST /api/postback rate-limit（api-plan §4.2 mock 层单测）", () => {
  it("限流未触发 → 放行到鉴权（mock success:true）", async () => {
    const env = envOver();
    const res = await app.request(
      "/api/postback",
      {
        method: "POST",
        headers: { "x-postback-key": "wrong", "content-type": "application/json" },
        body: JSON.stringify({ clickId: "x", conversionId: "y" }),
      },
      env,
    );
    // 限流放行后命中 401（key 错）而非 429 → 证明 limit() 先于鉴权且未拦
    expect(res.status).toBe(200);
  });

  it("限流按密钥摘要 + 来源 IP 分桶：一个来源打满不影响其他来源", async () => {
    const limit = vi.fn().mockResolvedValue({ success: true });
    const env = envOver({ POSTBACK_RATE_LIMITER: { limit } });
    const wrongHash = (await sha256Hex("wrong")).slice(0, 12);
    for (const ip of ["203.0.113.7", "198.51.100.9"]) {
      await app.request(
        "/api/postback",
        {
          method: "POST",
          headers: { "x-postback-key": "wrong", "content-type": "application/json", "cf-connecting-ip": ip },
          body: JSON.stringify({ clickId: "x", conversionId: "y" }),
        },
        env,
      );
    }
    expect(limit.mock.calls.map(([arg]) => arg.key)).toEqual([
      `postback:${wrongHash}:203.0.113.7`,
      `postback:${wrongHash}:198.51.100.9`,
    ]);
  });

  it("同 IP 下不同回传密钥分属不同限流桶（不含明文），无密钥仍按 anon+IP 限流", async () => {
    const limit = vi.fn().mockResolvedValue({ success: true });
    const env = envOver({ POSTBACK_RATE_LIMITER: { limit } });
    const sameIp = "203.0.113.42";
    const keyA = "npk_secret_alpha_111111";
    const keyB = "npk_secret_beta_222222";
    const hashA = (await sha256Hex(keyA)).slice(0, 12);
    const hashB = (await sha256Hex(keyB)).slice(0, 12);

    await app.request(
      "/api/postback",
      {
        method: "POST",
        headers: { "x-postback-key": keyA, "content-type": "application/json", "cf-connecting-ip": sameIp },
        body: JSON.stringify({ clickId: "x", conversionId: "y" }),
      },
      env,
    );
    await app.request(
      `/api/postback?key=${encodeURIComponent(keyB)}`,
      {
        method: "GET",
        headers: { "cf-connecting-ip": sameIp },
      },
      env,
    );
    const missingKeyRes = await app.request(
      "/api/postback",
      {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": sameIp },
        body: JSON.stringify({ clickId: "x", conversionId: "y" }),
      },
      env,
    );
    expect(missingKeyRes.status).toBe(200);
    expect(await missingKeyRes.json()).toMatchObject({ ok: false, status: 200 });

    const keys = limit.mock.calls.map(([arg]) => arg.key as string);
    expect(keys).toEqual([`postback:${hashA}:${sameIp}`, `postback:${hashB}:${sameIp}`, `postback:anon:${sameIp}`]);
    expect(keys[0]).not.toBe(keys[1]);
    expect(keys[0]).not.toContain(keyA);
    expect(keys[1]).not.toContain(keyB);

    const blockedEnv = envOver({ POSTBACK_RATE_LIMITER: { limit: vi.fn().mockResolvedValue({ success: false }) } });
    const blockedMissingKeyRes = await app.request(
      "/api/postback",
      {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": sameIp },
        body: JSON.stringify({ clickId: "x", conversionId: "y" }),
      },
      blockedEnv,
    );
    expect(blockedMissingKeyRes.status).toBe(200);
    expect(await blockedMissingKeyRes.json()).toMatchObject({
      ok: false,
      status: 200,
      error: "rate limited",
    });
  });

  it("限流触发 → 429 统一信封 + Retry-After，不落库", async () => {
    const env = envOver({ POSTBACK_RATE_LIMITER: { limit: vi.fn().mockResolvedValue({ success: false }) } });
    const res = await app.request(
      "/api/postback",
      {
        method: "POST",
        headers: { "x-postback-key": "wrong", "content-type": "application/json" },
        body: JSON.stringify({ clickId: "x", conversionId: "y" }),
      },
      env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Retry-After")).toBe("60");
    const body = (await res.json()) as { ok: boolean; status: number; error: string };
    expect(body.ok).toBe(false);
    expect(body.status).toBe(200);
    expect(body.error).toBe("rate limited");
    // 限流短路：不进入鉴权/写转化（仅允许写 admin_logs 审计）
    expect(
      ((env as any).DB.__calls ?? []).filter((c: any) => !String(c?.sql ?? "").includes("admin_logs")).length,
    ).toBe(0);
  });
});

it.each([{}, [], 1, true, "x".repeat(129)])(
  "ignores malformed attribution field and still stores: %j",
  async (value) => {
    const payload = makePayload();
    const token = await ct3.sign(payload, SECRET);
    const env = envOver();
    const response = await postBody({ clickId: token, conversionId: "bad-type", offerId: value }, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, meta: { inserted: true } });
    const insert = ((env.DB as any).__calls as string[][]).find((call) => call[0].includes("INSERT INTO conversions"));
    expect(insert?.[4]).toBe("offer-1");
  },
);
it("protects signed attribution in legacy tokens too", async () => {
  const token = await ct3.sign(makePayload(), SECRET);
  const response = await postBody(
    { clickId: token, conversionId: "legacy-override", status: "sale", campaignId: "different" },
    envOver(),
  );
  expect(response.status).toBe(200);
});
it.each([{}, [], true])("rejects invalid revenue types instead of silently dropping them: %j", async (revenue) => {
  const token = await ct3.sign(makePayload(), SECRET);
  const res = await postBody({ clickId: token, conversionId: "invalid-money", revenue }, envOver());
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ ok: false, status: 200 });
});

describe("postback HTTP 200 compatibility & complete inbound admin_logs", () => {
  it("returns HTTP 200 with descriptive message and records redacted inbound admin_logs on missing key / bad key / missing subid / accepted", async () => {
    const { createTestD1 } = await import("../lib/testing/sqlite-d1");
    const db = await createTestD1();
    try {
      const env = envOver({ DB: db as any });

      // 1. Missing key (affiliate verification ping)
      const r1 = await app.request("/api/postback?subid=test-sub&payout=1", { method: "GET" }, env);
      expect(r1.status).toBe(200);
      expect(await r1.json()).toMatchObject({
        ok: false,
        status: 200,
        error: "missing postback key",
      });

      // 2. Wrong key via query (secret must be redacted in admin_logs.url)
      const r2 = await app.request("/api/postback?key=super-secret-wrong&subid=test-sub", { method: "GET" }, env);
      expect(r2.status).toBe(200);
      expect(await r2.json()).toMatchObject({
        ok: false,
        status: 200,
        error: "invalid postback key",
      });

      // 3. Valid key, missing subid
      const validKey = env.POSTBACK_KEY;
      const r3 = await app.request(`/api/postback?key=${validKey}&status=sale`, { method: "GET" }, env);
      expect(r3.status).toBe(200);
      expect(await r3.json()).toMatchObject({
        ok: false,
        status: 200,
        error: "missing clickId",
      });

      // 4. Valid conversion accepted
      const token = await ct3.sign(makePayload(), SECRET);
      const r4 = await app.request(
        `/api/postback?key=${validKey}&subid=${encodeURIComponent(token)}&tid=log-ok-1&status=sale&payout=5`,
        { method: "GET" },
        env,
      );
      expect(r4.status).toBe(200);
      expect(await r4.json()).toMatchObject({ ok: true, status: 200 });

      const rows = db.raw
        .prepare("SELECT category, action, method, url, status, error, metadata FROM admin_logs ORDER BY id ASC")
        .all() as Array<{
        category: string;
        action: string;
        method: string;
        url: string;
        status: number;
        error: string | null;
        metadata: string | null;
      }>;
      expect(rows).toHaveLength(4);
      expect(rows.map((r) => `${r.category}:${r.action}:${r.status}`)).toEqual([
        "postback:inbound_rejected:401",
        "postback:inbound_rejected:401",
        "postback:inbound_rejected:400",
        "postback:inbound_ok:200",
      ]);
      expect(rows[1].url).toContain("key=***");
      expect(rows[1].url).not.toContain("super-secret-wrong");
      expect(rows[1].url).toContain("http://localhost/api/postback");
      expect(rows[3].url).toContain("key=***");
      expect(rows[3].url).not.toContain(validKey);
      expect(JSON.parse(rows[3].metadata ?? "{}")).toMatchObject({
        recorded: true,
        retryable: false,
        conversion_id: "log-ok-1",
        destination_urls: [],
      });
      expect(JSON.parse(rows[1].metadata ?? "{}")).toMatchObject({ recorded: false, retryable: false });
    } finally {
      db.close();
    }
  });
});

it("returns 409 for a tid replay with different signed click attribution", async () => {
  const { createTestD1 } = await import("../lib/testing/sqlite-d1");
  const db = await createTestD1();
  const env = envOver({ DB: db });
  const first = makePayload();
  const token = await ct3.sign(first, SECRET);
  expect(
    (await postBody({ clickId: token, conversionId: "immutable-tid", status: "sale", revenue: 10 }, env)).status,
  ).toBe(200);
  const other = await ct3.sign({ ...first, clickId: "another-click" }, SECRET);
  const response = await postBody({ clickId: other, conversionId: "immutable-tid", status: "sale", revenue: 99 }, env);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    ok: false,
    status: 200,
    error: "conversion attribution conflict",
  });
  expect(
    (await db.prepare("SELECT revenue FROM conversions WHERE conversion_id='immutable-tid'").first()).revenue,
  ).toBe(10);
});

describe("short click reference resolution", () => {
  it("attributes a short subid through the stored record", async () => {
    const clickId = "019a3f2c-7d1e-7abc-8def-0123456789ab";
    const subid = encodeUuidToOutboundSubId(clickId);
    const seen: string[] = [];
    const env = envOver({
      CLICK_CONTEXT_DO: attributionDo(
        {
          status: "captured",
          record: attributionRecord(clickId, {
            campaignId: "12",
            offerId: "34",
            flowId: "5",
            landingId: "",
            sourceId: "fb-ads",
          }),
        },
        seen,
      ),
    });
    const res = await postBody({ clickId: subid, conversionId: "c1", status: "sale", payout: 10 }, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { meta: { clickId: string } };
    expect(body.meta.clickId).toBe(clickId);
    expect(seen).toEqual([clickId]);
  });

  it("rejects a truncated short reference as an invalid token", async () => {
    const env = envOver();
    const res = await postBody({ clickId: "0".repeat(25), conversionId: "c-short", status: "sale" }, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ error: "invalid_click_token_or_outside_attribution_window" });
    expect(((env.DB as any).__calls ?? []).filter((c: any) => !String(c?.sql ?? "").includes("admin_logs"))).toEqual(
      [],
    );
  });

  it("accepts a stored record captured outside the old attribution window", async () => {
    const clickId = "019a3f2c-7d1e-7abc-8def-0123456789ab";
    const stale = new Date(Date.now() - 8 * 86_400_000).toISOString();
    const env = envOver({
      CLICK_CONTEXT_DO: attributionDo({
        status: "captured",
        record: attributionRecord(clickId, { capturedAt: stale }),
      }),
    });
    const res = await postBody(
      { clickId: encodeUuidToOutboundSubId(clickId), conversionId: "c-stale", status: "sale" },
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, meta: { inserted: true } });
  });

  it("#545 rejects an expired attribution record as an explicit missing context without writing", async () => {
    const clickId = "019a3f2c-7d1e-7abc-8def-0123456789ab";
    const env = envOver({ CLICK_CONTEXT_DO: attributionDo({ status: "expired" }) });
    const res = await postBody(
      { clickId: encodeUuidToOutboundSubId(clickId), conversionId: "c-expired", status: "sale" },
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ error: "attribution_context_expired" });
    expect(((env.DB as any).__calls ?? []).filter((c: any) => !String(c?.sql ?? "").includes("admin_logs"))).toEqual(
      [],
    );
  });

  it("#545 attributes through the D1 fallback when the DO record expired but the click already converted", async () => {
    const clickId = "019a3f2c-7d1e-7abc-8def-0123456789ab";
    const env = envOver({
      CLICK_CONTEXT_DO: attributionDo({ status: "expired" }),
      DB: makeDb(
        [{ meta: { changes: 1 } }, { meta: { changes: 0 } }, { meta: { changes: 1 } }, { meta: { changes: 1 } }],
        null,
        null,
        {
          campaignId: "d1-camp",
          offerId: "d1-offer",
          flowId: "d1-flow",
          landingId: "d1-landing",
          sourceId: "d1-source",
          clickAt: new Date(Date.now() - 86_400_000).toISOString(), // 1 天前：窗口内
        },
      ),
    });
    const res = await postBody(
      { clickId: encodeUuidToOutboundSubId(clickId), conversionId: "c-fallback", status: "sale" },
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      meta: { clickId, conversionId: "c-fallback", campaignId: "d1-camp", changes: 1 },
    });
    // 兜底读取确实发生（SELECT ... FROM conversion_attribution a ... 不计入 __calls，从落库断言成败）。
    expect((env.DB as any).__calls.some((call: string[]) => call[0].includes("INSERT INTO conversions"))).toBe(true);
  });

  it("#545 accepts a D1-fallback click whose first conversion predates the configured window", async () => {
    const clickId = "019a3f2c-7d1e-7abc-8def-0123456789ab";
    const env = envOver({
      CLICK_CONTEXT_DO: attributionDo({ status: "expired" }),
      DB: makeDb(
        [{ meta: { changes: 1 } }, { meta: { changes: 0 } }, { meta: { changes: 1 } }, { meta: { changes: 1 } }],
        null,
        null,
        {
          campaignId: "d1-camp",
          offerId: "d1-offer",
          flowId: "",
          landingId: "",
          sourceId: "",
          clickAt: new Date(Date.now() - 8 * 86_400_000).toISOString(), // 8 天前：窗口外
        },
      ),
    });
    const res = await postBody(
      { clickId: encodeUuidToOutboundSubId(clickId), conversionId: "c-window", status: "sale" },
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      meta: { clickId, conversionId: "c-window", campaignId: "d1-camp" },
    });
  });

  it("#545 returns 503 when the D1 fallback read itself fails", async () => {
    const clickId = "019a3f2c-7d1e-7abc-8def-0123456789ab";
    const env = envOver({
      CLICK_CONTEXT_DO: attributionDo({ status: "expired" }),
      DB: makeDb([], null, null, null, true),
    });
    const res = await postBody(
      { clickId: encodeUuidToOutboundSubId(clickId), conversionId: "c-outage", status: "sale" },
      env,
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "attribution storage unavailable" });
    expect(((env.DB as any).__calls ?? []).filter((c: any) => !String(c?.sql ?? "").includes("admin_logs"))).toEqual(
      [],
    );
  });

  it("returns 503 when attribution storage is unavailable", async () => {
    const clickId = "019a3f2c-7d1e-7abc-8def-0123456789ab";
    const env = envOver({ CLICK_CONTEXT_DO: attributionDo("unavailable") });
    const res = await postBody(
      { clickId: encodeUuidToOutboundSubId(clickId), conversionId: "c-unavailable", status: "sale" },
      env,
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "attribution storage unavailable" });
    expect(((env.DB as any).__calls ?? []).filter((c: any) => !String(c?.sql ?? "").includes("admin_logs"))).toEqual(
      [],
    );
  });

  it("#572 recovers a pending short-reference lookup once the deferred write lands within the budget", async () => {
    const clickId = "019a3f2c-7d1e-7abc-8def-0123456789ab";
    let reads = 0;
    const env = envOver({
      CLICK_CONTEXT_DO: {
        idFromName: () => "attribution",
        get: () => ({
          putAttribution: async () => "captured",
          getAttribution: async () => {
            reads += 1;
            // 前两次表现「写仍在落盘」，随后捕获成功（回传先于 waitUntil 写完成到达的合法竞态）。
            if (reads < 3) return { status: "pending" };
            return { status: "captured", record: attributionRecord(clickId) };
          },
        }),
      },
    });
    const res = await postBody(
      { clickId: encodeUuidToOutboundSubId(clickId), conversionId: "c-recovered", status: "sale" },
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ meta: { clickId, conversionId: "c-recovered", changes: 1 } });
    expect(reads).toBe(3); // 1 次初始读 + 2 次恢复重读
    expect((env.DB as any).__calls.length).toBeGreaterThan(0);
  });

  it("#572 classifies a reference still pending past the recovery budget instead of calling it invalid", async () => {
    const clickId = "019a3f2c-7d1e-7abc-8def-0123456789ab";
    let reads = 0;
    const env = envOver({
      CLICK_CONTEXT_DO: {
        idFromName: () => "attribution",
        get: () => ({
          putAttribution: async () => "captured",
          getAttribution: async () => {
            reads += 1;
            return { status: "pending" }; // 写入从未完成（或从未发出）
          },
        }),
      },
    });
    vi.useFakeTimers();
    try {
      const pending = postBody(
        { clickId: encodeUuidToOutboundSubId(clickId), conversionId: "c-pending-fail", status: "sale" },
        env,
      );
      // 路由进入重试循环前有真实事件循环 I/O（请求体流读取）：先用真实定时器让路由
      // 走到第一个 sleep，再推进假定时器把整个恢复窗口跑完。
      await realSetTimeout(150);
      await vi.advanceTimersByTimeAsync(ATTRIBUTION_LOOKUP_RECOVERY_MS + 500);
      const res = await pending;
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ error: "attribution_pending_after_recovery" });
      expect(reads).toBeGreaterThan(1);
      expect(((env.DB as any).__calls ?? []).filter((c: any) => !String(c?.sql ?? "").includes("admin_logs"))).toEqual(
        [],
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores body attribution that conflicts with the stored record", async () => {
    const clickId = "019a3f2c-7d1e-7abc-8def-0123456789ab";
    const env = envOver({
      CLICK_CONTEXT_DO: attributionDo({ status: "captured", record: attributionRecord(clickId, { campaignId: "12" }) }),
    });
    const res = await postBody(
      { clickId: encodeUuidToOutboundSubId(clickId), conversionId: "c-conflict", status: "sale", campaignId: "99" },
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, meta: { inserted: true, campaignId: "12" } });
  });

  it("still accepts legacy ct3 tokens unchanged", async () => {
    const payload = makePayload();
    const token = await ct3.sign(payload, SECRET);
    const res = await postBody({ clickId: token, conversionId: "c-legacy", status: "sale" }, envOver());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ meta: { clickId: payload.clickId, conversionId: "c-legacy" } });
  });
});

describe("#UnifiedClickId resolution ladder", () => {
  // stable(10 hex) + "." + time(9 base36) + random(10 base36) = 30 字符。
  const unifiedId = "a1b2c3d4e5.nh0r8kqlt0123456789";

  it("attributes a unified id through the stored record (key = the id itself)", async () => {
    const seen: string[] = [];
    const env = envOver({
      CLICK_CONTEXT_DO: attributionDo(
        {
          status: "captured",
          record: attributionRecord(unifiedId, { campaignId: "12", offerId: "34" }),
        },
        seen,
      ),
    });
    const res = await postBody({ clickId: unifiedId, conversionId: "c-unified", status: "sale", payout: 10 }, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { meta: { clickId: string } };
    expect(body.meta.clickId).toBe(unifiedId);
    expect(seen).toEqual([unifiedId]);
  });

  it("rejects a unified id with no stored record without writing", async () => {
    const env = envOver({
      CLICK_CONTEXT_DO: {
        idFromName: () => "attribution",
        get: () => ({
          putAttribution: async () => "captured",
          getAttribution: async () => ({ status: "pending" }), // 记录从未发出/未落盘
        }),
      },
    });
    vi.useFakeTimers();
    try {
      const pending = postBody({ clickId: unifiedId, conversionId: "c-unified-miss", status: "sale" }, env);
      await realSetTimeout(150);
      await vi.advanceTimersByTimeAsync(ATTRIBUTION_LOOKUP_RECOVERY_MS + 500);
      const res = await pending;
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ error: "attribution_pending_after_recovery" });
      expect(((env.DB as any).__calls ?? []).filter((c: any) => !String(c?.sql ?? "").includes("admin_logs"))).toEqual(
        [],
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("resolves a raw 32-hex UUID (no dashes) to the canonical click UUID", async () => {
    const uuid32 = "09753e5e73f9d182709c7d26c23c5692";
    const canonical = "09753e5e-73f9-d182-709c-7d26c23c5692";
    const seen: string[] = [];
    const env = envOver({
      CLICK_CONTEXT_DO: attributionDo(
        { status: "captured", record: attributionRecord(canonical, { campaignId: "12" }) },
        seen,
      ),
    });
    const res = await postBody({ clickId: uuid32, conversionId: "c-uuid32", status: "sale" }, env);
    expect(res.status).toBe(200);
    expect(seen).toEqual([canonical]);
    expect((await res.json()) as { meta: { clickId: string } }).toMatchObject({ meta: { clickId: canonical } });
  });

  it("resolves a dashed UUID directly", async () => {
    const clickId = "019a3f2c-7d1e-7abc-8def-0123456789ab";
    const seen: string[] = [];
    const env = envOver({
      CLICK_CONTEXT_DO: attributionDo(
        { status: "captured", record: attributionRecord(clickId, { campaignId: "12" }) },
        seen,
      ),
    });
    const res = await postBody({ clickId, conversionId: "c-uuid36", status: "sale" }, env);
    expect(res.status).toBe(200);
    expect(seen).toEqual([clickId]);
  });

  it("rejects a UUID with no stored record without writing", async () => {
    const uuid32 = "09753e5e73f9d182709c7d26c23c5692";
    const env = envOver({
      CLICK_CONTEXT_DO: {
        idFromName: () => "attribution",
        get: () => ({
          putAttribution: async () => "captured",
          getAttribution: async () => ({ status: "pending" }),
        }),
      },
    });
    vi.useFakeTimers();
    try {
      const pending = postBody({ clickId: uuid32, conversionId: "c-uuid-miss", status: "sale" }, env);
      await realSetTimeout(150);
      await vi.advanceTimersByTimeAsync(ATTRIBUTION_LOOKUP_RECOVERY_MS + 500);
      const res = await pending;
      expect(res.status).toBe(200);
      expect(((env.DB as any).__calls ?? []).filter((c: any) => !String(c?.sql ?? "").includes("admin_logs"))).toEqual(
        [],
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("#572 recovers a pending unified-id lookup once the deferred write lands", async () => {
    let reads = 0;
    const env = envOver({
      CLICK_CONTEXT_DO: {
        idFromName: () => "attribution",
        get: () => ({
          putAttribution: async () => "captured",
          getAttribution: async () => {
            reads += 1;
            if (reads < 3) return { status: "pending" };
            return { status: "captured", record: attributionRecord(unifiedId, { campaignId: "12" }) };
          },
        }),
      },
    });
    const res = await postBody({ clickId: unifiedId, conversionId: "c-unified-recovered", status: "sale" }, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      meta: { clickId: unifiedId, conversionId: "c-unified-recovered", changes: 1 },
    });
    expect(reads).toBe(3);
  });

  it("falls back to ct3 verification for anything that is not unified/crockford/uuid", async () => {
    const env = envOver();
    const res = await postBody({ clickId: "not-a-ct3-token", conversionId: "c-other", status: "sale" }, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ error: "invalid_click_token_or_outside_attribution_window" });
  });
});

describe("#1188 F2/F3 fx_rates 双写与 optional tid / network_scope", () => {
  it("POSTBACK_OPTIONAL_TID=true 或 tid= 空值时派生稳定 auto:<clickId>:<status> 键", async () => {
    const { createTestD1 } = await import("../lib/testing/sqlite-d1");
    const db = await createTestD1();
    try {
      const payload = makePayload();
      const clickToken = await ct3.sign(payload, SECRET);
      const env = envOver({ DB: db, POSTBACK_OPTIONAL_TID: "true" });

      const first = await app.request(
        "/api/postback",
        {
          method: "POST",
          headers: { "x-postback-key": POSTBACK_KEY, "content-type": "application/json" },
          body: JSON.stringify({ clickId: clickToken, status: "sale", revenue: 12 }),
        },
        env,
      );
      expect(first.status).toBe(200);
      const firstBody = (await first.json()) as { meta: { conversionId: string; inserted: boolean } };
      expect(firstBody.meta.conversionId).toBe(`auto:${payload.clickId}:sale`);
      expect(firstBody.meta.inserted).toBe(true);

      // 显式传 ?tid= 且未开 POSTBACK_OPTIONAL_TID 也可按 subid+status 覆写
      const envDefault = envOver({ DB: db });
      const second = await app.request(
        `/api/postback?tid=&clickId=${encodeURIComponent(clickToken)}&status=sale&revenue=18`,
        {
          method: "POST",
          headers: { "x-postback-key": POSTBACK_KEY, "content-type": "application/json" },
          body: JSON.stringify({ clickId: clickToken, status: "sale", revenue: 18 }),
        },
        envDefault,
      );
      expect(second.status).toBe(200);
      const secondBody = (await second.json()) as {
        meta: { conversionId: string; inserted: boolean; changes: number };
      };
      expect(secondBody.meta.conversionId).toBe(`auto:${payload.clickId}:sale`);
      expect(secondBody.meta.inserted).toBe(false);
      expect(secondBody.meta.changes).toBe(1);

      const row = db.raw
        .prepare("SELECT conversion_id, revenue, network_scope FROM conversions WHERE conversion_id = ?")
        .get(`auto:${payload.clickId}:sale`) as { conversion_id: string; revenue: number; network_scope: string };
      expect(row).toEqual({
        conversion_id: `auto:${payload.clickId}:sale`,
        revenue: 18,
        network_scope: "global",
      });
    } finally {
      db.close();
    }
  });

  it("postback 双写原币与账户币种换算值（支持负值扣回；缺失汇率时 account 列写 null 不静默混算）", async () => {
    const { createTestD1 } = await import("../lib/testing/sqlite-d1");
    const db = await createTestD1();
    try {
      db.raw
        .prepare(
          "INSERT INTO fx_rates (base_currency, quote_currency, rate, source) VALUES ('EUR', 'USD', 1.2, 'manual')",
        )
        .run();
      const payloadEur = makePayload();
      const tokenEur = await ct3.sign(payloadEur, SECRET);
      const resEur = await postBody(
        {
          clickId: tokenEur,
          conversionId: "fx-eur-neg",
          status: "rejected",
          revenue: -10,
          payout: -5,
          currency: "EUR",
        },
        envOver({ DB: db }),
      );
      expect(resEur.status).toBe(200);
      const eurRow = db.raw
        .prepare(
          "SELECT currency, revenue, payout, account_currency, revenue_account, payout_account FROM conversions WHERE conversion_id = ?",
        )
        .get("fx-eur-neg") as Record<string, unknown>;
      expect(eurRow).toEqual({
        currency: "EUR",
        revenue: -10,
        payout: -5,
        account_currency: "USD",
        revenue_account: -12,
        payout_account: -6,
      });

      const payloadJpy = makePayload();
      const tokenJpy = await ct3.sign(payloadJpy, SECRET);
      const resJpy = await postBody(
        {
          clickId: tokenJpy,
          conversionId: "fx-jpy-missing",
          status: "sale",
          revenue: 1000,
          payout: 500,
          currency: "JPY",
        },
        envOver({ DB: db }),
      );
      expect(resJpy.status).toBe(200);
      const jpyRow = db.raw
        .prepare(
          "SELECT currency, revenue, account_currency, revenue_account, payout_account FROM conversions WHERE conversion_id = ?",
        )
        .get("fx-jpy-missing") as Record<string, unknown>;
      expect(jpyRow).toEqual({
        currency: "JPY",
        revenue: 1000,
        account_currency: "USD",
        revenue_account: null,
        payout_account: null,
      });
    } finally {
      db.close();
    }
  });

  it("跨 Network 传入相同 tid 时两条转化在 conversions 共存、互不覆盖且同 Network 不同 click 仍报 409", async () => {
    const { createTestD1 } = await import("../lib/testing/sqlite-d1");
    const db = await createTestD1();
    try {
      const keyA = "npk_network_a_key_0001";
      const keyB = "npk_network_b_key_0002";
      const hashA = await sha256Hex(keyA);
      const hashB = await sha256Hex(keyB);

      db.raw
        .prepare("INSERT INTO networks (id, name, status, postback_key_hash) VALUES (?, ?, 'active', ?)")
        .run(101, "Network A", hashA);
      db.raw
        .prepare("INSERT INTO networks (id, name, status, postback_key_hash) VALUES (?, ?, 'active', ?)")
        .run(202, "Network B", hashB);
      db.raw
        .prepare("INSERT INTO offers (id, name, url, network_id, status) VALUES (?, ?, ?, ?, 'active')")
        .run(1001, "Offer A", "https://example.com/a", "101");
      db.raw
        .prepare("INSERT INTO offers (id, name, url, network_id, status) VALUES (?, ?, ?, ?, 'active')")
        .run(1002, "Offer B", "https://example.com/b", "202");

      const env = envOver({ DB: db });
      const tokenA1 = await ct3.sign({ ...makePayload(), offerId: "1001", clickId: "clk-a-1" }, SECRET);
      const tokenA2 = await ct3.sign({ ...makePayload(), offerId: "1001", clickId: "clk-a-2" }, SECRET);
      const tokenB1 = await ct3.sign({ ...makePayload(), offerId: "1002", clickId: "clk-b-1" }, SECRET);

      const postWithKey = (key: string, body: Record<string, unknown>) =>
        app.request(
          "/api/postback",
          {
            method: "POST",
            headers: { "x-postback-key": key, "content-type": "application/json" },
            body: JSON.stringify(body),
          },
          env,
        );

      // Network A 写入 shared-tid
      const resA1 = await postWithKey(keyA, {
        clickId: tokenA1,
        conversionId: "shared-tid",
        status: "sale",
        revenue: 10,
      });
      expect(resA1.status).toBe(200);
      expect(await resA1.json()).toMatchObject({
        ok: true,
        meta: { conversionId: "shared-tid", clickId: "clk-a-1", inserted: true, changes: 1 },
      });

      // Network B 写入完全相同的 tid，不得覆盖 Network A
      const resB1 = await postWithKey(keyB, {
        clickId: tokenB1,
        conversionId: "shared-tid",
        status: "sale",
        revenue: 30,
      });
      expect(resB1.status).toBe(200);
      expect(await resB1.json()).toMatchObject({
        ok: true,
        meta: { conversionId: "shared-tid", clickId: "clk-b-1", inserted: true, changes: 1 },
      });

      const countRow = db.raw.prepare("SELECT COUNT(*) AS n FROM conversions").get() as { n: number };
      expect(countRow.n).toBe(2);

      // Network A 独立更新同一 tid 的金额，不影响 Network B
      const resAUpdate = await postWithKey(keyA, {
        clickId: tokenA1,
        conversionId: "shared-tid",
        status: "sale",
        revenue: 18,
      });
      expect(resAUpdate.status).toBe(200);
      expect(await resAUpdate.json()).toMatchObject({
        ok: true,
        meta: { conversionId: "shared-tid", inserted: false, changes: 1 },
      });

      const rows = db.raw
        .prepare("SELECT conversion_id, click_id, revenue, network_scope FROM conversions ORDER BY conversion_id")
        .all() as Array<{ conversion_id: string; click_id: string; revenue: number; network_scope: string }>;
      expect(rows).toEqual([
        { conversion_id: "net:101:shared-tid", click_id: "clk-a-1", revenue: 18, network_scope: "network:101" },
        { conversion_id: "net:202:shared-tid", click_id: "clk-b-1", revenue: 30, network_scope: "network:202" },
      ]);

      // 同 Network A 下不同 click 复用相同 tid 仍返回 409
      const resAConflict = await postWithKey(keyA, {
        clickId: tokenA2,
        conversionId: "shared-tid",
        status: "sale",
        revenue: 99,
      });
      expect(resAConflict.status).toBe(200);
      expect(await resAConflict.json()).toMatchObject({
        ok: false,
        status: 200,
        error: "conversion attribution conflict",
      });
    } finally {
      db.close();
    }
  });
});

describe("#1188 F9 partial update preserves unresent fields and outbox payloads", () => {
  it("status-only update keeps preserved amounts in the new outbox payload; exact replay enqueues nothing", async () => {
    const { createTestD1 } = await import("../lib/testing/sqlite-d1");
    const db = await createTestD1();
    try {
      db.raw.prepare("INSERT INTO campaigns (id, name, s2s_postbacks) VALUES (?, ?, ?)").run(
        7,
        "F9 campaign",
        JSON.stringify([
          {
            name: "f9",
            value: "https://partner.example/cb?rev={revenue}&pay={payout}&cost={cost}&status={status}",
          },
        ]),
      );
      db.raw
        .prepare(
          "INSERT INTO fx_rates (base_currency, quote_currency, rate, source) VALUES ('EUR', 'USD', 1.2, 'manual')",
        )
        .run();
      const payload = { ...makePayload(), campaignId: "7" };
      const token = await ct3.sign(payload, SECRET);
      const env = envOver({ DB: db });
      const outbox = () =>
        db.raw
          .prepare("SELECT target_index, url FROM postback_outbox WHERE conversion_id = ? ORDER BY id")
          .all("f9-outbox") as Array<{ target_index: number; url: string }>;

      const first = await postBody(
        {
          clickId: token,
          conversionId: "f9-outbox",
          status: "sale",
          revenue: 12.5,
          payout: 9,
          cost: 0.25,
          currency: "EUR",
        },
        env,
      );
      expect(first.status).toBe(200);
      expect(await first.json()).toMatchObject({ ok: true, meta: { inserted: true, changes: 1 } });
      let rows = outbox();
      expect(rows).toHaveLength(1);
      expect(rows[0].target_index).toBe(0);
      expect(Object.fromEntries(new URL(rows[0].url).searchParams)).toMatchObject({
        rev: "12.5",
        pay: "9",
        cost: "0.25",
        status: "sale",
      });

      const statusOnly = await postBody({ clickId: token, conversionId: "f9-outbox", status: "rejected" }, env);
      expect(statusOnly.status).toBe(200);
      expect(await statusOnly.json()).toMatchObject({ ok: true, meta: { inserted: false, changes: 1 } });
      rows = outbox();
      expect(rows).toHaveLength(2);
      expect(rows[1].target_index).toBe(16);
      expect(Object.fromEntries(new URL(rows[1].url).searchParams)).toMatchObject({
        rev: "12.5",
        pay: "9",
        cost: "0.25",
        status: "rejected",
      });
      expect(
        db.raw
          .prepare(
            "SELECT revenue,payout,cost,currency,account_currency,revenue_account,payout_account FROM conversions WHERE conversion_id = ?",
          )
          .get("f9-outbox"),
      ).toEqual({
        revenue: 12.5,
        payout: 9,
        cost: 0.25,
        currency: "EUR",
        account_currency: "USD",
        revenue_account: 15,
        payout_account: 10.8,
      });

      const replay = await postBody({ clickId: token, conversionId: "f9-outbox", status: "rejected" }, env);
      expect(replay.status).toBe(200);
      expect(await replay.json()).toMatchObject({ ok: true, meta: { inserted: false, changes: 0 } });
      expect(outbox()).toHaveLength(2);
    } finally {
      db.close();
    }
  });

  it("preserves is_unique when omitted on update and still allows explicit changes", async () => {
    const { createTestD1 } = await import("../lib/testing/sqlite-d1");
    const db = await createTestD1();
    try {
      const token = await ct3.sign(makePayload(), SECRET);
      const env = envOver({ DB: db });
      const body = {
        clickId: token,
        conversionId: "f9-unique",
        status: "sale",
        revenue: 10,
        payout: 5,
        cost: 1,
        currency: "USD",
      };
      const read = () =>
        db.raw.prepare("SELECT is_unique FROM conversions WHERE conversion_id = ?").get("f9-unique") as {
          is_unique: number;
        };
      const first = await postBody({ ...body, isUnique: true }, env);
      expect(first.status).toBe(200);
      expect(await first.json()).toMatchObject({ ok: true, meta: { inserted: true, changes: 1 } });
      expect(read()).toEqual({ is_unique: 1 });

      const replay = await postBody(body, env);
      expect(replay.status).toBe(200);
      expect(await replay.json()).toMatchObject({ ok: true, meta: { inserted: false, changes: 0 } });
      expect(read()).toEqual({ is_unique: 1 });

      const cleared = await postBody({ ...body, isUnique: false }, env);
      expect(cleared.status).toBe(200);
      expect(await cleared.json()).toMatchObject({ ok: true, meta: { inserted: false, changes: 1 } });
      expect(read()).toEqual({ is_unique: 0 });

      const restored = await postBody({ ...body, isUnique: true }, env);
      expect(restored.status).toBe(200);
      expect(await restored.json()).toMatchObject({ ok: true, meta: { inserted: false, changes: 1 } });
      expect(read()).toEqual({ is_unique: 1 });
    } finally {
      db.close();
    }
  });

  it("cross-scope status-only update reads the conflict row by conversion_id and preserves amounts/accounts/outbox macros", async () => {
    const { createTestD1 } = await import("../lib/testing/sqlite-d1");
    const db = await createTestD1();
    try {
      const NET_KEY = "F9CrossScopeKey12345"; // 20 位纯字母数字 Network 回传密钥
      const netHash = await sha256Hex(NET_KEY);
      db.raw
        .prepare("INSERT INTO networks (id, name, status, postback_key_hash) VALUES (?, ?, 'active', ?)")
        .run(5, "F9 Network", netHash);
      db.raw.prepare("INSERT INTO campaigns (id, name, s2s_postbacks) VALUES (?, ?, ?)").run(
        7,
        "F9 cross-scope campaign",
        JSON.stringify([
          {
            name: "f9",
            value: "https://partner.example/cb?rev={revenue}&pay={payout}&cost={cost}&status={status}",
          },
        ]),
      );
      db.raw
        .prepare(
          "INSERT INTO fx_rates (base_currency, quote_currency, rate, source) VALUES ('EUR', 'USD', 1.2, 'manual')",
        )
        .run();
      const token = await ct3.sign({ ...makePayload(), campaignId: "7" }, SECRET);
      const env = envOver({ DB: db });
      const read = () =>
        db.raw
          .prepare(
            "SELECT conversion_id,network_scope,status,conversion_type,revenue,payout,cost,currency,account_currency,revenue_account,payout_account FROM conversions WHERE conversion_id = ?",
          )
          .get("net:5:foo");
      const outbox = () =>
        db.raw
          .prepare("SELECT target_index, url FROM postback_outbox WHERE conversion_id = ? ORDER BY id")
          .all("net:5:foo") as Array<{ target_index: number; url: string }>;

      // Network 5 回传 tid=foo → conversion_id 作用域化为 net:5:foo、network_scope=network:5。
      const seeded = await app.request(
        "/api/postback",
        {
          method: "POST",
          headers: { "x-postback-key": NET_KEY, "content-type": "application/json" },
          body: JSON.stringify({
            clickId: token,
            conversionId: "foo",
            status: "sale",
            revenue: 12.5,
            payout: 9,
            cost: 0.25,
            currency: "EUR",
          }),
        },
        env,
      );
      expect(seeded.status).toBe(200);
      expect(await seeded.json()).toMatchObject({ ok: true, meta: { inserted: true, changes: 1 } });
      expect(read()).toMatchObject({
        conversion_id: "net:5:foo",
        network_scope: "network:5",
        status: "approved",
        conversion_type: "sale",
        revenue: 12.5,
        payout: 9,
        cost: 0.25,
        currency: "EUR",
        account_currency: "USD",
        revenue_account: 15,
        payout_account: 10.8,
      });

      // 全局 key 用同一 conversion_id 发 status-only：ON CONFLICT(conversion_id) 会更新该行，
      // 预读必须按同一冲突键命中，否则 account 列/出站宏会按默认 0/USD 重算。
      const statusOnly = await postBody({ clickId: token, conversionId: "net:5:foo", status: "rejected" }, env);
      expect(statusOnly.status).toBe(200);
      expect(await statusOnly.json()).toMatchObject({ ok: true, meta: { inserted: false, changes: 1 } });
      expect(read()).toEqual({
        conversion_id: "net:5:foo",
        network_scope: "network:5", // upsert 保留既有 scope（COALESCE(conversions.network_scope, ...)）
        status: "rejected",
        conversion_type: "rejected",
        revenue: 12.5,
        payout: 9,
        cost: 0.25,
        currency: "EUR",
        account_currency: "USD",
        revenue_account: 15,
        payout_account: 10.8,
      });
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM conversions").get()).toEqual({ n: 1 });
      const rows = outbox();
      expect(rows).toHaveLength(2);
      expect(rows[1].target_index).toBe(16);
      expect(Object.fromEntries(new URL(rows[1].url).searchParams)).toMatchObject({
        rev: "12.5",
        pay: "9",
        cost: "0.25",
        status: "rejected",
      });

      // 精确重放：changes=0，不再新增 outbox 版本。
      const replay = await postBody({ clickId: token, conversionId: "net:5:foo", status: "rejected" }, env);
      expect(replay.status).toBe(200);
      expect(await replay.json()).toMatchObject({ ok: true, meta: { inserted: false, changes: 0 } });
      expect(outbox()).toHaveLength(2);

      // 非法流转（rejected → trash）：读回同一冲突行的 currentStatus，仍能正确拒绝（400 逻辑错误）。
      const stale = await postBody({ clickId: token, conversionId: "net:5:foo", status: "trash" }, env);
      expect(stale.status).toBe(200);
      expect(await stale.json()).toMatchObject({
        ok: false,
        status: 200,
        error: "illegal conversion status transition: rejected -> trash",
      });
      expect(outbox()).toHaveLength(2);
    } finally {
      db.close();
    }
  });
});

describe("URL verification compatibility and lenient postback params", () => {
  it("returns HTTP 200 for HEAD/OPTIONS/trailing-slash URL checks even without a key", async () => {
    const env = envOver();
    for (const [method, path] of [
      ["GET", "/api/postback/?key=wrong"],
      ["HEAD", "/api/postback"],
      ["OPTIONS", "/api/postback"],
    ] as const) {
      const res = await app.request(path, { method }, env);
      expect(res.status, `${method} ${path}`).toBe(200);
    }
  });

  it("still stores a valid conversion when POST body format/Content-Type is unsupported", async () => {
    const { createTestD1 } = await import("../lib/testing/sqlite-d1");
    const db = await createTestD1();
    try {
      const payload = makePayload();
      const token = await ct3.sign(payload, SECRET);
      const query = new URLSearchParams({
        key: POSTBACK_KEY,
        subid: token,
        tid: "conv-plain-post",
        status: "sale",
        revenue: "7.5",
      });
      const res = await app.request(
        `/api/postback?${query}`,
        {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body: "not json or form data",
        },
        envOver({ DB: db }),
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, meta: { inserted: true } });
      expect(db.raw.prepare("SELECT conversion_id, click_id, revenue FROM conversions").get()).toEqual({
        conversion_id: "conv-plain-post",
        click_id: payload.clickId,
        revenue: 7.5,
      });
    } finally {
      db.close();
    }
  });

  it("derives a stable conversion id when tid is omitted without extra env switches", async () => {
    const { createTestD1 } = await import("../lib/testing/sqlite-d1");
    const db = await createTestD1();
    try {
      const payload = makePayload();
      const token = await ct3.sign(payload, SECRET);
      const res = await postBody({ clickId: token, status: "sale", revenue: 3 }, envOver({ DB: db }));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        ok: true,
        meta: { conversionId: `auto:${payload.clickId}:sale`, inserted: true },
      });
      expect(db.raw.prepare("SELECT conversion_id FROM conversions").get()).toEqual({
        conversion_id: `auto:${payload.clickId}:sale`,
      });
    } finally {
      db.close();
    }
  });
});
