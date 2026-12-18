import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TrendsSummary } from "../../pages/trends/TrendsSummary";
import i18n from "../i18n";
import type { TrendMetricRow } from "../report-dimension";
import { summarizeTrendRows } from "../trends-summary";
import zhCN from "../../locales/zh-CN.json";

function row(overrides: Partial<TrendMetricRow> = {}): TrendMetricRow {
  return {
    clicks: 10,
    uniques: 8,
    conversions: 2,
    revenue: 5,
    cost: 0.5,
    profit: 4.5,
    cr: 0.2,
    epc: 0.5,
    roi: 9,
    payout: 2,
    sales: 1,
    leads: 1,
    rejected: 0,
    cpc: 0.05,
    ttbAvg: 120,
    ttfbP75: 700,
    lcpP75: 2400,
    clsP75: 0.08,
    inpP75: 180,
    fcpP75: 1200,
    rumSamples: 50,
    ...overrides,
  };
}

const ROWS = [
  row({ clicks: 100, conversions: 3, cost: 1.25, revenue: 10, profit: 8.75 }),
  row({ clicks: 60, conversions: 2, cost: 0.25, revenue: 5, profit: 4.75 }),
];

function render(node: ReturnType<typeof createElement>): string {
  vi.stubGlobal("React", { createElement, Fragment });
  return renderToStaticMarkup(createElement(MantineProvider, { env: "test" as const }, node));
}

function article(html: string, key: string): string {
  const match = new RegExp(`<article[^>]*data-testid="trends-summary-${key}"[\\s\\S]*?</article>`).exec(html);
  expect(match, `missing trends-summary-${key} card`).not.toBeNull();
  return match![0];
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await i18n.changeLanguage("en-US");
});

describe("Issue #1641 Step 2 TrendsSummary", () => {
  it("renders five compact cards of additive totals above the chart namespace", () => {
    const html = render(
      createElement(TrendsSummary, { summary: summarizeTrendRows(ROWS, { conversionsAvailable: true }) }),
    );
    expect(html).toContain('data-testid="trends-summary"');
    expect(html.match(/<article/g) ?? []).toHaveLength(5);
    for (const key of ["clicks", "conversions", "cost", "revenue", "profit"]) {
      expect(html).toContain(`data-testid="trends-summary-${key}"`);
    }
    expect(html).toContain("Selected range summary");
    expect(html).toContain("uniques and P75 metrics are not summed");
    expect(html).toContain("Clicks");
    expect(article(html, "clicks")).toContain("160");
    expect(article(html, "conversions")).toContain("Conv.");
    expect(article(html, "conversions")).toContain("5");
    expect(article(html, "cost")).toContain("$1.5000");
    expect(article(html, "revenue")).toContain("$15.00");
    expect(article(html, "profit")).toContain("Profit/Loss (all)");
    expect(article(html, "profit")).toContain("$13.50");
    expect(article(html, "clicks")).toContain('data-polarity="neutral"');
    expect(article(html, "cost")).toContain('data-polarity="neutral"');
    expect(article(html, "conversions")).toContain('data-polarity="higher-better"');
    expect(article(html, "revenue")).toContain('data-polarity="higher-better"');
    expect(article(html, "profit")).toContain('data-polarity="higher-better"');
    expect(html).not.toContain("(confirmed)");
    expect(html).not.toContain("UC (campaign)");
    expect(html).not.toContain("NaN");
  });

  it("scopes the label and hint when grouped rows are capped at the top groups", () => {
    const html = render(
      createElement(TrendsSummary, {
        summary: summarizeTrendRows(ROWS, { conversionsAvailable: true }),
        grouped: true,
      }),
    );
    expect(html).toContain("Loaded rows summary");
    expect(html).toContain("totals cover loaded rows only");
    expect(html).not.toContain("Selected range summary");
  });

  it("shows — for conversion-derived cards when conversions are unavailable", () => {
    const html = render(
      createElement(TrendsSummary, { summary: summarizeTrendRows(ROWS, { conversionsAvailable: false }) }),
    );
    expect(article(html, "clicks")).toContain("160");
    expect(article(html, "cost")).toContain("$1.5000");
    for (const key of ["conversions", "revenue", "profit"]) {
      const card = article(html, key);
      expect(card).toContain("—");
      expect(card).not.toContain("$");
    }
  });

  it("renders — for an empty row set rather than a misleading zero total", () => {
    const html = render(
      createElement(TrendsSummary, { summary: summarizeTrendRows([], { conversionsAvailable: true }) }),
    );
    expect(html.match(/<article/g) ?? []).toHaveLength(5);
    for (const key of ["clicks", "conversions", "cost", "revenue", "profit"]) {
      expect(article(html, key)).toContain("—");
      expect(article(html, key)).not.toContain("$0");
    }
  });

  it("localizes the summary title and labels in zh-CN", async () => {
    i18n.addResourceBundle("zh-CN", "translation", zhCN, true, true);
    await i18n.changeLanguage("zh-CN");
    const html = render(
      createElement(TrendsSummary, { summary: summarizeTrendRows(ROWS, { conversionsAvailable: true }) }),
    );
    expect(html).toContain("所选区间汇总");
    expect(html).toContain("点击");
    expect(html).toContain("所选区间内可加总指标");
  });
});

describe("Issue #1641 Step 2 Trends summary wiring", () => {
  const trendsSource = readFileSync(fileURLToPath(new URL("../../pages/Trends.tsx", import.meta.url)), "utf8");
  const summarySource = readFileSync(
    fileURLToPath(new URL("../../pages/trends/TrendsSummary.tsx", import.meta.url)),
    "utf8",
  );

  it("renders the summary from existing rows between notices and the chart", () => {
    const notices = trendsSource.indexOf("<TrendsNotices");
    const summary = trendsSource.indexOf("<TrendsSummary");
    const chart = trendsSource.indexOf("<TrendsChartSection");
    expect(notices).toBeGreaterThanOrEqual(0);
    expect(summary).toBeGreaterThan(notices);
    expect(chart).toBeGreaterThan(summary);
    expect(trendsSource).toContain("summarizeTrendRows(data, { conversionsAvailable })");
    expect(trendsSource).toContain("const data: TrendRow[] = trendRows ?? plainRows ?? [];");
  });

  it("hides the summary on error/loading/empty data so stale or zero totals are never shown", () => {
    expect(trendsSource).toMatch(/const showSummary = !error && !isLoading && data\.length > 0;/);
    expect(trendsSource).toContain("{showSummary && <TrendsSummary summary={summary} grouped={groupDim !== null} />}");
  });

  it("exposes the trends-summary container and per-card testids", () => {
    expect(summarySource).toContain('data-testid="trends-summary"');
    expect(summarySource).toContain("testId={`trends-summary-${key}`}");
  });
});
