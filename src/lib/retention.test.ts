import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "../app";
import { signJwt } from "./jwt";
import { auditCostLedgerRetentionDryRun, auditRetentionDryRun, DEFAULT_RETENTION_DAYS } from "./retention";
import { createTestD1 } from "./testing/sqlite-d1";

describe("#663 C3 retention dry-run audit", () => {
  let db: Awaited<ReturnType<typeof createTestD1>>;

  beforeEach(async () => {
    db = await createTestD1();
  });
  afterEach(() => db.close());

  it("counts expired rows across all 4 high-growth tables without mutating data", async () => {
    const nowMs = Date.parse("2026-12-03T12:00:00.000Z");
    const expiredAt = (daysAgo: number) => new Date(nowMs - daysAgo * 86_400_000).toISOString();

    await db
      .prepare(
        "INSERT INTO admin_logs (category, action, created_at) VALUES ('postback', 'deliver', ?), ('postback', 'deliver', ?)",
      )
      .bind(expiredAt(DEFAULT_RETENTION_DAYS.admin_logs + 5), expiredAt(5))
      .run();

    await db
      .prepare(
        "INSERT INTO conversion_click_context (campaign_id, click_id, schema_version, captured_at, expires_at, payload_hash, network_json, client_json, dimensions_json, sub_ids_json, raw_cf_status) VALUES ('1', 'c-old', 1, ?, ?, 'h1', '{}', '{}', '{}', '[]', 'captured'), ('1', 'c-new', 1, ?, ?, 'h2', '{}', '{}', '{}', '[]', 'captured')",
      )
      .bind(
        expiredAt(DEFAULT_RETENTION_DAYS.conversion_click_context + 5),
        nowMs + 86_400_000,
        expiredAt(5),
        nowMs + 86_400_000,
      )
      .run();

    await db
      .prepare(
        "INSERT INTO conversions (conversion_id, click_id, campaign_id, status, status_raw, created_at) VALUES ('cv-1', 'click-1', '1', 'approved', 'sale', ?)",
      )
      .bind(expiredAt(5))
      .run();

    await db
      .prepare(
        "INSERT INTO conversion_status_history (conversion_row_id, to_status, to_conversion_type, to_status_raw, source, observed_at) VALUES (1, 'approved', 'sale', 'sale', 'postback', ?), (1, 'approved', 'sale', 'sale', 'postback', ?)",
      )
      .bind(expiredAt(DEFAULT_RETENTION_DAYS.conversion_status_history + 5), expiredAt(5))
      .run();

    await db
      .prepare(
        "INSERT INTO click_stats_hourly (hour_utc, campaign_id, offer_id, flow_id, landing_id, source_id, sub_id, country, device, os, browser, clicks, uniques, updated_at) VALUES (?, '1', '', '', '', '', '', '', '', '', '', 10, 5, ?), (?, '1', '', '', '', '', '', '', '', '', '', 20, 10, ?)",
      )
      .bind(expiredAt(DEFAULT_RETENTION_DAYS.click_stats_hourly + 5), expiredAt(1), expiredAt(5), expiredAt(1))
      .run();

    const report = await auditRetentionDryRun(db, { nowMs });
    expect(report.totalExpired).toBe(4);
    expect(report.tables.map((t) => ({ table: t.table, expiredCount: t.expiredCount }))).toEqual([
      { table: "admin_logs", expiredCount: 1 },
      { table: "conversion_click_context", expiredCount: 1 },
      { table: "conversion_status_history", expiredCount: 1 },
      { table: "click_stats_hourly", expiredCount: 1 },
    ]);
  });

  it("exposes GET /api/admin/maintenance/retention as read-only dryRun audit", async () => {
    const secret = "retention-route-test-secret-0123456";
    const token = (await signJwt("admin", secret, Date.now(), { role: "administrator" })).token;
    const oldTs = new Date(Date.now() - (DEFAULT_RETENTION_DAYS.admin_logs + 10) * 86_400_000).toISOString();
    await db
      .prepare("INSERT INTO admin_logs (category, action, created_at) VALUES ('postback', 'deliver', ?)")
      .bind(oldTs)
      .run();

    const res = await app.request(
      "/api/admin/maintenance/retention",
      { headers: { authorization: `Bearer ${token}` } },
      { DB: db, ADMIN_JWT_SECRET: secret } as never,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as {
      ok: boolean;
      dryRun: boolean;
      totalExpired: number;
      tables: Array<{ table: string; expiredCount: number }>;
    };
    expect(body.ok).toBe(true);
    expect(body.dryRun).toBe(true);
    expect(body.totalExpired).toBe(1);
    expect(body.tables.find((t) => t.table === "admin_logs")?.expiredCount).toBe(1);
    // 零删除：原行仍在
    expect(((await db.prepare("SELECT COUNT(*) AS n FROM admin_logs").first()) as { n: number }).n).toBe(1);
  });

  it("supports env overrides for RETENTION_*_DAYS and falls back to 30/90/180/365", async () => {
    const nowMs = Date.parse("2026-12-03T12:00:00.000Z");
    const daysAgo = (d: number) => new Date(nowMs - d * 86_400_000).toISOString();
    await db
      .prepare("INSERT INTO admin_logs (category, action, created_at) VALUES ('postback', 'deliver', ?)")
      .bind(daysAgo(10))
      .run();

    const defaultReport = await auditRetentionDryRun(db, { nowMs });
    expect(defaultReport.tables.map((t) => [t.table, t.retentionDays])).toEqual([
      ["admin_logs", 30],
      ["conversion_click_context", 90],
      ["conversion_status_history", 180],
      ["click_stats_hourly", 365],
    ]);
    expect(defaultReport.totalExpired).toBe(0);

    const customReport = await auditRetentionDryRun(db, {
      nowMs,
      env: {
        RETENTION_ADMIN_LOGS_DAYS: "7",
        RETENTION_CONTEXT_DAYS: "45",
        RETENTION_STATUS_HISTORY_DAYS: "120",
        RETENTION_ROLLUP_DAYS: "180",
      },
    });
    expect(customReport.tables.map((t) => [t.table, t.retentionDays])).toEqual([
      ["admin_logs", 7],
      ["conversion_click_context", 45],
      ["conversion_status_history", 120],
      ["click_stats_hourly", 180],
    ]);
    expect(customReport.totalExpired).toBe(1);
  });

  it("counts expired cost ledger rows across legacy and v2 tables read-only (#1193 F8)", async () => {
    const nowMs = Date.parse("2026-12-03T12:00:00.000Z");
    const ts = (daysAgo: number) => new Date(nowMs - daysAgo * 86_400_000).toISOString();
    await db
      .prepare(
        `INSERT INTO cost_writeback_ledger (
          basis_fingerprint, entity_id, period_from, operator, source, basis_model,
          clicks_count, total_original, total_corrected, excluded_bots_count, explicit_applied_count,
          corrections_json, aggregated_json, audit_log_fingerprint, created_at
        ) VALUES ('fp-old','s1','2026-01-01T00:00:00Z','admin','static','cpc',1,0,1,0,0,'[]','[]','fp-old',?),
                 ('fp-new','s1','2026-11-20T00:00:00Z','admin','static','cpc',1,0,1,0,0,'[]','[]','fp-new',?)`,
      )
      .bind(ts(200), ts(10))
      .run();
    await db
      .prepare(
        `INSERT INTO cost_writeback_ledger_v2 (
          basis_fingerprint, entity_id, period_from, operator, source, basis_model,
          clicks_count, total_original, total_corrected, excluded_bots_count, explicit_applied_count,
          corrections_json, aggregated_json, audit_log_fingerprint, created_at
        ) VALUES ('fp-v2-old','s2','2026-01-01T00:00:00Z','admin','static','cpv',1,0,1,0,0,'[]','[]','fp-v2-old',?)`,
      )
      .bind(ts(190))
      .run();

    const audit = await auditCostLedgerRetentionDryRun(db, { nowMs });
    expect(audit.retentionDays).toBe(180);
    expect(audit.expiredLegacyCount).toBe(1);
    expect(audit.expiredV2Count).toBe(1);
    expect(audit.totalExpired).toBe(2);
    // 零删除验证
    expect(((await db.prepare("SELECT COUNT(*) AS n FROM cost_writeback_ledger").first()) as { n: number }).n).toBe(2);
    expect(((await db.prepare("SELECT COUNT(*) AS n FROM cost_writeback_ledger_v2").first()) as { n: number }).n).toBe(
      1,
    );
  });
});
