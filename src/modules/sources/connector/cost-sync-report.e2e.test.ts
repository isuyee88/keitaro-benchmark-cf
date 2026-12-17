/**
 * cost-sync-report.e2e.test.ts —— #1193 流量源成本同步 → 报表 overlay 端到端链路（先红后绿）。
 *
 * 审计依据 docs/reviews/audit-2026-12-10/D7.md F1：同步"成功"但对报表零作用，且账本金额自相矛盾。
 * 本文件锁定四条契约：
 *  1. 键对齐：连接器写出的 overlay 键必须是**报表维度值**（内部 campaignId），不是平台外部 id；
 *  2. 金额同源：total_corrected 与 aggregated_json 由同一算法推导（= 真实平台 spend 之和），
 *     不允许 avgCPC × 行数，也不允许事后覆写；
 *  3. 幂等：同窗口二次同步绝对设值，不重复累加（|A−F| = 0）；
 *  4. 未映射不静默丢：unmappedSpend 出现在同步结果 + 结构化日志，且不写 overlay（报表不变）。
 *
 * 走真实链路：POST /api/admin/sources/:id/sync-costs（连接器只读拉取 + 账本写入）
 *          → GET /api/report/over?dim=campaignId（report-over → overlayCosts → applyCostCorrections）。
 * AE 与平台 HTTP 均为可注入 mock（零外网），D1 用 node:sqlite 真实 SQLite 语义。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { adminRequest } from "../../../lib/testing/admin-request";
import { createTestD1 } from "../../../lib/testing/sqlite-d1";

const SINCE = "2026-11-01T00:00:00Z";
const UNTIL = "2026-11-03T00:00:00Z";
/** 平台报表窗口（连接器 from/to 为日期）。 */
const RANGE = { from: "2026-11-01", to: "2026-11-02" };
/** 平台账单合计：180 + 120（与报表行逐条对齐，不是均价 × 行数）。 */
const PLATFORM_SPEND = 300;
const PLATFORM_CLICKS = 10_000;

interface Harness {
  db: any;
  kvStore: Map<string, string>;
  env: Record<string, unknown>;
  /** AE 报表行：campaign 维度（index1）与 source 维度（blob5）各一行真实源报表行。 */
  aeRows: unknown[];
}

function memoryKv(store: Map<string, string>) {
  return {
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => store.delete(key),
  };
}

async function harness(): Promise<Harness> {
  const db = await createTestD1();
  db.exec("INSERT INTO sources(id,name,status) VALUES (1,'Trillion US','active'),(2,'Unmapped source','active')");
  db.exec("INSERT INTO campaigns(id,name,state) VALUES (7,'US Push','active')");
  const kvStore = new Map<string, string>();
  const analytics = {
    query: vi.fn(async ({ query: sql }: { query: string }) => {
      if (sql.includes("blob5")) {
        return { data: [{ blob5: "1", clicks: PLATFORM_CLICKS, uniques: 5_000, cost: 0 }] };
      }
      return { data: [{ index1: "7", clicks: PLATFORM_CLICKS, uniques: 5_000, cost: 0 }] };
    }),
  };
  return {
    db,
    kvStore,
    env: {
      DB: db,
      ADMIN_JWT_SECRET: "test-admin-secret-0123456789abcdef",
      TRILLION_API_KEY: "test-trillion-key",
      DOMAIN_CONFIG_CACHE: memoryKv(kvStore),
      ANALYTICS_SQL: analytics,
    },
    aeRows: [],
  };
}

/** 平台只读报表 mock（Trillion JSON 形状）。 */
function stubPlatformReport(rows: Record<string, unknown>[]) {
  const fetchMock = vi.fn(async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ data: rows }),
  }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function platformRow(date: string, externalCampaignId: string, clicks: number, cost: number) {
  return { date, campaign_id: externalCampaignId, clicks, cost, zone_id: "z-1" };
}

function putConfig(env: Record<string, unknown>, sourceId: string, body: Record<string, unknown>) {
  return adminRequest(
    `/api/admin/sources/${sourceId}/cost-connector`,
    { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    env,
  );
}

function getConfig(env: Record<string, unknown>, sourceId: string) {
  return adminRequest(`/api/admin/sources/${sourceId}/cost-connector`, {}, env);
}

function syncCosts(env: Record<string, unknown>, sourceId: string, body: Record<string, unknown> = {}) {
  return adminRequest(
    `/api/admin/sources/${sourceId}/sync-costs`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apply: true, from: RANGE.from, to: RANGE.to, ...body }),
    },
    env,
  );
}

async function reportRows(env: Record<string, unknown>, dim: "campaignId" | "sourceId") {
  const res = await adminRequest(
    `/api/report/over?dim=${dim}&metrics=1&since_iso=${SINCE}&until_iso=${UNTIL}`,
    {},
    env,
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as { rows: Array<Record<string, unknown>> };
  return body.rows;
}

async function ledgerRows(db: any) {
  return (await db.prepare("SELECT total_corrected, aggregated_json, clicks_count FROM cost_writeback_ledger").all())
    .results as Array<Record<string, unknown>>;
}

let h: Harness;

beforeEach(async () => {
  h = await harness();
});

afterEach(() => {
  h.db.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("#1193 成本同步 → 报表 overlay（端到端）", () => {
  it("按内部 campaignId 命中报表 overlay，金额 = 平台 spend 且账本同源（不再事后覆写）", async () => {
    stubPlatformReport([
      platformRow("2026-11-01", "ext-campaign-1", 6_000, 180),
      platformRow("2026-11-02", "ext-campaign-1", 4_000, 120),
    ]);
    // 外部 campaign id → 内部 campaignId 的持久映射（连接器配置的唯一既有字段 campaignMap）。
    expect((await putConfig(h.env, "1", { kind: "trillion", secretRef: "TRILLION_API_KEY" })).status).toBe(200);
    expect(
      (
        await putConfig(h.env, "1", {
          kind: "trillion",
          secretRef: "TRILLION_API_KEY",
          campaignMap: { "ext-campaign-1": "7" },
        })
      ).status,
    ).toBe(200);

    const res = await syncCosts(h.env, "1");
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({
      ok: true,
      dryRun: false,
      summary: { rows: 2, campaigns: 1, totalSpend: PLATFORM_SPEND, totalClicks: PLATFORM_CLICKS },
    });
    expect(body.ledger).toMatchObject({
      applied: true,
      totalCorrected: PLATFORM_SPEND,
      mappedCampaigns: 1,
      campaignIds: ["7"],
      unmappedSpend: 0,
      unmappedRows: 0,
    });

    // 账本自洽：total_corrected 与 aggregated_json 合计相等（同一算法，无事后覆写）。
    const ledgers = await ledgerRows(h.db);
    expect(ledgers).toHaveLength(1);
    const aggregated = JSON.parse(String(ledgers[0].aggregated_json)) as Array<{ key: string; costCorrected: number }>;
    expect(aggregated.map((entry) => entry.key)).toEqual(["7"]);
    const aggregatedTotal = aggregated.reduce((sum, entry) => sum + entry.costCorrected, 0);
    expect(Math.abs(aggregatedTotal - PLATFORM_SPEND)).toBe(0);
    expect(Math.abs(Number(ledgers[0].total_corrected) - aggregatedTotal)).toBe(0);
    // 平台真实点击数保留在账本（能力不回退）。
    expect(Number(ledgers[0].clicks_count)).toBe(PLATFORM_CLICKS);

    // 报表命中：campaign 维度 overlay 覆盖 AE 成本（AE 侧为 0），|A−F| = 0。
    const rows = await reportRows(h.env, "campaignId");
    const campaign = rows.find((row) => row.campaignId === "7");
    expect(campaign).toBeTruthy();
    expect(campaign!.clicks).toBe(PLATFORM_CLICKS);
    expect(Math.abs(Number(campaign!.cost) - PLATFORM_SPEND)).toBe(0);
  });

  it("同窗口二次同步绝对设值、不重复累加（|A−F| = 0），平台金额变化后报表取最新", async () => {
    stubPlatformReport([platformRow("2026-11-01", "ext-campaign-1", 6_000, 180)]);
    await putConfig(h.env, "1", {
      kind: "trillion",
      secretRef: "TRILLION_API_KEY",
      campaignMap: { "ext-campaign-1": "7" },
    });

    expect((await syncCosts(h.env, "1")).status).toBe(200);
    const first = await reportRows(h.env, "campaignId");
    expect(Math.abs(Number(first.find((row) => row.campaignId === "7")!.cost) - 180)).toBe(0);

    // 二次同步（平台数据未变）：账本幂等（同指纹不新增行），报表值恒同。
    const again = await syncCosts(h.env, "1");
    const againBody = (await again.json()) as any;
    expect(again.status).toBe(200);
    expect(againBody.ledger.inserted).toBe(false);
    const second = await reportRows(h.env, "campaignId");
    expect(Math.abs(Number(second.find((row) => row.campaignId === "7")!.cost) - 180)).toBe(0);
    expect(await ledgerRows(h.db)).toHaveLength(1);

    // 平台账单更新（同一窗口、金额变化）→ 新指纹新账本行，overlay 取最新 run，不叠加。
    stubPlatformReport([platformRow("2026-11-01", "ext-campaign-1", 6_000, 240)]);
    const updated = await syncCosts(h.env, "1");
    expect(updated.status).toBe(200);
    const third = await reportRows(h.env, "campaignId");
    expect(Math.abs(Number(third.find((row) => row.campaignId === "7")!.cost) - 240)).toBe(0);
    const ledgers = await ledgerRows(h.db);
    expect(ledgers).toHaveLength(2);
    const total = ledgers.reduce((sum, row) => {
      const entries = JSON.parse(String(row.aggregated_json)) as Array<{ costCorrected: number }>;
      return sum + entries.reduce((inner, entry) => inner + entry.costCorrected, 0);
    }, 0);
    expect(total).toBe(420); // 180 + 240 两行历史各自自洽；overlay 只取最新 run（240）
  });

  it("未映射的行不写 overlay：unmappedSpend 非 0 + 结构化日志，报表保持不变", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    stubPlatformReport([
      platformRow("2026-11-01", "ext-unknown", 500, 50),
      platformRow("2026-11-02", "ext-unknown", 500, 25),
    ]);
    // 有连接器配置，但没有任何外部→内部映射。
    expect((await putConfig(h.env, "2", { kind: "trillion", secretRef: "TRILLION_API_KEY" })).status).toBe(200);

    const before = await reportRows(h.env, "campaignId");
    expect(Number(before.find((row) => row.campaignId === "7")!.cost)).toBe(0);

    const res = await syncCosts(h.env, "2");
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.summary.totalSpend).toBe(75);
    expect(body.ledger).toMatchObject({
      applied: false,
      unmappedRows: 2,
      unmappedSpend: 75,
      unmappedCampaignIds: ["ext-unknown"],
      campaignIds: [],
    });
    // 未映射不落账本：不会污染报表 overlay。
    expect(await ledgerRows(h.db)).toHaveLength(0);

    const after = await reportRows(h.env, "campaignId");
    expect(Number(after.find((row) => row.campaignId === "7")!.cost)).toBe(0);

    // 结构化日志：可被日志检索，含来源、窗口与未映射金额（不写任何平台凭据）。
    const unmappedLog = warn.mock.calls
      .map((call) => {
        try {
          return JSON.parse(String(call[0]));
        } catch {
          return null;
        }
      })
      .find((entry) => entry && entry.event === "source_cost_sync_unmapped");
    expect(unmappedLog).toMatchObject({
      event: "source_cost_sync_unmapped",
      sourceId: "2",
      connector: "trillion",
      unmappedRows: 2,
      unmappedSpend: 75,
      unmappedCampaignIds: ["ext-unknown"],
    });
  });

  it("campaignMap 经 PUT 持久化；省略时保留、null 时清空；非法映射 400", async () => {
    const saved = await putConfig(h.env, "1", {
      kind: "trillion",
      secretRef: "TRILLION_API_KEY",
      campaignMap: { "ext-campaign-1": "7" },
    });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as any).connector).toMatchObject({ campaignMap: { "ext-campaign-1": "7" } });

    // 其它字段更新（不带 campaignMap）不得清掉既有映射。
    await putConfig(h.env, "1", { kind: "trillion", secretRef: "TRILLION_API_KEY", currency: "usd" });
    const read = (await (await getConfig(h.env, "1")).json()) as any;
    expect(read.connector).toMatchObject({ currency: "USD", campaignMap: { "ext-campaign-1": "7" } });

    // 显式 null = 清空。
    await putConfig(h.env, "1", { kind: "trillion", secretRef: "TRILLION_API_KEY", campaignMap: null });
    expect(((await (await getConfig(h.env, "1")).json()) as any).connector.campaignMap).toBeUndefined();

    // 非法映射：值不是字符串 / 数组 / 过长 → 400（写宽松读严格是已知功能丢失源，故两侧对齐）。
    const badValue = await putConfig(h.env, "1", {
      kind: "trillion",
      campaignMap: { "ext-campaign-1": 7 },
    });
    expect(badValue.status).toBe(400);
    const badShape = await putConfig(h.env, "1", { kind: "trillion", campaignMap: ["ext-campaign-1"] });
    expect(badShape.status).toBe(400);
  });

  it("#1193 F2 新适配器（Meta）经 campaignMap 命中报表 overlay，且使用加密存储的凭据", async () => {
    // Meta Graph Insights 响应形状；token 以 Management API 形式放 Authorization 头（不进 URL）。
    const fetchMock = vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
      expect(String(url)).toContain("/v23.0/act_123456/insights");
      expect(String(url)).not.toContain("meta-stored-token");
      expect(init?.headers?.authorization).toBe("Bearer meta-stored-token");
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () =>
          JSON.stringify({
            data: [
              {
                campaign_id: "meta-ext-1",
                campaign_name: "US Push",
                date_start: "2026-11-01",
                date_stop: "2026-11-01",
                clicks: 6_000,
                impressions: 120_000,
                spend: "180",
                account_currency: "USD",
                actions: [{ action_type: "purchase", value: "2" }],
              },
              {
                campaign_id: "meta-ext-1",
                campaign_name: "US Push",
                date_start: "2026-11-02",
                date_stop: "2026-11-02",
                clicks: 4_000,
                impressions: 80_000,
                spend: "120",
                account_currency: "USD",
                actions: [{ action_type: "purchase", value: "1" }],
              },
            ],
            paging: {},
          }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);
    // 内联 token 进入 connector_credentials 加密表；配置只保留 secretRef，不落明文。
    const saved = await putConfig(h.env, "1", {
      kind: "meta",
      advertiserId: "act_123456",
      authMode: "token",
      secretRef: "META_ACCESS_TOKEN",
      apiToken: "meta-stored-token",
      campaignMap: { "meta-ext-1": "7" },
    });
    expect(saved.status).toBe(200);
    expect(JSON.stringify(h.kvStore)).not.toContain("meta-stored-token");

    const res = await syncCosts(h.env, "1", { from: "2026-11-01", to: "2026-11-02" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({
      ok: true,
      dryRun: false,
      summary: { rows: 2, campaigns: 1, totalSpend: PLATFORM_SPEND, totalClicks: PLATFORM_CLICKS, currency: "USD" },
      ledger: {
        applied: true,
        totalCorrected: PLATFORM_SPEND,
        mappedCampaigns: 1,
        campaignIds: ["7"],
        unmappedSpend: 0,
        unmappedRows: 0,
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const rows = await reportRows(h.env, "campaignId");
    const campaign = rows.find((row) => row.campaignId === "7");
    expect(campaign).toBeTruthy();
    expect(campaign!.clicks).toBe(PLATFORM_CLICKS);
    expect(Math.abs(Number(campaign!.cost) - PLATFORM_SPEND)).toBe(0);
    const ledgers = await ledgerRows(h.db);
    expect(ledgers).toHaveLength(1);
    const aggregated = JSON.parse(String(ledgers[0].aggregated_json)) as Array<{ key: string; costCorrected: number }>;
    expect(aggregated.map((entry) => entry.key)).toEqual(["7"]);
    expect(Math.abs(Number(ledgers[0].total_corrected) - PLATFORM_SPEND)).toBe(0);
  });
});
