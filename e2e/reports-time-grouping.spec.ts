import { expect, test, type Page } from "@playwright/test";

import { mockBrandingApi, mockEntityApi, seedLocale } from "./helpers";

// #492：Create report 时间分组维度（year/month/week/weekday/day/hour 真实出分组行）+
// 指标目录 ≥30（口径标注；单一来源 report-catalog）。

const ROW = {
  clicks: 120,
  uniques: 80,
  bots: 6,
  sales: 2,
  leads: 3,
  rejected: 1,
  conversions: 4,
  cost: 10,
  revenue: 60,
  payout: 20,
  profit: 50,
  cr: 0.033,
  epc: 0.5,
  roi: 5,
};

async function mockCreateReport(page: Page) {
  await seedLocale(page);
  await mockEntityApi(page);
  await mockBrandingApi(page);
  await page.route("**/api/runtime/currency", (route) => route.fulfill({ json: { currency: "USD" } }));
  await page.route("**/api/runtime/custom-metrics**", (route) => route.fulfill({ json: { ok: true, items: [] } }));
  await page.route("**/api/report/group**", (route) => {
    const url = new URL(route.request().url());
    const dims = (url.searchParams.get("dims") ?? "").split(",").filter(Boolean);
    const rows = dims.includes("weekday")
      ? [
          { values: ["5"], ...ROW },
          { values: ["6"], ...ROW },
        ]
      : [{ values: ["2026"], ...ROW }];
    return route.fulfill({
      json: {
        ok: true,
        dims,
        since: url.searchParams.get("since_iso") ?? "",
        metrics: true,
        rows,
        has_more: false,
        labels: {},
      },
    });
  });
}

test("grouping selects expose the six time dimensions and group by Year", async ({ page }) => {
  await mockCreateReport(page);
  await page.goto("/reports/create");
  const select = page.getByLabel("Grouping 1");
  for (const dim of ["year", "month", "week", "weekday", "day", "hour"]) {
    // 原生 <option> 未展开时不可见——用存在性断言（value 精确匹配，避免 Week/Weekday 子串撞）。
    await expect(select.locator(`option[value="${dim}"]`)).toHaveCount(1);
  }
  await select.selectOption("year");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page).toHaveURL(/dims=year/);
  const table = page.getByTestId("report-table");
  await expect(table.getByRole("columnheader", { name: "Year", exact: true })).toBeVisible();
  await expect(table).toContainText("2026");
});

test("weekday grouping renders localized day names and keeps metrics", async ({ page }) => {
  await mockCreateReport(page);
  await page.goto("/reports/create?dims=weekday");
  const table = page.getByTestId("report-table");
  await expect(table.getByRole("columnheader", { name: "Weekday", exact: true })).toBeVisible();
  await expect(table.getByRole("cell", { name: "Friday", exact: true })).toBeVisible();
  await expect(table.getByRole("cell", { name: "Saturday", exact: true })).toBeVisible();
  // 默认列出数（Clicks/UC/Conv./ROI）与 Σ 尾行（按时间维度聚合）。
  await expect(table.getByRole("cell", { name: "120", exact: true }).first()).toBeVisible();
  await expect(table).toContainText("Σ");
});

test("column picker exposes at least 30 metrics with scope-labeled derived ratios", async ({ page }) => {
  await mockCreateReport(page);
  await page.goto("/reports/create?dims=year");
  await page.getByTestId("column-picker").click();
  // 解析列选择器里的全部可见 toggle，验证目录深度 ≥ 30。
  const toggles = page.locator('[data-testid^="col-toggle-"]');
  await expect.poll(() => toggles.count()).toBeGreaterThanOrEqual(30);
  // 新增派生指标可勾选并上表（CPA = cost/conversions）。
  await page.getByTestId("col-toggle-cpa").check();
  await page.getByTestId("column-picker").click();
  const table = page.getByTestId("report-table");
  await expect(table.getByRole("columnheader", { name: "CPA (cost / conversion)", exact: true })).toBeVisible();
  await expect(table).toContainText("$2.50");
});

test("time-grouped reports keep conversion metrics available and default columns", async ({ page }) => {
  await mockCreateReport(page);
  await page.goto("/reports/create?dims=month");
  const table = page.getByTestId("report-table");
  await expect(table.getByRole("columnheader", { name: "ROI (confirmed)", exact: true })).toBeVisible();
  await expect(page.getByText("Conversion and financial metrics are unavailable")).toHaveCount(0);
});
