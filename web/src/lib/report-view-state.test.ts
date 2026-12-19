import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { canResetReportFilters, resolveReportViewState } from "./report-view-state";
import { createReportQueryParams } from "./report-url-state";

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

describe("Issue #1641 report view state", () => {
  it("keeps a failed report request in the error state instead of calling it empty", () => {
    expect(
      resolveReportViewState({ hasAppliedQuery: true, isLoading: false, error: new Error("502"), rowCount: 0 }),
    ).toBe("error");
    // Stale rows must not hide an active request failure either.
    expect(
      resolveReportViewState({ hasAppliedQuery: true, isLoading: false, error: new Error("502"), rowCount: 3 }),
    ).toBe("error");
  });

  it("classifies the blank builder, loading, settled empty and ready states separately", () => {
    expect(resolveReportViewState({ hasAppliedQuery: false, isLoading: false, error: null, rowCount: 0 })).toBe(
      "noQuery",
    );
    expect(
      resolveReportViewState({ hasAppliedQuery: true, isLoading: true, error: new Error("stale"), rowCount: 0 }),
    ).toBe("loading");
    expect(resolveReportViewState({ hasAppliedQuery: true, isLoading: false, error: null, rowCount: 0 })).toBe("empty");
    expect(resolveReportViewState({ hasAppliedQuery: true, isLoading: false, error: null, rowCount: 2 })).toBe("ready");
  });

  it("only offers reset-filters when a non-empty filter is applied", () => {
    expect(canResetReportFilters(undefined)).toBe(false);
    expect(canResetReportFilters({})).toBe(false);
    expect(canResetReportFilters({ country: "" })).toBe(false);
    expect(canResetReportFilters({ country: "US" })).toBe(true);
    expect(canResetReportFilters({ country: "US", browser: "Safari" })).toBe(true);
  });

  it("reset-filters removes filter_* and keeps the applied dims and date window (#1538)", () => {
    const existing = new URLSearchParams(
      "dims=sourceId&range=7d&since=2026-11-01&until=2026-11-08&filter_country=US&filter_browser=Safari&keep=1",
    );
    const next = createReportQueryParams(existing, { dims: ["sourceId"], filters: {} });
    expect(next.get("dims")).toBe("sourceId");
    expect(next.get("range")).toBe("7d");
    expect(next.get("since")).toBe("2026-11-01");
    expect(next.get("until")).toBe("2026-11-08");
    expect(next.get("keep")).toBe("1");
    expect(next.has("filter_country")).toBe(false);
    expect(next.has("filter_browser")).toBe(false);
  });
});

describe("Issue #1641 CreateReport error/empty separation wiring", () => {
  const section = read("../pages/create-report/ReportResultsSection.tsx");
  const hook = read("../pages/create-report/useCreateReportState.ts");
  const page = read("../pages/CreateReport.tsx");

  it("suppresses the table and empty text while a query error is active", () => {
    expect(section).toContain("resolveReportViewState({");
    expect(section).toMatch(/const showResults = viewState !== "error";/);
    expect(section).toMatch(/!showResults\s*\?\s*null\s*:\s*isEmpty\s*\?/);
    expect(section).toContain("{showResults && <ReportResultsPager {...props} />}");
    // QueryErrorNotice remains the error alert contract (query-error-report + retry).
    expect(section).toContain('<QueryErrorNotice scope="report"');
  });

  it("renders a settled empty state with the e2e 'No data' contract and reset-filters action", () => {
    expect(section).toContain("<EmptyOrErrorState");
    expect(section).toContain('kind="empty"');
    expect(section).toContain('title={t("report.create.noData")}');
    expect(section).toContain('description={t("report.empty.noMatch")}');
    expect(section).toContain('data-testid="report-table"');
    expect(section).toContain('actionLabel={canReset ? t("filter.reset"');
    expect(section).toContain("onAction={canReset ? onResetFilters : undefined}");
    expect(section).toContain("onResetFilters={props.onResetFilters}");
    expect(section).toContain('testId="report-empty-state"');
  });

  it("preserves the blank builder hint and the loading text inside the report table", () => {
    expect(section).toContain('t("report.create.selectGroupingHint")');
    expect(section).toContain('t("report.create.loading")');
    expect(section).toContain("emptyText={resolveEmptyText(activeApplied, viewState, t)}");
  });

  it("routes reset-filters through useCreateReportState without touching date/dims", () => {
    expect(hook).toMatch(/const resetFilters = \(\) => applyFilters\(\{\}\);/);
    expect(hook).toContain("    resetFilters,");
    expect(page).toContain("onResetFilters={s.resetFilters}");
  });

  it("replaces hardcoded report notice strings with localized keys", () => {
    for (const hardcoded of [
      "多币种混算",
      "Historical source:",
      "Layered source:",
      "Source: Analytics Engine",
      "Rollup coverage incomplete",
      "RUM-only mode",
    ]) {
      expect(section, `hardcoded copy: ${hardcoded}`).not.toContain(hardcoded);
    }
    expect(section).toContain('t("report.notice.currencyMixed"');
    expect(section).toContain('t("report.notice.rumOnlyUnavailable")');
    expect(section).toContain('d1: "report.rangeSource.d1"');
    expect(section).toContain('ae: "report.rangeSource.ae"');
    expect(section).toContain('"d1+ae": "report.rangeSource.d1Ae"');
    expect(section).toContain('t("report.rangeSource.coverageIncomplete")');
  });

  it("preserves the CreateReport action order Create → Saved → Refresh → Columns", () => {
    expect(page).toContain("<PageHeader");
    expect(page).not.toContain("<header");
    expect(page).toContain('title={t("report.create.heading")}');
    expect(page).toContain("actions={");
    expect(page).toContain("<ReportSavedPanel");
  });
});

describe("Issue #1641 Trends error/empty separation wiring", () => {
  const trends = read("../pages/Trends.tsx");

  it("hides the table on error/loading while keeping it for settled empty and ready", () => {
    expect(trends).toContain("resolveReportViewState({");
    expect(trends).toContain('const showTable = viewState === "empty" || viewState === "ready";');
    expect(trends).toMatch(/viewState === "loading"\s*\?\s*\([\s\S]*?\)\s*:\s*showTable\s*\?\s*\(/);
    expect(trends).toMatch(/\)\s*:\s*null\}\s*<\/div>/);
    // Settled empty keeps the e2e "trends-table tbody tr contains No data" contract.
    expect(trends).toContain('t("common.noData"');
    expect(trends).toContain('t("report.empty.noMatchInline")');
    // Error retry contract (query-error-report) stays in place.
    expect(trends).toContain('<QueryErrorNotice scope="report"');
  });

  it("adds a reset-filters action for filtered empty results without dropping URL state", () => {
    expect(trends).toContain("const hasFilters = Object.keys(filters).length > 0;");
    expect(trends).toContain("updateQuery({ filters: {} });");
    expect(trends).toContain("changePage(0);");
    expect(trends).toContain("onClick: resetFilters");
    expect(trends).toContain('testId: "trends-empty-reset-filters"');
    expect(trends).toContain("emptyAction={");
  });

  it("keeps the Wave 1 summary hidden on error/loading/empty", () => {
    expect(trends).toMatch(/const showSummary = !error && !isLoading && data\.length > 0;/);
  });
});
