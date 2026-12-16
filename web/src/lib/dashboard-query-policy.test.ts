import { describe, expect, it } from "vitest";
import { dashboardStandalonePlan, resolveBootstrapSection } from "./dashboard-query-policy";

const base = {
  bootstrapPending: false,
  bootstrapError: null,
  fallbackEnabled: false,
  needSummary: true,
  needRecent: true,
  compareSinceIso: null,
  campaignsTruncated: false,
  hasBootstrapSummary: true,
  hasBootstrapCompareSummary: true,
  hasBootstrapSeries: true,
  hasBootstrapCompareSeries: true,
  hasBootstrapRecent: true,
  hasBootstrapCampaigns: true,
  cachedCampaigns: false,
  retries: {},
};

describe("dashboard standalone query policy", () => {
  it("does not enable standalone fetches when bootstrap supplies every section", () => {
    expect(dashboardStandalonePlan(base)).toEqual({
      compareSummary: false,
      compareSeries: false,
      campaigns: false,
      summary: false,
      series: false,
      recent: false,
    });
  });

  it("enables only the sections missing from the bootstrap response", () => {
    expect(dashboardStandalonePlan({ ...base, hasBootstrapSummary: false, hasBootstrapCampaigns: false })).toEqual({
      compareSummary: false,
      compareSeries: false,
      campaigns: true,
      summary: true,
      series: false,
      recent: false,
    });
  });

  it("enables the standalone fallback on legacy bootstrap responses", () => {
    expect(
      dashboardStandalonePlan({
        ...base,
        fallbackEnabled: true,
        compareSinceIso: "2026-11-01T00:00:00Z",
        hasBootstrapSummary: false,
        hasBootstrapCompareSummary: false,
        hasBootstrapSeries: false,
        hasBootstrapCompareSeries: false,
        hasBootstrapRecent: false,
        hasBootstrapCampaigns: false,
      }),
    ).toEqual({
      compareSummary: true,
      compareSeries: true,
      campaigns: true,
      summary: true,
      series: true,
      recent: true,
    });
  });

  it("retries and truncated campaigns force their standalone query", () => {
    expect(
      dashboardStandalonePlan({
        ...base,
        retries: { summary: true, series: true, campaigns: true },
        campaignsTruncated: true,
      }),
    ).toMatchObject({
      campaigns: true,
      summary: true,
      series: true,
      recent: false,
      compareSummary: false,
      compareSeries: false,
    });
  });

  it("keeps standalone queries disabled while bootstrap is pending or needs are off", () => {
    expect(
      dashboardStandalonePlan({
        ...base,
        bootstrapPending: true,
        hasBootstrapSummary: false,
        hasBootstrapSeries: false,
        hasBootstrapRecent: false,
        hasBootstrapCampaigns: false,
      }),
    ).toMatchObject({ summary: false, series: false, campaigns: false, recent: false });
    expect(
      dashboardStandalonePlan({
        ...base,
        needSummary: false,
        needRecent: false,
        hasBootstrapSummary: false,
        hasBootstrapRecent: false,
      }),
    ).toMatchObject({ summary: false, recent: false });
  });

  it("keeps cached campaigns from forcing a duplicate standalone fetch", () => {
    expect(dashboardStandalonePlan({ ...base, hasBootstrapCampaigns: false, cachedCampaigns: true })).toMatchObject({
      campaigns: false,
    });
  });
});

describe("resolveBootstrapSection", () => {
  const standalone = (extra: Record<string, unknown> = {}) => ({
    isPending: false,
    isError: false,
    error: null,
    data: ["standalone"],
    ...extra,
  });

  it("returns an empty resolved state when the section is disabled", () => {
    expect(resolveBootstrapSection(false, false, false, null, { ok: true, data: ["boot"] }, standalone())).toEqual({
      isPending: false,
      isError: false,
      error: null,
    });
  });

  it("uses the standalone result when it is enabled", () => {
    expect(
      resolveBootstrapSection(true, true, false, null, { ok: true, data: ["boot"] }, standalone({ data: ["s"] })),
    ).toEqual({ isPending: false, isError: false, error: null, data: ["s"] });
  });

  it("maps bootstrap pending, error, missing and failed sections", () => {
    expect(resolveBootstrapSection(true, false, true, null, undefined, standalone())).toEqual({
      isPending: true,
      isError: false,
      error: null,
    });
    const bootstrapError = new Error("bootstrap failed");
    expect(resolveBootstrapSection(true, false, false, bootstrapError, undefined, standalone())).toEqual({
      isPending: false,
      isError: true,
      error: bootstrapError,
    });
    expect(resolveBootstrapSection(true, false, false, null, undefined, standalone())).toEqual({
      isPending: true,
      isError: false,
      error: null,
    });
    const sectionError = resolveBootstrapSection(
      true,
      false,
      false,
      null,
      { ok: false, error: "section failed" },
      standalone(),
    );
    expect(sectionError.isError).toBe(true);
    expect(sectionError.error?.message).toBe("section failed");
  });

  it("returns successful bootstrap data", () => {
    expect(resolveBootstrapSection(true, false, false, null, { ok: true, data: ["boot"] }, standalone())).toEqual({
      isPending: false,
      isError: false,
      error: null,
      data: ["boot"],
    });
  });
});
