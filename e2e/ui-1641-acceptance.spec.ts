import { expect, test, type Page } from "@playwright/test";

import { mockDashboardApi, seedLocale } from "./helpers";
import { mockParityApi, stabilize } from "./parity/fixtures";

const RUM_SUMMARY = {
  ok: true,
  since: "2026-11-01T00:00:00Z",
  clicks: 1200,
  uniques: 980,
  conversions: 24,
  rejected: 2,
  cost: 120,
  revenue: 360,
  payout: 360,
  profit: 240,
  roi: 200,
  conversionRate: 2.45,
  ttbAvg: 120,
  ttfbP75: 700,
  lcpP75: 2200,
  clsP75: 0.08,
};

async function mockDashboardWithRum(page: Page) {
  await mockDashboardApi(page);
  await page.unroute("**/api/dashboard/bootstrap**");
  await page.route("**/api/dashboard/bootstrap**", (route) => {
    const url = new URL(route.request().url());
    const since = url.searchParams.get("since_iso") ?? "2026-11-01T00:00:00Z";
    return route.fulfill({
      json: {
        ok: true,
        since,
        bucket: url.searchParams.get("bucket") ?? "hour",
        summary: { ok: true, data: { ...RUM_SUMMARY, since } },
        series: { ok: true, data: { ok: true, since, rows: [] } },
        panels: {},
        recent: { ok: true, data: { ok: true, since, limit: 10, rows: [], has_more: false, next_before: null } },
        campaigns: { ok: true, data: { rows: [], truncated: false } },
      },
    });
  });
}

test("#1641 Dashboard Web Vitals use KpiStatCards with text grade badges and safe values", async ({ page }) => {
  await seedLocale(page);
  await mockDashboardWithRum(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");

  await expect(page.getByTestId("dashboard-kpis").locator("article")).toHaveCount(7);
  await expect(page.getByTestId("dashboard-web-perf-strip")).toBeVisible();
  await expect(page.getByTestId("web-perf-ttbAvg")).toContainText("120 ms");
  await expect(page.getByTestId("web-perf-ttfbP75")).toContainText("700 ms");
  await expect(page.getByTestId("web-perf-lcpP75")).toContainText("2,200 ms");
  await expect(page.getByTestId("web-perf-clsP75")).toContainText("0.080");
  // Grade is conveyed by text, not color alone (lower-better semantics).
  await expect(page.getByTestId("web-perf-ttfbP75")).toContainText("On target");
  await expect(page.getByTestId("web-perf-clsP75")).toContainText("On target");

  // 390px: the 7 KPI tiles and 4 Web Vitals cards wrap without horizontal page overflow.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByTestId("dashboard-kpis").locator("article")).toHaveCount(7);
  await expect(page.getByTestId("web-perf-clsP75")).toBeVisible();
  const dims = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(dims.scrollWidth).toBeLessThanOrEqual(dims.innerWidth + 1);
});

test("#1641 Trends additive summary renders KpiStatCards from loaded rows without overflow", async ({ page }) => {
  await seedLocale(page);
  const mock = await mockParityApi(page);
  await stabilize(page, 1280, 800);
  await page.goto("/trends");

  await expect(page.getByTestId("trends-table")).toBeVisible();
  await expect(page.getByTestId("trends-summary")).toBeVisible();
  await expect(page.getByTestId("trends-summary").locator("article")).toHaveCount(5);
  await expect(page.getByTestId("trends-summary-clicks")).toContainText("900");
  await expect(page.getByTestId("trends-summary-conversions")).toContainText("18");
  await expect(page.getByTestId("trends-summary-cost")).toContainText("90");
  await expect(page.getByTestId("trends-summary-revenue")).toContainText("270");
  await expect(page.getByTestId("trends-summary-profit")).toContainText("180");
  expect(mock.unmocked, `unmocked admin APIs: ${mock.unmocked.join(", ")}`).toEqual([]);

  // 390px: summary tiles wrap inside the viewport without horizontal page overflow.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByTestId("trends-summary")).toBeVisible();
  const dims = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(dims.scrollWidth).toBeLessThanOrEqual(dims.innerWidth + 1);
});
