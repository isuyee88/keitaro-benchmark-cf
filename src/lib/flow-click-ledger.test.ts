import { describe, expect, it, vi } from "vitest";
import { buildFlowClickHourQuery, readFlowClickHistory, rollupFlowClickHour } from "./flow-click-ledger";

const scope = { resourceRole: "production", campaignId: "17" } as const;
const hour = "2026-11-09T10:00:00.000Z";
const nowMs = Date.parse("2026-11-09T12:30:00.000Z");

describe("#190 permanent Flow entry-click ledger", () => {
  it("queries exactly a closed hour on the fixed dataset without reapplying sample weights", () => {
    const query = buildFlowClickHourQuery(scope, hour);
    expect(query.query).toContain('events.analyticsEngine."keitaro_click_events"');
    expect(query.query).toMatch(/timestamp >= \$since AND timestamp < \$until/);
    expect(query.query).toContain("COUNT() AS clicks");
    expect(query.query).toContain("LIMIT 1001");
    expect(query.query).not.toMatch(/_sample_interval|click_stats_hourly|progression/);
    expect(query.params).toEqual({ campaign: "17", since: hour, until: "2026-11-09T11:00:00.000Z" });
    expect(buildFlowClickHourQuery({ ...scope, resourceRole: "preview" }, hour).query).toContain(
      'events.analyticsEngine."keitaro_click_events_preview"',
    );
  });

  it("rejects the open current hour before D1 or Analytics SQL access", async () => {
    const DB = { prepare: vi.fn(), batch: vi.fn() };
    const ANALYTICS_SQL = { query: vi.fn() };
    expect(await rollupFlowClickHour({ DB, ANALYTICS_SQL }, scope, "2026-11-09T12:00:00.000Z", { nowMs })).toEqual({
      ok: false,
      code: "invalid_range",
    });
    expect(DB.prepare).not.toHaveBeenCalled();
    expect(ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });

  it("never treats an unavailable D1 binding as an available historical zero", async () => {
    expect(
      await readFlowClickHistory(undefined, scope, { sinceHourUtc: hour, untilIso: new Date(nowMs).toISOString() }),
    ).toEqual({
      ok: false,
      code: "binding_missing",
    });
  });

  it("never publishes an expired Analytics Engine range as a zero hour", async () => {
    const DB = { prepare: vi.fn(), batch: vi.fn() };
    const ANALYTICS_SQL = { query: vi.fn() };
    expect(await rollupFlowClickHour({ DB, ANALYTICS_SQL }, scope, "2026-01-01T00:00:00.000Z", { nowMs })).toEqual({
      ok: false,
      code: "source_range_unavailable",
    });
    expect(DB.prepare).not.toHaveBeenCalled();
    expect(ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });

  it("returns safe errors for invalid scope, absent bindings and a failed fence write", async () => {
    expect(await rollupFlowClickHour({}, { ...scope, campaignId: "" }, hour, { nowMs })).toEqual({
      ok: false,
      code: "invalid_scope",
    });
    expect(await rollupFlowClickHour({}, scope, hour, { nowMs })).toEqual({ ok: false, code: "binding_missing" });
    const DB = {
      prepare: vi.fn(() => {
        throw new Error("private SQL details");
      }),
      batch: vi.fn(),
    };
    expect(await rollupFlowClickHour({ DB, ANALYTICS_SQL: { query: vi.fn() } }, scope, hour, { nowMs })).toEqual({
      ok: false,
      code: "write_failed",
    });
  });
});
