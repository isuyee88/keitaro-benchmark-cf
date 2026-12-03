import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { auditRetentionDryRun, DEFAULT_RETENTION_DAYS } from "./retention";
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
});
