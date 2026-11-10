import { afterEach, describe, expect, it, vi } from "vitest";
import { progressionResponseSchema } from "../../../shared/progression-report-contract";
import { progressionReportFixture } from "../../../shared/testing/progression-report-fixture";
import {
  fetchProgressionSummary,
  formatProgressionMetric,
  parseProgressionResponse,
  progressionQueryKey,
  progressionRequestRange,
  progressionStateLabel,
} from "./progression";

const request = { campaignId: "1", flowId: "2", since: "2026-11-09T00:00:00.000Z", until: "2026-11-10T00:00:00.000Z" };
afterEach(() => vi.unstubAllGlobals());
describe("#250 independent nullable progression decoder", () => {
  it("accepts a successful empty business query awaiting ingestion evidence without turning nulls into zero", () => {
    const fixture = progressionReportFixture(request, "pending");
    const response = {
      ...fixture,
      summary: {
        ...fixture.summary,
        queryState: "ready",
        source: "ae",
        dataAsOf: request.until,
      },
    };
    expect(progressionResponseSchema.safeParse(response).success).toBe(true);
    const decoded = parseProgressionResponse(response, request);
    expect(decoded.capture.state).toBe("pending");
    expect(decoded.metrics.lpViews.value).toBeNull();
    expect(formatProgressionMetric(decoded.metrics.lpViews)).toBe("—");
  });
  it("rejects counts beyond the safe aggregate range in both server and client decoders", () => {
    const response = progressionReportFixture(request, "available", {
      lpViews: Number.MAX_SAFE_INTEGER + 1,
      lpClicks: 0,
      offerVisits: 0,
    });
    expect(progressionResponseSchema.safeParse(response).success).toBe(false);
    expect(() => parseProgressionResponse(response, request)).toThrow();
  });
  it("rejects a JSON array queryState instead of coercing it to a valid partial state", () => {
    const fixture = progressionReportFixture(request, "partial");
    const malformed = { ...fixture, summary: { ...fixture.summary, queryState: ["not_queried"] } };
    expect(progressionResponseSchema.safeParse(malformed).success).toBe(false);
    expect(() => parseProgressionResponse(malformed, request)).toThrow();
  });
  it("never describes an unavailable failure as capture_not_enabled", () => {
    const fixture = progressionReportFixture(request, "unavailable");
    const metric = { value: null, state: "unavailable", reason: "capture_not_enabled" };
    const malformed = {
      ...fixture,
      summary: {
        ...fixture.summary,
        metrics: { lpViews: metric, lpClicks: metric, lpCtr: metric, offerVisits: metric },
      },
    };
    expect(progressionResponseSchema.safeParse(malformed).success).toBe(false);
    expect(() => parseProgressionResponse(malformed, request)).toThrow();
  });
  it.each(["not_enabled", "pending", "partial", "unavailable", "available"] as const)(
    "accepts cross-validated %s fixtures without converting nulls to0",
    (state) => {
      const fixture = progressionReportFixture(request, state);
      expect(progressionResponseSchema.safeParse(fixture).success).toBe(true);
      const decoded = parseProgressionResponse(fixture, request);
      expect(decoded.metrics.lpViews.value).toBe(state === "available" ? 1.25 : null);
      expect(formatProgressionMetric(decoded.metrics.lpViews)).toBe(state === "available" ? "1.25" : "—");
      expect(progressionStateLabel(decoded.capture.state)).toBeTruthy();
    },
  );
  it("distinguishes available0, zero denominator and legitimate ratios over100%", () => {
    const empty = parseProgressionResponse(
      progressionReportFixture(request, "available", { lpViews: 0, lpClicks: 0, offerVisits: 0 }),
      request,
    );
    expect(formatProgressionMetric(empty.metrics.lpViews)).toBe("0");
    expect(formatProgressionMetric(empty.metrics.lpCtr, true)).toBe("—");
    expect(empty.metrics.lpCtr.reason).toBe("zero_denominator");
    const repeat = parseProgressionResponse(progressionReportFixture(request, "available"), request);
    expect(formatProgressionMetric(repeat.metrics.lpCtr, true)).toBe("200%");
    expect(formatProgressionMetric({ value: 0.0000125, state: "available", reason: null })).toBe("0.0000125");
  });
  it.each([
    {},
    null,
    { ok: true, summary: {} },
    { ...progressionReportFixture(request), extra: "unknown" },
    { ok: true, summary: { ...progressionReportFixture(request).summary, schema: "progression.v2" } },
    { ok: true, summary: { ...progressionReportFixture(request).summary, source: "ae" } },
    {
      ok: true,
      summary: {
        ...progressionReportFixture(request).summary,
        metrics: {
          ...progressionReportFixture(request).summary.metrics,
          lpViews: { value: 0, state: "not_enabled", reason: "capture_not_enabled" },
        },
      },
    },
    {
      ok: true,
      summary: {
        ...progressionReportFixture(request, "available").summary,
        metrics: {
          ...progressionReportFixture(request, "available").summary.metrics,
          lpViews: { value: "1.25", state: "available", reason: null },
        },
      },
    },
    {
      ok: true,
      summary: {
        ...progressionReportFixture(request, "available").summary,
        metrics: {
          ...progressionReportFixture(request, "available").summary.metrics,
          lpCtr: { value: 50, state: "available", reason: null },
        },
      },
    },
    {
      ok: true,
      summary: {
        ...progressionReportFixture(request).summary,
        coverage: { complete: true, coveredIntervals: [], missingIntervals: [] },
      },
    },
    {
      ok: true,
      summary: {
        ...progressionReportFixture(request).summary,
        sampling: { mode: "exact", weighting: "none", exact: true },
      },
    },
  ])("rejects malformed envelopes and contradictory metadata %j", (fixture) => {
    expect(() => parseProgressionResponse(fixture, request)).toThrow();
    expect(progressionResponseSchema.safeParse(fixture).success).toBe(false);
  });
  it("rejects old scope or time data, even if its own envelope is valid", () => {
    const fixture = progressionReportFixture(request, "available");
    expect(() => parseProgressionResponse(fixture, { ...request, flowId: "3" })).toThrow();
    expect(() => parseProgressionResponse(fixture, { ...request, campaignId: "4" })).toThrow();
    expect(() => parseProgressionResponse(fixture, { ...request, since: "2026-11-09T01:00:00.000Z" })).toThrow();
    expect(() => parseProgressionResponse(fixture, { ...request, until: "2026-11-10T01:00:00.000Z" })).toThrow();
    for (const changed of [
      { ...request, flowId: "3" },
      { ...request, campaignId: "4" },
      { ...request, until: "2026-11-10T01:00:00.000Z" },
    ])
      expect(progressionQueryKey(changed)).not.toEqual(progressionQueryKey(request));
    expect(progressionQueryKey(request)).toContain("progression-report.v1");
    expect(progressionQueryKey(request)).toContain("progression.v1");
  });
  it("freezes canonical positive ranges without shortening or exceeding31days", () => {
    const now = Date.parse(request.until);
    expect(progressionRequestRange("7d", now)).toEqual({ since: "2026-11-03T00:00:00.000Z", until: request.until });
    expect(progressionRequestRange("30d", now)).toEqual({ since: "2026-10-11T00:00:00.000Z", until: request.until });
  });
  it("uses mandatory bounds and strict parsing, without a fallback or implicit retries", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(progressionReportFixture(request)));
    vi.stubGlobal("fetch", fetch);
    expect((await fetchProgressionSummary(request)).capture.state).toBe("not_enabled");
    const url = new URL(fetch.mock.calls[0][0] as string, "https://test.invalid");
    expect(url.pathname).toBe("/api/report/progression");
    expect([...url.searchParams.keys()]).toEqual(["campaign_id", "flow_id", "since_iso", "until_iso"]);
    expect(fetch.mock.calls[0][1]).toMatchObject({ cache: "no-store" });
    fetch.mockResolvedValue(Response.json({ ok: true, summary: {} }));
    await expect(fetchProgressionSummary(request)).rejects.toMatchObject({ code: "invalid_progression_response" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
