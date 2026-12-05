import { beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { backfillCampaignFlows } from "../lib/campaign-flows";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { progressionSummarySchema } from "../../shared/progression-report-contract";

const secret = "test-reader-admin-secret-250-000000";
const path = "/api/report/progression";
const diagnostic = "/api/admin/analytics/progression/read-diagnostic";
const probe = "def17dce-eff5-46c9-86d2-1fd9f50da6e9";
const range = { since_iso: "2026-11-09T20:38:00.000Z", until_iso: "2026-11-09T20:40:00.000Z" };
const search = new URLSearchParams({ campaign_id: "1", flow_id: "2", ...range }).toString();
let authorization: string;
beforeAll(async () => {
  authorization = `Bearer ${(await signJwt("admin", secret)).token}`;
});

function env(environment = "prod") {
  const first = vi.fn().mockResolvedValue({ id: "2", campaign_id: "1" });
  const all = vi.fn().mockResolvedValue({ success: true, results: [] });
  const bind = vi.fn().mockReturnValue({ first, all });
  const prepare = vi.fn().mockReturnValue({ bind });
  return {
    ADMIN_JWT_SECRET: secret,
    ENVIRONMENT: environment,
    CF_VERSION_METADATA: {
      id: "11111111-1111-4111-8111-111111111111",
      tag: `gh-${"a".repeat(40)}`,
      timestamp: "2026-11-10T00:00:00Z",
    },
    ADMIN_RATE_LIMITER: { limit: vi.fn().mockResolvedValue({ success: true }) },
    DB: { prepare, withSession: vi.fn(() => ({ prepare })) },
    ANALYTICS_SQL: {
      query: vi.fn().mockResolvedValue({
        data: [{ events: 2, lpViews: 1, lpClicks: 1, offerVisits: 1 }],
        rows: 1,
        statistics: { elapsed_ms: 1, rows_read: 2, bytes_read: 100 },
      }),
    },
    PROGRESSION_AE: { writeDataPoint: vi.fn() },
    CLICK_AE: { writeDataPoint: vi.fn() },
    DOMAIN_CONFIG_CACHE: { get: vi.fn(), put: vi.fn() },
    first,
    bind,
  };
}
const request = (e: ReturnType<typeof env>, url = `${path}?${search}`, headers: HeadersInit = { authorization }) =>
  app.request(url, { headers }, e as never);

describe("#250 single Flow reader boundary", () => {
  it("verifies real integer D1 membership and rejects archived or mismatched resources", async () => {
    const DB = await createTestD1();
    const e = env();
    try {
      DB.raw.prepare("INSERT INTO campaigns (id, name) VALUES (1, 'Reader campaign'), (3, 'Other campaign')").run();
      DB.raw.prepare("INSERT INTO flows (id, campaign_id, name) VALUES (2, '1', 'Reader Flow')").run();
      // Campaign membership is the shared association rule; a Flow row alone no longer grants it.
      await backfillCampaignFlows(DB);
      const read = (query = search) =>
        app.request(`${path}?${query}`, { headers: { authorization } }, {
          ...e,
          DB: { ...DB, withSession: () => DB },
        } as never);
      const success = await read();
      expect(success.status).toBe(200);
      expect(await success.json()).toMatchObject({
        ok: true,
        summary: { scope: { campaignId: "1", flowId: "2" }, capture: { state: "not_enabled" } },
      });
      expect((await read(search.replace("campaign_id=1", "campaign_id=3"))).status).toBe(404);
      DB.raw.prepare("UPDATE flows SET archived_at = '2026-11-10' WHERE id = 2").run();
      expect((await read()).status).toBe(404);
      DB.raw.prepare("UPDATE flows SET archived_at = NULL WHERE id = 2").run();
      DB.raw.prepare("UPDATE campaigns SET archived_at = '2026-11-10' WHERE id = 1").run();
      expect((await read()).status).toBe(404);
      expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
      expect(e.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
      expect(e.CLICK_AE.writeDataPoint).not.toHaveBeenCalled();
    } finally {
      DB.close();
    }
  });
  it("does not accept a malformed or wrong-scope resource result as known disabled capture", async () => {
    for (const row of [{}, { id: "3", campaign_id: "1" }, { id: "2", campaign_id: "9" }]) {
      const e = env();
      e.first.mockResolvedValue(row as never);
      const response = await request(e);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ ok: false, code: "scope_unavailable" });
      expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
    }
  });
  it("treats a malformed limiter result as unavailable, not a valid denial", async () => {
    const e = env();
    e.ADMIN_RATE_LIMITER.limit.mockResolvedValue({} as never);
    expect((await request(e)).status).toBe(503);
    expect(e.DB.prepare).not.toHaveBeenCalled();
  });
  it("authenticates before parsing or touching resources", async () => {
    const e = env();
    const response = await request(e, `${path}?sql=SELECT`, {});
    expect(response.status).toBe(401);
    expect(e.DB.prepare).not.toHaveBeenCalled();
    expect(e.ADMIN_RATE_LIMITER.limit).not.toHaveBeenCalled();
    expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });

  it.each([
    "",
    search + "&flow_id=2",
    search + "&sql=SELECT",
    search + "&dataset=x",
    search + "&generation=x",
    search + "&probe_id=" + probe,
    search.replace("campaign_id=1", "campaign_id=01"),
    search.replace("flow_id=2", "flow_id=2%27OR1%3D1"),
    search.replace("since_iso=2026-11-09T20%3A38%3A00.000Z", "since_iso=2026-11-09T20%3A38%3A00Z"),
    new URLSearchParams({
      campaign_id: "1",
      flow_id: "2",
      since_iso: "2026-01-01T00:00:00.000Z",
      until_iso: "2026-02-02T00:00:00.000Z",
    }).toString(),
    new URLSearchParams({
      campaign_id: "1",
      flow_id: "2",
      since_iso: range.until_iso,
      until_iso: range.since_iso,
    }).toString(),
    new URLSearchParams({
      campaign_id: "1",
      flow_id: "2",
      since_iso: range.since_iso,
      until_iso: "2099-11-10T00:00:00.000Z",
    }).toString(),
  ])("rejects invalid/ambiguous input before limiter, D1 or AE: %s", async (query) => {
    const e = env();
    const response = await request(e, `${path}?${query}`);
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(e.ADMIN_RATE_LIMITER.limit).not.toHaveBeenCalled();
    expect(e.DB.prepare).not.toHaveBeenCalled();
    expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });

  it.each(["prod", "staging", "preview"])(
    "returns explicit unknown metrics without AE or writer calls in %s",
    async (environment) => {
      const e = env(environment);
      const response = await request(e);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body = await response.json();
      expect(body).toMatchObject({
        ok: true,
        summary: {
          version: "progression-report.v1",
          schema: "progression.v1",
          scope: { campaignId: "1", flowId: "2" },
          requestedRange: { since: range.since_iso, until: range.until_iso },
          queryState: "not_queried",
          source: null,
          dataAsOf: null,
          capture: { state: "not_enabled", generation: null, evidence: null },
          coverage: {
            complete: false,
            coveredIntervals: [],
            missingIntervals: [{ since: range.since_iso, until: range.until_iso, reason: "capture_not_enabled" }],
          },
        },
      });
      for (const metric of Object.values((body as { summary: { metrics: Record<string, unknown> } }).summary.metrics))
        expect(metric).toEqual({ value: null, state: "not_enabled", reason: "capture_not_enabled" });
      expect(e.ADMIN_RATE_LIMITER.limit).toHaveBeenCalledWith({ key: expect.stringMatching(/^report-progression:.+/) });
      // Campaign first: the membership rule joins campaigns on the request Campaign, then matches
      // the Flow — the mirror column is no longer part of the predicate.
      expect(e.bind).toHaveBeenCalledWith("1", "2");
      expect(e.DB.prepare.mock.calls[0][0]).toMatch(/SELECT[\s\S]+flows[\s\S]+campaigns[\s\S]+archived_at/i);
      expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
      expect(e.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
      expect(e.CLICK_AE.writeDataPoint).not.toHaveBeenCalled();
      expect(e.DOMAIN_CONFIG_CACHE.get).not.toHaveBeenCalled();
      expect(e.DOMAIN_CONFIG_CACHE.put).not.toHaveBeenCalled();
    },
  );

  it("does not infer membership from caller IDs", async () => {
    const e = env();
    e.first.mockResolvedValue(null);
    expect((await request(e)).status).toBe(404);
    expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });

  it.each(["unknown", "production", ""])(
    "fails unknown environment %s instead of disabled-success",
    async (environment) => {
      const e = env(environment);
      const response = await request(e);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        ok: false,
        code: "environment_unknown",
        summary: { capture: { state: "unavailable" } },
      });
      expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
    },
  );

  it.each(["ANALYTICS_SQL", "DB", "ADMIN_RATE_LIMITER"])("does not hide missing %s as not_enabled", async (binding) => {
    const e = env();
    const response = await app.request(`${path}?${search}`, { headers: { authorization } }, {
      ...e,
      [binding]: undefined,
    } as never);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ ok: false, summary: { capture: { state: "unavailable" } } });
    expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });

  it("returns safe failures, no retries and a dedicated limiter", async () => {
    const e = env();
    e.ADMIN_RATE_LIMITER.limit.mockResolvedValue({ success: false });
    const limited = await request(e);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    expect(e.DB.prepare).not.toHaveBeenCalled();
    e.ADMIN_RATE_LIMITER.limit.mockRejectedValue(new Error("private limiter secret"));
    const failed = await request(e);
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toMatch(/private|secret/);
    expect(e.DB.prepare).not.toHaveBeenCalled();
    e.ADMIN_RATE_LIMITER.limit.mockResolvedValue({ success: true });
    e.first.mockRejectedValue(new Error("SQL private token"));
    const dbFailed = await request(e);
    expect(dbFailed.status).toBe(503);
    expect(await dbFailed.text()).not.toMatch(/SQL|private|token/);
    expect(e.first).toHaveBeenCalledTimes(1);
  });

  it("returns unavailable scope after one second of stalled membership without querying capture or AE later", async () => {
    const e = env();
    let start!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    let release!: (value: { id: string; campaign_id: string }) => void;
    e.first.mockImplementation(() => {
      start();
      return new Promise((resolve) => {
        release = resolve;
      });
    });
    vi.useFakeTimers();
    try {
      let settled = false;
      const result = Promise.resolve(request(e)).then((response) => {
        settled = true;
        return response;
      });
      await started;
      await vi.advanceTimersByTimeAsync(999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      const response = await result;
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body = (await response.json()) as { code: string; summary: unknown };
      expect(body.code).toBe("scope_unavailable");
      const summary = progressionSummarySchema.parse(body.summary);
      expect(summary.capture.state).toBe("unavailable");
      expect(Object.values(summary.metrics).every((metric) => metric.value === null)).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      release({ id: "2", campaign_id: "1" });
      await vi.advanceTimersByTimeAsync(1);
      expect(e.first).toHaveBeenCalledTimes(1);
      expect(e.DB.withSession).not.toHaveBeenCalled();
      expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
      expect(e.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
      expect(e.CLICK_AE.writeDataPoint).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["success", "rejection"])("clears the membership deadline after query %s", async (outcome) => {
    const e = env();
    if (outcome === "rejection") e.first.mockRejectedValue(new Error("private membership rejection"));
    vi.useFakeTimers();
    try {
      const response = await request(e);
      expect(response.status).toBe(outcome === "success" ? 200 : 503);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("#250 Preview-only read diagnostic", () => {
  const url = `${diagnostic}?${new URLSearchParams({ probe_id: probe, ...range })}`;
  it.each(["prod", "staging", "unknown"])(
    "returns404 in %s before query parsing/limiter/resources",
    async (environment) => {
      const e = env(environment);
      expect((await request(e, diagnostic + "?sql=arbitrary")).status).toBe(404);
      expect(e.ADMIN_RATE_LIMITER.limit).not.toHaveBeenCalled();
      expect(e.DB.prepare).not.toHaveBeenCalled();
      expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
    },
  );
  it("authenticates even in Preview", async () => {
    const e = env("preview");
    expect((await request(e, url, {})).status).toBe(401);
    expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });
  it.each([
    "?probe_id=invalid",
    "?" + new URLSearchParams({ probe_id: crypto.randomUUID(), ...range }),
    "?" + new URLSearchParams({ probe_id: probe, ...range, generation: "arbitrary" }),
    "?" + new URLSearchParams({ probe_id: probe, since_iso: "2026-11-09T20:00:00.000Z", until_iso: range.until_iso }),
    "?" + new URLSearchParams({ probe_id: probe, ...range }) + "&probe_id=" + probe,
  ])("rejects diagnostic scope injection before resources %s", async (query) => {
    const e = env("preview");
    expect((await request(e, diagnostic + query)).status).toBe(400);
    expect(e.ADMIN_RATE_LIMITER.limit).not.toHaveBeenCalled();
    expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });
  it("compares identical scope/time/generation params with only full-prefix exclusion changed", async () => {
    const e = env("preview");
    e.ANALYTICS_SQL.query
      .mockResolvedValueOnce({
        data: [{ events: 2, lpViews: 1, lpClicks: 1, offerVisits: 1 }],
        rows: 1,
        statistics: { elapsed_ms: 1, rows_read: 2, bytes_read: 100 },
      })
      .mockResolvedValueOnce({
        data: [{ events: 0, lpViews: null, lpClicks: null, offerVisits: null }],
        rows: 1,
        statistics: { elapsed_ms: 1, rows_read: 2, bytes_read: 100 },
      });
    const response = await request(e, url);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      ok: true,
      synthetic: true,
      captureState: "not_enabled",
      reason: "capture_not_enabled",
      probeId: probe,
      scope: { campaignId: "24600000000000000001", flowId: "24600000000000000002" },
      include: { queryState: "ready", aggregate: { events: 2, lpViews: 1, lpClicks: 1, offerVisits: 1 } },
      exclude: { queryState: "ready", aggregate: { events: 0, lpViews: 0, lpClicks: 0, offerVisits: 0 } },
      workerVersion: { id: "11111111-1111-4111-8111-111111111111" },
    });
    expect(e.ANALYTICS_SQL.query).toHaveBeenCalledTimes(2);
    const [include, exclude] = e.ANALYTICS_SQL.query.mock.calls.map(([query]) => query);
    expect(include.params).toEqual(exclude.params);
    expect(exclude.query.replace("\n  AND blob12 NOT LIKE $probePrefix", "")).toBe(include.query);
    expect(exclude.params.probePrefix).toBe("probe:%");
    expect(exclude.params.generation).toBe(`probe:${probe}`);
    expect(e.DB.prepare).not.toHaveBeenCalled();
    expect(e.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
    expect(e.CLICK_AE.writeDataPoint).not.toHaveBeenCalled();
  });
});

describe("#465 per-landing LP metrics route", () => {
  const landingPath = `${path}/landings`;
  const landingQuery = new URLSearchParams({ since_iso: range.since_iso, until_iso: range.until_iso }).toString();

  function landingEnv() {
    const e = env();
    e.ANALYTICS_SQL.query = vi.fn().mockResolvedValue({
      data: [
        { landingId: "7", lpViews: 4, lpClicks: 2 },
        { landingId: "8", lpViews: 0, lpClicks: 0 },
      ],
      rows: 2,
      statistics: { elapsed_ms: 1, rows_read: 2, bytes_read: 80 },
    });
    return e;
  }

  it("returns per-landing LP metrics across flows/campaigns", async () => {
    const e = landingEnv();
    const response = await app.request(`${landingPath}?${landingQuery}`, { headers: { authorization } }, e as never);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      since: range.since_iso,
      rows: [
        { landingId: "7", lpViews: 4, lpClicks: 2, lpCtr: 50 },
        { landingId: "8", lpViews: 0, lpClicks: 0, lpCtr: null },
      ],
    });
    expect(e.DB.prepare).not.toHaveBeenCalled();
    expect(e.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
    expect(e.CLICK_AE.writeDataPoint).not.toHaveBeenCalled();
  });

  it("accepts an optional campaign_id scope and forwards it to the query", async () => {
    const e = landingEnv();
    const response = await app.request(
      `${landingPath}?${new URLSearchParams({ ...range, campaign_id: "42" })}`,
      { headers: { authorization } },
      e as never,
    );
    expect(response.status).toBe(200);
    const [query] = e.ANALYTICS_SQL.query.mock.calls[0];
    expect(query.params.campaignId).toBe("42");
    expect(query.query).toMatch(/index1 = \$campaignId/);
  });

  it("rejects malformed query params before touching limiter/resources", async () => {
    const e = env();
    for (const query of [
      "?since_iso=2026-11-09T20:38:00.000Z&until_iso=junk",
      "?since_iso=junk&until_iso=2026-11-09T20:40:00.000Z",
      "?since_iso=2026-11-10T00:00:00.000Z&until_iso=2026-11-09T20:40:00.000Z",
      `?${landingQuery}&sql=SELECT`,
      `?${landingQuery}&campaign_id=abc`,
      "?until_iso=2026-11-09T20:40:00.000Z",
    ]) {
      const response = await app.request(`${landingPath}${query}`, { headers: { authorization } }, e as never);
      expect(response.status).toBe(400);
    }
    expect(e.ADMIN_RATE_LIMITER.limit).not.toHaveBeenCalled();
    expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });

  it("returns 401 without auth and does not query", async () => {
    const e = env();
    const response = await app.request(`${landingPath}?${landingQuery}`, {}, e as never);
    expect(response.status).toBe(401);
    expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
    expect(e.ADMIN_RATE_LIMITER.limit).not.toHaveBeenCalled();
  });

  it("relays query failure and rate limiting honestly", async () => {
    const e = env();
    e.ANALYTICS_SQL.query = vi.fn().mockRejectedValue(new Error("boom"));
    const failed = await app.request(`${landingPath}?${landingQuery}`, { headers: { authorization } }, e as never);
    expect(failed.status).toBe(503);
    expect(await failed.json()).toMatchObject({ ok: false, code: "query_failed" });

    const e2 = env();
    e2.ADMIN_RATE_LIMITER.limit.mockResolvedValue({ success: false } as never);
    const limited = await app.request(`${landingPath}?${landingQuery}`, { headers: { authorization } }, e2 as never);
    expect(limited.status).toBe(429);
    expect(e2.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });
});
