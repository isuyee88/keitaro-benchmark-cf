import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DashboardWebPerfStrip } from "../../pages/dashboard/DashboardWebPerfStrip";
import i18n from "../i18n";
import zhCN from "../../locales/zh-CN.json";
import type { Summary } from "../stats";

const BASE_SUMMARY: Summary = {
  since: "2026-11-01T00:00:00.000Z",
  clicks: 160,
  uniques: 110,
  conversions: 5,
  rejected: 1,
  cost: 0.423,
  revenue: 12.5,
  payout: 3,
  profit: 12.077,
  roi: 0.2855,
  conversionRate: 0.0313,
};

const CURRENT: Summary = { ...BASE_SUMMARY, ttbAvg: 600, ttfbP75: 600, lcpP75: 3200, clsP75: 0.123 };
const PREVIOUS: Summary = { ...BASE_SUMMARY, ttbAvg: 750, ttfbP75: 800, lcpP75: 2500, clsP75: 0.1 };

function render(node: ReturnType<typeof createElement>): string {
  vi.stubGlobal("React", { createElement, Fragment });
  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  });
  return renderToStaticMarkup(createElement(MantineProvider, { env: "test" as const }, node));
}

function article(html: string, key: string): string {
  const match = new RegExp(`<article[^>]*data-testid="web-perf-${key}"[\\s\\S]*?</article>`).exec(html);
  expect(match, `missing web-perf-${key} card`).not.toBeNull();
  return match![0];
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await i18n.changeLanguage("en-US");
});

describe("Issue #1641 Step 2 DashboardWebPerfStrip", () => {
  it("renders four KpiStatCards with grade badges, lower-better deltas and preserved testids", () => {
    const html = render(createElement(DashboardWebPerfStrip, { summary: CURRENT, compareSummary: PREVIOUS }));

    expect(html).toContain('data-testid="dashboard-web-perf-strip"');
    expect(html.match(/<article/g) ?? []).toHaveLength(4);
    for (const key of ["ttbAvg", "ttfbP75", "lcpP75", "clsP75"]) {
      expect(html).toContain(`data-testid="web-perf-${key}"`);
    }

    const ttb = article(html, "ttbAvg");
    expect(ttb).toContain('data-polarity="lower-better"');
    expect(ttb).toContain('data-outcome="positive"');
    expect(ttb).toContain("600 ms");
    expect(ttb).toContain('data-testid="web-perf-ttbAvg-delta"');
    expect(ttb).toContain("-20.0%");
    expect(ttb).toContain("Lower is better");
    expect(ttb).not.toContain("mantine-Badge-root");

    const ttfb = article(html, "ttfbP75");
    expect(ttfb).toContain('data-outcome="positive"');
    expect(ttfb).toContain("600 ms");
    expect(ttfb).toContain("On target");
    expect(ttfb).toContain("-25.0%");
    expect(ttfb).toContain("mantine-Badge-root");

    const lcp = article(html, "lcpP75");
    expect(lcp).toContain('data-outcome="negative"');
    expect(lcp).toContain("3,200 ms");
    expect(lcp).toContain("Needs attention");
    expect(lcp).toContain("+28.0%");

    const cls = article(html, "clsP75");
    expect(cls).toContain('data-outcome="negative"');
    expect(cls).toContain("0.123");
    expect(cls).toContain("Needs attention");
    expect(cls).toContain("+23.0%");
  });

  it("omits deltas when no compare summary is available", () => {
    const html = render(createElement(DashboardWebPerfStrip, { summary: CURRENT }));
    expect(html.match(/<article/g) ?? []).toHaveLength(4);
    expect(html).not.toContain('-delta"');
    for (const key of ["ttbAvg", "ttfbP75", "lcpP75", "clsP75"]) {
      expect(article(html, key)).toContain('data-outcome="neutral"');
    }
    expect(html).toContain("On target");
    expect(html).toContain("Needs attention");
  });

  it("never renders NaN and shows — without a grade badge for missing metrics", () => {
    const sparse: Summary = {
      ...BASE_SUMMARY,
      ttbAvg: undefined,
      ttfbP75: Number.NaN,
      lcpP75: undefined,
      clsP75: Number.NaN,
    };
    const html = render(createElement(DashboardWebPerfStrip, { summary: sparse }));
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("mantine-Badge-root");
    for (const key of ["ttbAvg", "ttfbP75", "lcpP75", "clsP75"]) {
      const card = article(html, key);
      expect(card).toContain("—");
      expect(card).toContain('data-outcome="neutral"');
    }
  });

  it("localizes title, grade badges and hint in zh-CN", async () => {
    i18n.addResourceBundle("zh-CN", "translation", zhCN, true, true);
    await i18n.changeLanguage("zh-CN");
    const html = render(createElement(DashboardWebPerfStrip, { summary: CURRENT, compareSummary: PREVIOUS }));
    expect(html).toContain("Web 性能摘要");
    expect(html).toContain("越低越好");
    expect(html).toContain("达标");
    expect(html).toContain("需关注");
  });
});

describe("Issue #1641 Step 2 Dashboard web perf wiring", () => {
  const dashboardSource = readFileSync(fileURLToPath(new URL("../../pages/Dashboard.tsx", import.meta.url)), "utf8");

  it("passes compare summary only while comparison is enabled and keeps the KpiCards call contract", () => {
    expect(dashboardSource).toContain("<KpiCards summary={summaryState.data}");
    expect(dashboardSource).toContain("<DashboardWebPerfStrip");
    expect(dashboardSource).toMatch(/compareSummary=\{q\.compare !== "off" \? compareSummaryState\.data : undefined\}/);
  });
});
