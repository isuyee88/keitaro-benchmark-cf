import { expect, test, type Page } from "@playwright/test";

import { mockBrandingApi, mockEntityApi, seedLocale } from "./helpers";

// #498 Trends 维度分组：?dim= 与 ?bucket= 同时出现时按「维度值 × 时间桶」出对比序列。
// 与 reports.spec.ts 同款路由拦截喂固定 fixture；后端加权口径由单测覆盖。

const TIME_SERIES = [
  {
    bucket: "2026-11-01 00:00:00",
    clicks: 60,
    uniques: 40,
    conversions: 1,
    revenue: 2,
    payout: 0.75,
    cost: 0.1,
    profit: 1.9,
    roi: 19,
  },
  {
    bucket: "2026-11-02 00:00:00",
    clicks: 100,
    uniques: 70,
    conversions: 4,
    revenue: 10.5,
    cost: 0.323,
    profit: 10.177,
    roi: 31.5,
  },
];

const DIM_CAMPAIGN = [
  {
    dimValue: "1",
    bucket: "2026-11-01 00:00:00",
    clicks: 60,
    uniques: 40,
    conversions: 1,
    revenue: 2,
    cost: 0.1,
    profit: 1.9,
    roi: 19,
    sales: 0,
    leads: 1,
    rejected: 0,
    cpc: 0.002,
    epc: 0.033,
    cr: 0.017,
    payout: 0.75,
  },
  {
    dimValue: "2",
    bucket: "2026-11-01 00:00:00",
    clicks: 20,
    uniques: 15,
    conversions: 0,
    revenue: 0,
    cost: 0.05,
    profit: -0.05,
    roi: -1,
    sales: 0,
    leads: 0,
    rejected: 0,
    cpc: 0.003,
    epc: 0,
    cr: 0,
    payout: 0,
  },
  {
    dimValue: "1",
    bucket: "2026-11-02 00:00:00",
    clicks: 100,
    uniques: 70,
    conversions: 4,
    revenue: 10.5,
    cost: 0.323,
    profit: 10.177,
    roi: 31.5,
    sales: 2,
    leads: 2,
    rejected: 0,
    cpc: 0.003,
    epc: 0.105,
    cr: 0.04,
    payout: 3,
  },
  {
    dimValue: "2",
    bucket: "2026-11-02 00:00:00",
    clicks: 40,
    uniques: 25,
    conversions: 1,
    revenue: 3,
    cost: 0.1,
    profit: 2.9,
    roi: 29,
    sales: 1,
    leads: 0,
    rejected: 0,
    cpc: 0.003,
    epc: 0.075,
    cr: 0.025,
    payout: 1,
  },
];

const DIM_COUNTRY = [
  { dimValue: "US", bucket: "2026-11-01 00:00:00", clicks: 40, uniques: 30, cost: 0.08 },
  { dimValue: "JP", bucket: "2026-11-01 00:00:00", clicks: 20, uniques: 12, cost: 0.04 },
];

async function mockReport(page: Page, onOverRequest?: (url: URL) => void) {
  await seedLocale(page);
  await mockEntityApi(page);
  await mockBrandingApi(page);
  await page.route("**/api/runtime/currency", (route) => route.fulfill({ json: { currency: "USD" } }));
  await page.route("**/api/runtime/custom-metrics**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, items: [] }) }),
  );
  await page.route("**/api/report/over**", (route) => {
    const url = new URL(route.request().url());
    onOverRequest?.(url);
    const dim = url.searchParams.get("dim");
    const bucket = url.searchParams.get("bucket");
    if (dim && bucket) {
      const grouped = dim === "country" ? DIM_COUNTRY : DIM_CAMPAIGN;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          dim,
          bucket,
          since: url.searchParams.get("since_iso") ?? "",
          metrics: true,
          limit: 10,
          conversion_metrics_available: dim !== "country",
          rows: grouped,
          labels: dim === "campaignId" ? { campaignId: { "1": "Alpha", "2": "Beta" } } : {},
        }),
      });
    }
    if (bucket) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, bucket, since: url.searchParams.get("since_iso") ?? "", rows: TIME_SERIES }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, dim: dim ?? "campaignId", since: "", rows: [] }),
    });
  });
}

test("Trends defaults to a global time series without a dim parameter", async ({ page }) => {
  const requests: URL[] = [];
  await mockReport(page, (url) => requests.push(url));
  await page.goto("/reports/trends");
  await expect(page.getByTestId("trends-table")).toContainText("2026-11-01");
  expect(new URL(page.url()).searchParams.get("dim")).toBeNull();
  expect(requests.some((url) => url.searchParams.has("dim") && url.searchParams.has("bucket"))).toBe(false);
  await expect(page.getByLabel("Group by")).toHaveValue("");
});

test("grouping by Campaign returns labeled per-value rows and a per-series chart", async ({ page }) => {
  const requests: URL[] = [];
  await mockReport(page, (url) => requests.push(url));
  await page.goto("/reports/trends");
  await page.getByTestId("trends-group-dim").selectOption("campaignId");
  await expect(page).toHaveURL(/dim=campaignId/);

  const table = page.getByTestId("trends-table");
  await expect(table.getByRole("columnheader", { name: "Campaign", exact: true })).toBeVisible();
  await expect(table.getByRole("columnheader", { name: "Day", exact: true })).toBeVisible();
  // 实体标签参与行渲染（Alpha/Beta），行键 = 维度值 × 桶（4 行）。
  await expect(table.getByRole("row")).toHaveCount(5);
  await expect(table).toContainText("Alpha");
  await expect(table).toContainText("Beta");
  await expect(table).toContainText("2026-11-02");
  // 图表图例 = 分组序列名。
  await expect(page.getByTestId("dashboard-chart")).toContainText("Alpha");
  await expect(page.getByTestId("dashboard-chart")).toContainText("Beta");
  // 请求带 dim、limit 与 metrics 契约参数。
  const dimRequest = requests.find((url) => url.searchParams.get("dim") === "campaignId");
  expect(dimRequest).toBeTruthy();
  expect(dimRequest!.searchParams.get("limit")).toBe("10");
  expect(dimRequest!.searchParams.get("metrics")).toBe("1");
  expect(dimRequest!.searchParams.has("bucket")).toBe(true);
});

test("grouping filters the chart to one selected metric and revenue stays selectable", async ({ page }) => {
  await mockReport(page);
  await page.goto("/reports/trends");
  await page.getByTestId("trends-group-dim").selectOption("campaignId");
  const metrics = page.getByRole("group", { name: "Compare metrics" });
  await expect(metrics.getByRole("button", { name: "Revenue" })).toBeVisible();
  await metrics.getByRole("button", { name: "Revenue" }).click();
  await expect(metrics.getByRole("button", { name: "Revenue" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("dashboard-chart")).toContainText("Alpha");
});

test("click-only dimensions show the conversion notice and only click metrics in the chart", async ({ page }) => {
  await mockReport(page);
  await page.goto("/reports/trends");
  await page.getByTestId("trends-group-dim").selectOption("country");
  await expect(page.getByTestId("trends-table")).toContainText("US");
  await expect(page.getByText("Conversion and financial metrics are unavailable")).toBeVisible();
  const metrics = page.getByRole("group", { name: "Compare metrics" });
  await expect(metrics.getByRole("button", { name: "Revenue" })).toHaveCount(0);
  await expect(metrics.getByRole("button", { name: "Clicks" })).toBeVisible();
  await expect(page.getByTestId("dashboard-chart")).toContainText("US");
});

test("the grouping dimension is restored from the URL after refresh", async ({ page }) => {
  const requests: URL[] = [];
  await mockReport(page, (url) => requests.push(url));
  await page.goto("/reports/trends?dim=offerId");
  await expect(page.getByLabel("Group by")).toHaveValue("offerId");
  await expect(page.getByTestId("trends-table")).toContainText("2026-11-01");
  const dimRequest = requests.find((url) => url.searchParams.get("dim") === "offerId");
  expect(dimRequest).toBeTruthy();
});

test("clearing the grouping returns to the global time series and drops the dim parameter", async ({ page }) => {
  await mockReport(page);
  await page.goto("/reports/trends");
  await page.getByTestId("trends-group-dim").selectOption("campaignId");
  await expect(page).toHaveURL(/dim=campaignId/);
  await page.getByTestId("trends-group-dim").selectOption("");
  await expect(page).not.toHaveURL(/dim=/);
  await expect(page.getByTestId("trends-table")).toContainText("2026-11-01");
  // 全局时序表头回到 Day 打头（无 Campaign 列；exact 避免匹配 "UC (campaign)"）。
  await expect(
    page.getByTestId("trends-table").getByRole("columnheader", { name: "Campaign", exact: true }),
  ).toHaveCount(0);
});

// F-DASH-20：分组图表的序列身份按 dimValue 而不是显示名；两个同名 Campaign 不得合并为一条序列。
test("same-name entities stay separate chart series keyed by dimension value", async ({ page }) => {
  await mockReport(page);
  await page.route("**/api/report/over**", (route) => {
    const url = new URL(route.request().url());
    const dim = url.searchParams.get("dim");
    const bucket = url.searchParams.get("bucket");
    if (dim === "campaignId" && bucket) {
      return route.fulfill({
        json: {
          ok: true,
          dim,
          bucket,
          since: url.searchParams.get("since_iso") ?? "",
          metrics: true,
          limit: 10,
          conversion_metrics_available: true,
          rows: DIM_CAMPAIGN,
          // 两个不同 id 使用同一显示名：旧实现按 name 合并成一条序列，丢失一组数据点。
          labels: { campaignId: { "1": "Same", "2": "Same" } },
        },
      });
    }
    if (bucket) {
      return route.fulfill({
        json: { ok: true, bucket, since: url.searchParams.get("since_iso") ?? "", rows: TIME_SERIES },
      });
    }
    return route.fulfill({ json: { ok: true, dim: dim ?? "campaignId", since: "", rows: [] } });
  });

  await page.goto("/reports/trends");
  await page.getByTestId("trends-group-dim").selectOption("campaignId");
  const chart = page.getByTestId("dashboard-chart");
  await expect(chart.locator(".tc-chart-legend-item")).toHaveCount(2);
  await expect(chart.locator('.tc-chart-legend-item[data-series="1"]')).toContainText("Same (1)");
  await expect(chart.locator('.tc-chart-legend-item[data-series="2"]')).toContainText("Same (2)");
  await expect(chart.locator(".tc-chart-line")).toHaveCount(2);
  // 表格仍按 dimValue × bucket 展示 4 行，与图表两条序列对应。
  await expect(page.getByTestId("trends-table").getByRole("row")).toHaveCount(5);
});
