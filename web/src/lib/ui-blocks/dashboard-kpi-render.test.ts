import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import KpiCards from "../../components/KpiCards";
import { summaryDeltas } from "../comparison";
import i18n from "../i18n";
import { seedRuntimeDisplay } from "../runtime-display";
import type { Summary } from "../stats";
import zhCN from "../../locales/zh-CN.json";

const SUMMARY: Summary = {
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

const COMPARE_SUMMARY: Summary = {
  since: "2026-10-31T00:00:00.000Z",
  clicks: 100,
  uniques: 80,
  conversions: 4,
  rejected: 0,
  cost: 0.5,
  revenue: 10,
  payout: 2,
  profit: 9.5,
  roi: 19,
  conversionRate: 0.04,
};

function render(node: ReturnType<typeof createElement>): string {
  seedRuntimeDisplay({ currency: "USD" });
  vi.stubGlobal("React", { createElement, Fragment });
  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  });
  return renderToStaticMarkup(createElement(MantineProvider, { env: "test" as const }, node));
}

function article(html: string, key: string): string {
  const match = new RegExp(`<article[^>]*data-testid="kpi-${key}"[\\s\\S]*?</article>`).exec(html);
  expect(match, `missing kpi-${key} tile`).not.toBeNull();
  return match![0];
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await i18n.changeLanguage("en-US");
});

describe("Issue #1641 Step 2 KpiCards", () => {
  it("keeps 7 direct article tiles with exact values, delta text and domain-aware delta tones", () => {
    const html = render(createElement(KpiCards, { summary: SUMMARY, deltas: summaryDeltas(SUMMARY, COMPARE_SUMMARY) }));
    expect(html).toContain('data-testid="dashboard-kpis-wrap"');
    expect(html).toContain('data-testid="dashboard-kpis"');

    const inner = /data-testid="dashboard-kpis"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
    expect(inner.match(/<article/g) ?? []).toHaveLength(7);
    expect(inner.replace(/<article[\s\S]*?<\/article>/g, "").trim()).toBe("");

    expect(article(html, "clicks")).toContain("Clicks");
    expect(article(html, "clicks")).toContain("160");
    expect(article(html, "clicks")).toContain("▲ 60%");
    expect(article(html, "uniques")).toContain("110");
    expect(article(html, "conversions")).toContain("▲ 25%");
    expect(article(html, "cost")).toContain("$0.4230");
    expect(article(html, "cost")).toContain("▼ 15%");
    expect(article(html, "revenue")).toContain("$12.50");
    expect(article(html, "revenue")).toContain("▲ 25%");
    expect(article(html, "profit")).toContain("$12.08");
    expect(article(html, "roi")).toContain("28.55%");

    for (const key of ["clicks", "uniques", "cost"]) {
      const card = article(html, key);
      expect(card).toContain('data-polarity="neutral"');
      expect(card).toContain('data-outcome="neutral"');
      expect(card).toContain(`data-testid="kpi-delta-${key}"`);
    }
    for (const key of ["conversions", "revenue", "profit"]) {
      const card = article(html, key);
      expect(card).toContain('data-polarity="higher-better"');
      expect(card).toContain('data-outcome="positive"');
      expect(card).toContain(`data-testid="kpi-delta-${key}"`);
    }
    const roiCard = article(html, "roi");
    expect(roiCard).toContain('data-polarity="higher-better"');
    expect(roiCard).toContain('data-outcome="negative"');
    expect(roiCard).toContain('data-testid="kpi-delta-roi"');
    expect(html).not.toContain("NaN");
  });

  it("omits delta rows when no comparison deltas are supplied", () => {
    const html = render(createElement(KpiCards, { summary: SUMMARY }));
    expect(html.match(/<article/g) ?? []).toHaveLength(7);
    expect(html).not.toContain("kpi-delta-");
    expect(html).not.toContain('data-outcome="positive"');
  });

  it("keeps the mixed-currency note and per-tile tooltip", () => {
    const html = render(createElement(KpiCards, { summary: { ...SUMMARY, currencies: ["USD", "EUR"] } }));
    expect(html).toContain('data-testid="kpi-currency-mixed"');
    expect(html).toContain("Mixed currencies: USD / EUR");
    expect(html).toContain("see summary.currencyBreakdown");
    expect(article(html, "cost")).toContain('title="Mixed currencies: USD / EUR');

    const single = render(createElement(KpiCards, { summary: { ...SUMMARY, currencies: ["USD"] } }));
    expect(single).not.toContain("kpi-currency-mixed");
  });

  it("honors hidden metrics and safe zero defaults when summary is missing", () => {
    const hidden = render(createElement(KpiCards, { summary: SUMMARY, hidden: ["roi", "profit"] }));
    expect(hidden.match(/<article/g) ?? []).toHaveLength(5);
    expect(hidden).not.toContain('data-testid="kpi-roi"');
    expect(hidden).not.toContain('data-testid="kpi-profit"');

    const empty = render(createElement(KpiCards, {}));
    expect(empty.match(/<article/g) ?? []).toHaveLength(7);
    expect(article(empty, "clicks")).toContain("0");
  });

  it("localizes KPI labels while preserving the ▲/▼ delta text", async () => {
    i18n.addResourceBundle("zh-CN", "translation", zhCN, true, true);
    await i18n.changeLanguage("zh-CN");
    const html = render(createElement(KpiCards, { summary: SUMMARY, deltas: summaryDeltas(SUMMARY, COMPARE_SUMMARY) }));
    expect(article(html, "clicks")).toContain("点击");
    expect(article(html, "clicks")).toContain("▲ 60%");
  });
});
