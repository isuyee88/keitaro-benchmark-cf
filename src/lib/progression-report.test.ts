import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-ignore Worker typecheck excludes Node types; vitest runs this in Node.
const { DatabaseSync } = await import("node:sqlite");
import {
  buildProgressionAggregateQuery,
  decodeProgressionAggregate,
  deriveProgressionMetrics,
  readProgressionAggregate,
  PROGRESSION_REPORT_TIMEOUT_MS,
} from "./progression-report";

const scope = { campaignId: "12", flowId: "34" };
const range = { since: "2026-11-09T00:00:00.000Z", until: "2026-11-10T00:00:00.000Z" };
const valid = (events: unknown = 3, lpViews: unknown = 1, lpClicks: unknown = 1, offerVisits: unknown = 2) => ({
  data: [{ events, lpViews, lpClicks, offerVisits }],
  rows: 1,
  statistics: { elapsed_ms: 2, rows_read: 4, bytes_read: 100 },
});
afterEach(() => vi.useRealTimers());

describe("#250 actual single aggregate reader", () => {
  it("executes the generated WHERE/CASE semantics for scope, half-open time, direct offers and every probe prefix", () => {
    // SQLite exercises the generated relational expressions locally. Only the
    // platform-specific table reference changes; this is not cloud acceptance.
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`CREATE TABLE progression_events (
        timestamp TEXT, index1 TEXT, blob5 TEXT, blob1 TEXT, blob2 TEXT, blob12 TEXT, double2 INTEGER
      )`);
      const insert = db.prepare("INSERT INTO progression_events VALUES (?, ?, ?, ?, ?, ?, ?)");
      const row = {
        timestamp: range.since,
        campaign: scope.campaignId,
        flow: scope.flowId,
        schema: "progression.v1",
        kind: "offer_visit",
        generation: "trusted-generation",
        fromLanding: 1,
      };
      const add = (changes: Partial<typeof row> = {}) => {
        const event = { ...row, ...changes };
        insert.run(
          event.timestamp,
          event.campaign,
          event.flow,
          event.schema,
          event.kind,
          event.generation,
          event.fromLanding,
        );
      };
      add({ kind: "landing_view", fromLanding: 0 });
      add();
      add(); // A repeated CTA observation is still a separate server event.
      add({ fromLanding: 0 }); // Direct Offer visits do not increment LP clicks.
      for (const changes of [
        { timestamp: range.until },
        { timestamp: "2026-11-08T23:59:59.999Z" },
        { campaign: "13" },
        { flow: "35" },
        { schema: "progression.v2" },
        { kind: "unknown" },
        { generation: "other-generation" },
      ])
        add(changes);
      const probeGenerations = ["probe:accepted-uuid", "probe:another-uuid"];
      for (const generation of probeGenerations) {
        add({ generation, kind: "landing_view", fromLanding: 0 });
        add({ generation });
      }
      const execute = (generation: string, policy: "business" | "probe_include" | "probe_exclude" = "business") => {
        const built = buildProgressionAggregateQuery("preview", scope, range, generation, policy);
        const sql = built.query.replace(/FROM events\.analyticsEngine\."[^"]+"/, "FROM progression_events");
        return (
          db
            .prepare(sql)
            // @ts-ignore Worker typecheck excludes Node types; vitest runs this in Node.
            .get((built.params ?? {}) as unknown as Record<string, import("node:sqlite").SQLInputValue>)
        );
      };
      expect(execute("trusted-generation")).toMatchObject({ events: 4, lpViews: 1, lpClicks: 2, offerVisits: 3 });
      for (const generation of probeGenerations) {
        expect(execute(generation)).toMatchObject({ events: 0, lpViews: null, lpClicks: null, offerVisits: null });
        expect(execute(generation, "probe_include")).toMatchObject({
          events: 2,
          lpViews: 1,
          lpClicks: 1,
          offerVisits: 1,
        });
        expect(execute(generation, "probe_exclude")).toMatchObject({
          events: 0,
          lpViews: null,
          lpClicks: null,
          offerVisits: null,
        });
      }
    } finally {
      db.close();
    }
  });
  it("uses one fixed-schema/time/scope parameterized aggregate and excludes all probe generations before aggregation", () => {
    const query = buildProgressionAggregateQuery("production", scope, range, "trusted-generation");
    expect(query.params).toEqual({
      ...scope,
      ...range,
      schema: "progression.v1",
      landing: "landing_view",
      offer: "offer_visit",
      generation: "trusted-generation",
      probePrefix: "probe:%",
    });
    expect(query.query).toMatch(/COUNT\(\) AS events/);
    expect(query.query).toMatch(/SUM\(CASE WHEN blob2 = \$offer AND double2 = 1 THEN 1 ELSE 0 END\) AS lpClicks/);
    expect(query.query).toMatch(/index1 = \$campaignId AND blob5 = \$flowId/);
    expect(query.query).toMatch(/blob12 NOT LIKE \$probePrefix[\s\S]+LIMIT 1/);
    expect(query.query).toContain('events.analyticsEngine."keitaro_progression_events"');
    expect(query.query).not.toMatch(/CLICK|accountTag|_sample_interval|ROUND|COALESCE|DISTINCT|GROUP BY|OFFSET/);
  });

  it("decodes weighted fractions without rounding and allows repeat CTA ratios over100%", () => {
    const aggregate = decodeProgressionAggregate(valid("4.5", "1.25", "2.5", "3.25"));
    expect(aggregate).toMatchObject({ aggregate: { events: 4.5, lpViews: 1.25, lpClicks: 2.5, offerVisits: 3.25 } });
    expect(deriveProgressionMetrics(aggregate!.aggregate)).toEqual({
      lpViews: 1.25,
      lpClicks: 2.5,
      lpCtr: 200,
      offerVisits: 3.25,
    });
  });
  it("handles direct-offer observations and empty success without manufacturing a CTR", () => {
    expect(deriveProgressionMetrics(decodeProgressionAggregate(valid(2, 0, 0, 2))!.aggregate)).toEqual({
      lpViews: 0,
      lpClicks: 0,
      lpCtr: null,
      offerVisits: 2,
    });
    expect(decodeProgressionAggregate(valid(0, null, null, null))).toMatchObject({
      aggregate: { events: 0, lpViews: 0, lpClicks: 0, offerVisits: 0 },
    });
  });
  it.each([
    {},
    { data: [] },
    { ...valid(), rows: "1" },
    { ...valid(), rows: 2 },
    { ...valid(), statistics: {} },
    { ...valid(), data: [{ events: 0, lpViews: 0, offerVisits: 0 }] },
    valid(2, 1, 2, 1),
    valid(1, 1, 0, 1),
    valid(1, null, 0, 1),
    valid(-1),
    valid(Infinity),
    valid(""),
    valid("0x01"),
    valid("NaN"),
    valid(1, " 0", 0, 1),
    valid(0, null, 1, null),
    { ...valid(), statistics: { elapsed_ms: -1, rows_read: 1, bytes_read: 1 } },
  ])("rejects malformed/inconsistent envelopes instead of returning0: %j", (input) => {
    expect(decodeProgressionAggregate(input)).toBeNull();
  });
  it("executes exactly one query, returns decoded statistics and never retries", async () => {
    const query = vi.fn().mockResolvedValue(valid());
    const result = await readProgressionAggregate({ query } as never, "preview", scope, range, "trusted-generation");
    expect(result).toMatchObject({
      queryState: "ready",
      reason: null,
      aggregate: { events: 3, lpViews: 1, lpClicks: 1, offerVisits: 2 },
      statistics: { elapsed_ms: 2, rows_read: 4, bytes_read: 100 },
    });
    expect(query).toHaveBeenCalledTimes(1);
    query.mockRejectedValue(new Error("private SQL account token"));
    const failure = await readProgressionAggregate({ query } as never, "preview", scope, range, "trusted-generation");
    expect(failure).toEqual({ queryState: "unavailable", reason: "query_failed", aggregate: null, statistics: null });
    expect(JSON.stringify(failure)).not.toMatch(/private|token|account/);
    expect(query).toHaveBeenCalledTimes(2);
  });
  it("does not accept malformed successful envelopes as zeros", async () => {
    const query = vi.fn().mockResolvedValue({});
    expect(
      await readProgressionAggregate({ query } as never, "production", scope, range, "trusted-generation"),
    ).toMatchObject({ queryState: "unavailable", reason: "invalid_response", aggregate: null });
  });
  it("bounds HTTP waiting to4s and consumes a late rejection without retry", async () => {
    vi.useFakeTimers();
    const query = vi
      .fn()
      .mockImplementation(
        () => new Promise((_resolve, reject) => setTimeout(() => reject(new Error("late private")), 4050)),
      );
    const pending = readProgressionAggregate({ query } as never, "preview", scope, range, "trusted-generation");
    await vi.advanceTimersByTimeAsync(PROGRESSION_REPORT_TIMEOUT_MS);
    expect(await pending).toMatchObject({ queryState: "unavailable", reason: "timeout", aggregate: null });
    await vi.advanceTimersByTimeAsync(100);
    expect(query).toHaveBeenCalledTimes(1);
  });
});
