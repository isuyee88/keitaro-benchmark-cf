import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-ignore Worker typecheck excludes Node types; vitest runs this in Node.
const { DatabaseSync } = await import("node:sqlite");
import {
  buildProgressionLandingQuery,
  decodeProgressionLandingRows,
  readProgressionLandingMetrics,
  PROGRESSION_LANDING_MAX_GROUPS,
  PROGRESSION_LANDING_QUERY_TIMEOUT_MS,
} from "./progression-landing-metrics";

const since = "2026-11-09T00:00:00.000Z";
const until = "2026-11-10T00:00:00.000Z";
afterEach(() => vi.useRealTimers());

describe("#465 per-landing LP metrics read", () => {
  it("builds a landingId-grouped aggregate excluding probes and kind-mixed rows", () => {
    const query = buildProgressionLandingQuery("production", since, { untilISO: until });
    expect(query.params).toEqual({
      since,
      until,
      schema: "progression.v1",
      landing: "landing_view",
      offer: "offer_visit",
      probePrefix: "probe:%",
    });
    expect(query.query).toContain("SELECT blob6,");
    expect(query.query).not.toContain("blob6 AS landingId");
    expect(query.query).toMatch(/SUM\(CASE WHEN blob2 = \$landing THEN 1 ELSE 0 END\) AS lpViews/);
    expect(query.query).toMatch(/SUM\(CASE WHEN blob2 = \$offer AND double2 = 1 THEN 1 ELSE 0 END\) AS lpClicks/);
    expect(query.query).toMatch(/blob12 NOT LIKE \$probePrefix/);
    expect(query.query).toMatch(/\(blob2 = \$landing OR blob2 = \$offer\)/);
    expect(query.query).toMatch(/GROUP BY blob6/);
    expect(query.query).toContain(`LIMIT ${PROGRESSION_LANDING_MAX_GROUPS}`);
    expect(query.query).toContain('events.analyticsEngine."keitaro_progression_events"');
    expect(query.query).not.toMatch(/index1|CLICK|accountTag|_sample_interval|ROUND|COALESCE|OFFSET/);
  });

  it("supports optional campaignId scope without listing it by default", () => {
    const withCampaign = buildProgressionLandingQuery("preview", since, { campaignId: "42" });
    const params = withCampaign.params as Record<string, string>;
    expect(params.campaignId).toBe("42");
    expect(withCampaign.query).toMatch(/index1 = \$campaignId/);
    expect(withCampaign.query).toContain('events.analyticsEngine."keitaro_progression_events_preview"');
    const without = buildProgressionLandingQuery("preview", since);
    expect(without.query).not.toMatch(/index1/);
  });

  it("rejects invalid role or timestamps", () => {
    expect(() => buildProgressionLandingQuery("nope" as never, since)).toThrow();
    expect(() => buildProgressionLandingQuery("production", "garbage")).toThrow();
    expect(() => buildProgressionLandingQuery("production", since, { untilISO: "junk" })).toThrow();
  });

  it("decodes rows and derives lpCtr = 100 * lpClicks / lpViews, null when views are zero", () => {
    const envelope = (rows: unknown[]) => ({
      data: rows,
      rows: rows.length,
      statistics: { elapsed_ms: 2, rows_read: 5, bytes_read: 120 },
    });
    expect(
      decodeProgressionLandingRows(
        envelope([
          { blob6: "7", lpViews: "4", lpClicks: "2" },
          { blob6: "8", lpViews: "0", lpClicks: "0" },
        ]),
      ),
    ).toEqual([
      { landingId: "7", lpViews: 4, lpClicks: 2, lpCtr: 50 },
      { landingId: "8", lpViews: 0, lpClicks: 0, lpCtr: null },
    ]);
    // Malformed rows are dropped, never zero-published. A single view can still yield
    // multiple CTA clicks (CTR > 100%), so lpClicks > lpViews is valid, not malformed.
    expect(
      decodeProgressionLandingRows(
        envelope([
          { landingId: "1", lpViews: "2", lpClicks: "1" },
          { blob6: "", lpViews: "2", lpClicks: "1" },
          { blob6: "2", lpViews: "2", lpClicks: "9" }, // CTR 450 is allowed
          { blob6: "3", lpViews: "junk", lpClicks: "1" },
          { blob6: null, lpViews: "1", lpClicks: "1" },
          { landingId: undefined, lpViews: "1", lpClicks: "1" },
          "not-a-row",
        ]),
      ),
    ).toEqual([
      { landingId: "1", lpViews: 2, lpClicks: 1, lpCtr: 50 },
      { landingId: "2", lpViews: 2, lpClicks: 9, lpCtr: 450 },
    ]);
  });

  it("interprets envelope-level refusal as unavailable (statistics missing)", () => {
    expect(decodeProgressionLandingRows({ data: [] })).toEqual([]);
  });

  it("reads via binding with timeout and surfaces binding/query failures", async () => {
    const ready = { data: [{ blob6: "7", lpViews: 2, lpClicks: 1 }], rows: 1, statistics: {} };
    const sql = { query: vi.fn().mockResolvedValue(ready) } as unknown as AnalyticsSQLBinding;
    const result = await readProgressionLandingMetrics(sql, "production", since, { untilISO: until });
    expect(result).toEqual({
      queryState: "ready",
      reason: null,
      rows: [{ landingId: "7", lpViews: 2, lpClicks: 1, lpCtr: 50 }],
    });
    expect(sql.query).toHaveBeenCalledTimes(1);

    const missing = await readProgressionLandingMetrics(undefined, "production", since);
    expect(missing).toMatchObject({ queryState: "unavailable", reason: "binding_missing" });

    const fails = {
      query: vi.fn().mockRejectedValue(new Error("boom")),
    } as unknown as AnalyticsSQLBinding;
    const failed = await readProgressionLandingMetrics(fails, "production", since);
    expect(failed).toMatchObject({ queryState: "unavailable", reason: "query_failed" });

    vi.useFakeTimers();
    const never = {
      query: vi.fn().mockImplementation(() => new Promise(() => {})),
    } as unknown as AnalyticsSQLBinding;
    const timedOut = readProgressionLandingMetrics(never, "production", since, { untilISO: until });
    const timer = setTimeout(() => {}, 0);
    await vi.advanceTimersByTimeAsync(PROGRESSION_LANDING_QUERY_TIMEOUT_MS + 10);
    clearTimeout(timer);
    expect(await timedOut).toMatchObject({ queryState: "unavailable", reason: "timeout" });
  });

  it("executes the generated SQL locally for landing-grouped semantics", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`CREATE TABLE progression_events (
        timestamp TEXT, index1 TEXT, blob1 TEXT, blob2 TEXT, blob6 TEXT, blob12 TEXT, double2 INTEGER
      )`);
      const insert = db.prepare("INSERT INTO progression_events VALUES (?, ?, ?, ?, ?, ?, ?)");
      const row = {
        timestamp: since,
        campaign: "1",
        schema: "progression.v1",
        kind: "offer_visit",
        landing: "7",
        generation: "trusted-generation",
        fromLanding: 1,
      };
      const add = (changes: Partial<typeof row> = {}) => {
        const event = { ...row, ...changes };
        insert.run(
          event.timestamp,
          event.campaign,
          event.schema,
          event.kind,
          event.landing,
          event.generation,
          event.fromLanding,
        );
      };
      // Landing 7: 1 landing_view + 2 CTA clicks (fromLanding=1)
      add({ kind: "landing_view", fromLanding: 0 });
      add();
      add();
      // Landing 8: 1 landing_view + 1 direct offer visit (fromLanding=0 → not a CTA click)
      add({ landing: "8", kind: "landing_view", fromLanding: 0 });
      add({ landing: "8", fromLanding: 0 });
      // Probe generation must be excluded.
      add({ generation: "probe:accepted", kind: "landing_view", fromLanding: 0 });
      add({ generation: "probe:accepted" });
      // Out-of-window.
      add({ timestamp: until });
      add({ timestamp: "2026-11-08T23:59:59.999Z" });
      const built = buildProgressionLandingQuery("production", since, { untilISO: until });
      const sql = built.query.replace(/FROM events\.analyticsEngine\."[^"]+"/, "FROM progression_events");
      const rows = db.prepare(sql).all(built.params as never) as Array<Record<string, unknown>>;
      expect(decodeProgressionLandingRows({ data: rows, rows: rows.length, statistics: {} })).toEqual([
        { landingId: "7", lpViews: 1, lpClicks: 2, lpCtr: 200 },
        { landingId: "8", lpViews: 1, lpClicks: 0, lpCtr: 0 },
      ]);
    } finally {
      db.close();
    }
  });
});
