import { afterEach, describe, expect, it, vi } from "vitest";
import { inspectProgression, progressionDataset, PROGRESSION_QUERY_TIMEOUT_MS } from "./progression-query";

const now = Date.parse("2026-11-10T00:05:00.000Z");
const valid = (
  events: number | string = 0,
  landingViews: number | string | null = 0,
  offerVisits: number | string | null = 0,
) => ({
  data: [{ events, landingViews, offerVisits }],
  rows: 1,
  statistics: { elapsed_ms: 4, rows_read: 2, bytes_read: 200 },
});
const env = (query = vi.fn().mockResolvedValue(valid()), environment = "preview") => ({
  ENVIRONMENT: environment,
  ANALYTICS_SQL: { query },
  PROGRESSION_AE: { writeDataPoint: vi.fn() },
});

afterEach(() => vi.useRealTimers());

describe("bounded Analytics SQL progression inspection", () => {
  it.each(["prod", "staging"])("uses the production dataset only for %s", async (name) => {
    const e = env(undefined, name);
    const out = await inspectProgression(e as never, undefined, now);
    expect(out).toMatchObject({
      queryState: "ready",
      captureState: "not_enabled",
      datasetRole: "production",
      reason: null,
    });
    expect(e.ANALYTICS_SQL.query.mock.calls[0][0].query).toContain(
      'events.analyticsEngine."keitaro_progression_events"',
    );
  });

  it("binds only a fixed five minute window and v1 event kinds on Preview", async () => {
    const e = env();
    await inspectProgression(e as never, undefined, now);
    const q = e.ANALYTICS_SQL.query.mock.calls[0][0];
    expect(q.query).toContain('events.analyticsEngine."keitaro_progression_events_preview"');
    expect(q.query).toContain("COUNT()");
    expect(q.query).toContain("timestamp >= $since AND timestamp < $until");
    expect(q.query).not.toMatch(/accountTag|_sample_interval|keitaro_click_events/);
    expect(q.params).toMatchObject({
      since: "2026-11-10T00:00:00.000Z",
      until: "2026-11-10T00:05:00.000Z",
      schema: "progression.v1",
      landing: "landing_view",
      offer: "offer_visit",
    });
    expect(e.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
  });

  it("checks exactly the generated Preview probe without claiming delivery or enabled capture", async () => {
    const query = vi.fn().mockResolvedValue(valid("2", "1", "1"));
    const out = await inspectProgression(env(query) as never, "63bbce50-868b-4a2b-b02f-a44b9ddedbd0", now);
    expect(out).toMatchObject({
      queryState: "ready",
      captureState: "not_enabled",
      probe: { state: "visible", landingViews: 1, offerVisits: 1 },
    });
    expect(query.mock.calls[0][0].params.generation).toBe("probe:63bbce50-868b-4a2b-b02f-a44b9ddedbd0");
    expect(query.mock.calls[0][0].query).toContain("blob12 = $generation");
  });

  it.each([
    [1, 1, 0, "pending"],
    [1, 0, 1, "pending"],
    [5, 2, 3, "visible"],
  ])(
    "requires both kinds, not exact counts, for probe visibility (%s events)",
    async (events, landing, offer, state) => {
      const out = await inspectProgression(
        env(vi.fn().mockResolvedValue(valid(events, landing, offer))) as never,
        "63bbce50-868b-4a2b-b02f-a44b9ddedbd0",
        now,
      );
      expect(out).toMatchObject({
        queryState: "ready",
        captureState: "not_enabled",
        probe: { state, landingViews: landing, offerVisits: offer },
      });
    },
  );

  it.each([
    ["preview", "bad"],
    ["prod", "63bbce50-868b-4a2b-b02f-a44b9ddedbd0"],
    ["staging", "63bbce50-868b-4a2b-b02f-a44b9ddedbd0"],
  ])("rejects invalid helper probe context in %s before SQL access", async (name, probe) => {
    const e = env(undefined, name);
    expect(await inspectProgression(e as never, probe, now)).toMatchObject({
      queryState: "unavailable",
      reason: "invalid_probe",
    });
    expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
    expect(e.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
  });

  it("treats a successfully queried zero count with SQL-null sums as empty, not missing data", async () => {
    const out = await inspectProgression(
      env(vi.fn().mockResolvedValue(valid(0, null, null))) as never,
      "63bbce50-868b-4a2b-b02f-a44b9ddedbd0",
      now,
    );
    expect(out).toMatchObject({ queryState: "ready", probe: { state: "pending", landingViews: 0, offerVisits: 0 } });
  });

  it.each(["", "production", "local-dev", "unknown", "Preview", "prod;DROP", undefined])(
    "fails closed for environment %s",
    async (name) => {
      const e = env(undefined, name);
      expect(progressionDataset(name)).toBeNull();
      expect(await inspectProgression({ ...e, ENVIRONMENT: name } as never, undefined, now)).toMatchObject({
        queryState: "unavailable",
        reason: "environment_unknown",
        datasetRole: null,
      });
      expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
    },
  );

  it.each(["ANALYTICS_SQL", "PROGRESSION_AE"])("does not query when %s binding is missing", async (binding) => {
    const e = env();
    expect(await inspectProgression({ ...e, [binding]: undefined } as never, undefined, now)).toMatchObject({
      queryState: "unavailable",
      reason: "binding_missing",
    });
    expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });

  it.each(["ANALYTICS_SQL", "PROGRESSION_AE"])(
    "does not query when %s binding has an invalid shape",
    async (binding) => {
      const e = env();
      expect(await inspectProgression({ ...e, [binding]: {} } as never, undefined, now)).toMatchObject({
        queryState: "unavailable",
        reason: "binding_missing",
      });
      expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
    },
  );

  it.each([
    {},
    { data: [] },
    { data: null },
    { data: [{ events: 0, landingViews: 0, offerVisits: 0 }] },
    valid(-1),
    valid(""),
    valid("NaN"),
    valid(Infinity),
    valid(1, null, 1),
    valid(2, 2, 2),
    { ...valid(), rows: 2 },
    { ...valid(), statistics: {} },
  ])("rejects invalid query envelopes instead of publishing zero %j", async (response) => {
    expect(await inspectProgression(env(vi.fn().mockResolvedValue(response)) as never, undefined, now)).toMatchObject({
      queryState: "unavailable",
      reason: "invalid_response",
    });
  });

  it.each([
    new Error("dataset not materialized secret TOKEN"),
    Object.assign(new Error("permission secret"), { retryable: true }),
    { status: 403, message: "private" },
  ])("does not expose or guess platform errors and never retries", async (failure) => {
    const query = vi.fn().mockRejectedValue(failure);
    const result = await inspectProgression(env(query) as never, undefined, now);
    expect(result).toMatchObject({ queryState: "unavailable", reason: "query_failed", captureState: "not_enabled" });
    expect(JSON.stringify(result)).not.toMatch(/TOKEN|private|permission secret|materialized secret/);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("times out and handles a late rejected query without a retry or unhandled rejection", async () => {
    vi.useFakeTimers();
    const query = vi
      .fn()
      .mockImplementation(
        () =>
          new Promise((_resolve, reject) =>
            setTimeout(() => reject(new Error("late secret")), PROGRESSION_QUERY_TIMEOUT_MS + 50),
          ),
      );
    const pending = inspectProgression(env(query) as never, undefined, now);
    await vi.advanceTimersByTimeAsync(PROGRESSION_QUERY_TIMEOUT_MS);
    expect(await pending).toMatchObject({ queryState: "unavailable", reason: "timeout" });
    await vi.advanceTimersByTimeAsync(100);
    expect(query).toHaveBeenCalledTimes(1);
  });
});
