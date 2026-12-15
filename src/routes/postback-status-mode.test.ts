// postback-status-mode.test.ts —— #1188 P0-1 / #1189 P0-2 的 Keitaro 语义回归。
// Keitaro Postback「Postback Processing / When a Postback is Ignored」：`status` 缺失或未被训练/配置时
// **忽略请求并记日志**，绝不把它归一成 approved + sale 计入收入。
// 开关 POSTBACK_STATUS_MODE：ignore（默认，Keitaro 语义）/ warn（记录审计 + 结构化告警，仍不入账）/
// allow（旧行为，一键回滚）。
// #1189：`rebill`（续费）必须落 conversion_type='rebill' 并进入汇总/维度报表（含 rebills 与 revenueRebill）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { createCt3 } from "../lib/ct3";
import { conversionsSummarySql } from "../lib/report";
import { queryGroupedConversions } from "../lib/report-metrics";
import { defaultSettings, type ConversionTypes } from "../lib/settings";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import type { Env } from "../types";

const SECRET = "postback-status-mode-test-secret";
const KEY = "postback-status-mode-test-key";
const SINCE = "2020-01-01T00:00:00.000Z";

describe("postback status mode (#1188) and rebill revenue (#1189)", () => {
  let db: any;
  let env: Env;

  beforeEach(async () => {
    db = await createTestD1();
    const cache = new Map<string, string>();
    env = {
      ENVIRONMENT: "test",
      DB: db,
      CLICK_TOKEN_SECRET: SECRET,
      POSTBACK_KEY: KEY,
      DOMAIN_CONFIG_CACHE: {
        get: async (key: string) => cache.get(key) ?? null,
        put: async (key: string, value: string) => {
          cache.set(key, value);
        },
      },
      POSTBACK_RATE_LIMITER: { limit: async () => ({ success: true }) },
      ANALYTICS_SQL: { query: async () => ({ data: [{ clicks: 3, uniques: 2, cost: 1 }] }) },
    } as unknown as Env;
  });

  afterEach(() => db.close());

  /** GET postback with an explicit query so `*_status` training params can be exercised like a real network. */
  async function postback(
    conversionId: string,
    fields: Record<string, string | number> = {},
    envOverride: Partial<Env> = {},
  ) {
    const token = await createCt3().sign(
      {
        clickId: `${conversionId}-click`,
        campaignId: "31",
        offerId: "",
        flowId: "",
        landingId: "",
        sourceId: "",
        variant: "",
        issuedAt: new Date().toISOString(),
      },
      SECRET,
    );
    const query = new URLSearchParams({
      clickId: token,
      conversionId,
      ...Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, String(value)])),
    });
    return app.request(`/api/postback?${query}`, { headers: { "x-postback-key": KEY } }, { ...env, ...envOverride });
  }

  const conversionRows = () =>
    db.raw
      .prepare(
        "SELECT conversion_id, status, status_raw, conversion_type, revenue FROM conversions ORDER BY conversion_id",
      )
      .all();
  const ignoredLogs = () =>
    db.raw
      .prepare("SELECT category, action, error, metadata FROM admin_logs WHERE action='ignored' ORDER BY id")
      .all() as Array<{
      category: string;
      action: string;
      error: string;
      metadata: string;
    }>;
  const metadataOf = (index = 0) => JSON.parse(ignoredLogs()[index].metadata) as Record<string, unknown>;

  describe("缺 status / 未训练 status（默认 allow 入库，不丢转化）", () => {
    it("缺 status：返回 200、按默认 sale 入账，不再落 ignored 日志", async () => {
      const response = await postback("missing-status");

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true, status: 200 });
      expect(conversionRows()).toEqual([
        {
          conversion_id: "missing-status",
          status: "approved",
          status_raw: "",
          conversion_type: "sale",
          revenue: 0,
        },
      ]);
      expect(ignoredLogs()).toEqual([]);
    });

    it("未训练 status：返回 200 并入账为 custom，保留 status_raw", async () => {
      const response = await postback("unsupported-status", { status: "pending", revenue: 99 });

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true, status: 200 });
      expect(conversionRows()).toEqual([
        {
          conversion_id: "unsupported-status",
          status: "approved",
          status_raw: "pending",
          conversion_type: "custom",
          revenue: 99,
        },
      ]);
      expect(ignoredLogs()).toEqual([]);
    });

    it("训练命中与配置值命中仍然正常入账（忽略只针对未训练/缺失）", async () => {
      const trained = await postback("trained", { status: "PAID-EXTERNAL", sale_status: "paid-external", revenue: 5 });
      expect(trained.status).toBe(200);
      const configured = await postback("configured", { status: "approved", revenue: 3 });
      expect(configured.status).toBe(200);

      expect(conversionRows()).toEqual([
        {
          conversion_id: "configured",
          status: "approved",
          status_raw: "approved",
          conversion_type: "sale",
          revenue: 3,
        },
        {
          conversion_id: "trained",
          status: "approved",
          status_raw: "PAID-EXTERNAL",
          conversion_type: "sale",
          revenue: 5,
        },
      ]);
      expect(ignoredLogs()).toEqual([]);
    });
  });

  describe("POSTBACK_STATUS_MODE 灰度与回滚", () => {
    it("ignore：显式配置时保留忽略并记日志的行为（可手动回滚）", async () => {
      const response = await postback(
        "ignore-untrained",
        { status: "pending", revenue: 8 },
        { POSTBACK_STATUS_MODE: "ignore" },
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true, status: 200, ignored: "unsupported_status" });
      expect(conversionRows()).toEqual([]);
      expect(metadataOf()).toMatchObject({ reason: "unsupported_status", mode: "ignore" });
    });

    it("warn：仍不入账，但额外打结构化告警并保留同一份审计", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const response = await postback(
          "warn-untrained",
          { status: "pending", revenue: 8 },
          { POSTBACK_STATUS_MODE: "warn" },
        );

        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ ok: true, status: 200, ignored: "unsupported_status" });
        expect(conversionRows()).toEqual([]);
        expect(metadataOf()).toMatchObject({ reason: "unsupported_status", mode: "warn" });
        expect(warn.mock.calls.some((call) => JSON.stringify(call).includes("postback"))).toBe(true);
      } finally {
        warn.mockRestore();
      }
    });

    it("allow：一键回滚旧行为（缺 status → sale；未训练 → 旧类型规则 / custom）", async () => {
      const missing = await postback("allow-missing", {}, { POSTBACK_STATUS_MODE: "allow" });
      expect(missing.status).toBe(200);
      const legacy = await postback(
        "allow-legacy",
        { status: "purchase-confirmed" },
        { POSTBACK_STATUS_MODE: "allow" },
      );
      expect(legacy.status).toBe(200);
      const unknown = await postback("allow-unknown", { status: "pending" }, { POSTBACK_STATUS_MODE: "allow" });
      expect(unknown.status).toBe(200);

      expect(conversionRows()).toEqual([
        {
          conversion_id: "allow-legacy",
          status: "approved",
          status_raw: "purchase-confirmed",
          conversion_type: "sale",
          revenue: 0,
        },
        { conversion_id: "allow-missing", status: "approved", status_raw: "", conversion_type: "sale", revenue: 0 },
        {
          conversion_id: "allow-unknown",
          status: "approved",
          status_raw: "pending",
          conversion_type: "custom",
          revenue: 0,
        },
      ]);
      expect(ignoredLogs()).toEqual([]);
    });
  });

  describe("rebill 续费口径 (#1189)", () => {
    it("rebill 回传落 conversion_type='rebill'（approved，保留 status_raw）", async () => {
      const response = await postback("rebill-1", { status: "rebill", revenue: 12.5 });

      expect(response.status).toBe(200);
      expect(conversionRows()).toEqual([
        {
          conversion_id: "rebill-1",
          status: "approved",
          status_raw: "rebill",
          conversion_type: "rebill",
          revenue: 12.5,
        },
      ]);
    });

    it.each(["rebill", "Recurring", "renewal"])("%s 都归一到 rebill 并计入收入", async (status) => {
      const response = await postback(`rebill-alias-${status}`, { status, revenue: 7 });
      expect(response.status).toBe(200);
      expect(
        db.raw
          .prepare("SELECT conversion_type, revenue FROM conversions WHERE conversion_id=?")
          .get(`rebill-alias-${status}`),
      ).toEqual({ conversion_type: "rebill", revenue: 7 });
    });

    it("维度/分组报表返回 rebills 与 revenueRebill，且 sales 仍为 0", async () => {
      await postback("rebill-report", { status: "rebill", revenue: 12.5 });
      const types = (defaultSettings("conversion_types") as ConversionTypes).items;

      const grouped = await queryGroupedConversions(db, ["campaignId"], SINCE, undefined, undefined, types);
      expect(grouped).toEqual([
        // payout 走默认 payout 别名（含 revenue）→ 未显式传 payout 时沿用 revenue，符合现行为。
        { values: ["31"], conversions: 1, sales: 0, leads: 0, rejected: 0, rebills: 1, revenue: 12.5, payout: 12.5 },
      ]);

      const summary = db.raw.prepare(conversionsSummarySql(types)).get(SINCE) as Record<string, unknown>;
      expect(summary).toMatchObject({ conversions: 1, rebills: 1, revenue: 12.5, revenue_rebill: 12.5 });
    });

    it("汇总端点 /api/stats/summary 的 revenue 与 rebills 都非 0", async () => {
      await postback("rebill-summary", { status: "rebill", revenue: 12.5 });

      const response = await adminRequest(
        `/api/stats/summary?since_iso=${encodeURIComponent(SINCE)}`,
        {},
        env as unknown as Record<string, unknown>,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ conversions: 1, rebills: 1, revenue: 12.5, payout: 12.5 });
    });
  });
});
