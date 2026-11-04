import { test, expect, type Page } from "@playwright/test";

// FE2 报表 UI：用路由拦截喂固定 fixture，断言确定性渲染、URL 状态、图表与空/错三态。
// 后端 AE 加权口径由 src/lib/report.ts 单测/SQL 覆盖，此处只验 UI 契约。

const FIXTURES: Record<string, Array<Record<string, unknown>>> = {
  campaignId: [
    { campaignId: "camp-a", clicks: 120, uniques: 80 },
    { campaignId: "camp-b", clicks: 40, uniques: 30 },
  ],
  offerId: [
    { offerId: "offer-x", clicks: 50, uniques: 20 },
    { offerId: "offer-y", clicks: 10, uniques: 8 },
  ],
  country: [
    { country: "US", clicks: 70, uniques: 40 },
    { country: "JP", clicks: 30, uniques: 20 },
  ],
};

const TIME_SERIES = [
  { bucket: "2026-11-01 00:00:00", clicks: 60, uniques: 40 },
  { bucket: "2026-11-02 00:00:00", clicks: 100, uniques: 70 },
];

async function mockReport(page: Page) {
  await page.route("**/api/stats/summary**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        since: "",
        clicks: 160,
        uniques: 110,
        conversions: 5,
        rejected: 1,
        revenue: 12.5,
        payout: 3,
        conversionRate: 0.0313,
      }),
    });
  });
  await page.route("**/api/report/over**", async (route) => {
    const url = new URL(route.request().url());
    const bucket = url.searchParams.get("bucket");
    if (bucket) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, bucket, since: url.searchParams.get("since_iso") ?? "", rows: TIME_SERIES }),
      });
      return;
    }
    const dim = url.searchParams.get("dim") ?? "campaignId";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        dim,
        since: url.searchParams.get("since_iso") ?? "",
        rows: FIXTURES[dim] ?? FIXTURES.campaignId,
      }),
    });
  });
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  return errors;
}

test("Dashboard renders KPIs, chart and table from report API", async ({ page }) => {
  const errors = collectErrors(page);
  await mockReport(page);

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
  await expect(page.getByTestId("kpi-clicks")).toHaveText("160");
  await expect(page.getByTestId("kpi-uniques")).toHaveText("110");
  await expect(page.getByTestId("kpi-conversions")).toHaveText("5");
  await expect(page.getByTestId("kpi-revenue")).toHaveText("$12.50");
  await expect(page.getByTestId("kpi-top-campaign")).toHaveText("camp-a");
  await expect(page.getByTestId("dimension-chart").getByRole("application")).toBeVisible();
  await expect(page.getByRole("cell", { name: "camp-a" })).toBeVisible();

  expect(errors).toEqual([]);
});

test("Create report keeps state in URL and refetches on dimension switch", async ({ page }) => {
  const errors = collectErrors(page);
  await mockReport(page);

  await page.goto("/reports/create?dim=offerId&range=7d");
  await expect(page.getByRole("heading", { name: "Create report", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "offer-x" })).toBeVisible();
  await expect(page.getByLabel("维度")).toHaveValue("offerId");

  await page.getByLabel("维度").selectOption("country");
  await expect(page).toHaveURL(/dim=country/);
  await expect(page.getByRole("cell", { name: "US" })).toBeVisible();

  expect(errors).toEqual([]);
});

test("Trends renders time series from bucket API", async ({ page }) => {
  const errors = collectErrors(page);
  await mockReport(page);

  await page.goto("/reports/trends");
  await expect(page.getByRole("heading", { name: "Trends", exact: true })).toBeVisible();
  await expect(page.getByTestId("time-series-chart").getByRole("application")).toBeVisible();
  await expect(page.getByLabel("时间桶")).toHaveValue("day"); // 7d 默认按天
  await expect(page.getByText("时间序列（2 个桶）")).toBeVisible();

  expect(errors).toEqual([]);
});

test("report API failure shows error state without console errors", async ({ page }) => {
  const errors = collectErrors(page);
  await page.route("**/api/stats/summary**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, since: "", clicks: 0, uniques: 0, conversions: 0, rejected: 0, revenue: 0, payout: 0, conversionRate: 0 }),
    })
  );
  await page.route("**/api/report/over**", (route) =>
    route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, status: 502, error: "ae down" }),
    })
  );

  await page.goto("/");
  await expect(page.getByText("报表加载失败：ae down")).toBeVisible();

  // 故意触发 502：浏览器会把失败请求记为 console error（"Failed to load resource"）。
  // 这里只断言没有 React/JS 运行时错误；网络失败由 UI 错误态承载。
  expect(errors.filter((e) => !e.includes("Failed to load resource"))).toEqual([]);
});
