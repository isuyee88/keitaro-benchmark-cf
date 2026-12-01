import { expect, test, type Page } from "@playwright/test";

import { mockBrandingApi, mockEntityApi, seedLocale } from "./helpers";

// #492/#497 双语验收：Create report 与 Exported reports 在 zh-CN 下全中文（含空态文案），
// 切换英文可还原英文锚点（与 i18n-zh-smoke / campaigns-page zh 块同模式）。

const ROW = {
  values: ["c"],
  clicks: 10,
  bots: 1,
  uniques: 5,
  conversions: 1,
  cost: 0.2,
  revenue: 8,
  payout: 2,
  profit: 7.8,
  cr: 0.1,
  epc: 0.8,
  roi: 39,
};

async function mockReportPages(page: Page) {
  await mockEntityApi(page);
  await mockBrandingApi(page);
  await page.route("**/api/runtime/currency", (route) => route.fulfill({ json: { currency: "USD" } }));
  await page.route("**/api/runtime/custom-metrics**", (route) => route.fulfill({ json: { ok: true, items: [] } }));
  await page.route("**/api/report/group**", (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({
      json: {
        ok: true,
        dims: (url.searchParams.get("dims") ?? "campaignId").split(",").filter(Boolean),
        since: "",
        metrics: true,
        rows: [ROW],
        has_more: false,
        labels: {},
      },
    });
  });
  await page.route("**/api/admin/exports?**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        limit: 25,
        offset: 0,
        total: 1,
        has_more: false,
        snapshot_id: 1,
        rows: [
          {
            id: "1",
            file_name: "clicks-log-24h.csv",
            format: "csv",
            size_bytes: 120,
            created_at: "2026-11-01T00:00:00.000Z",
          },
        ],
      },
    }),
  );
}

test("zh-CN renders Create report fully in Chinese including the empty state", async ({ page }) => {
  await seedLocale(page, "zh-CN");
  await mockReportPages(page);
  await page.goto("/reports/create");
  await expect(page.getByRole("heading", { name: "报表", exact: true })).toBeVisible();
  // 空态文案中文（首屏无配置）。
  await expect(page.getByTestId("report-table")).toContainText("请选择分组并创建");
  await expect(page.getByRole("button", { name: "流量来源", exact: true })).toBeVisible();
  await expect(page.getByLabel("分组 1", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "创建", exact: true })).toBeDisabled();
});

test("zh-CN Create report after applying a grouping renders Chinese chrome and switches back to English", async ({
  page,
}) => {
  await seedLocale(page, "zh-CN");
  await mockReportPages(page);
  await page.goto("/reports/create?dims=campaignId");
  const table = page.getByTestId("report-table");
  await expect(table.getByRole("columnheader", { name: "广告活动", exact: true })).toBeVisible();
  await expect(table.getByRole("columnheader", { name: "转化", exact: true })).toBeVisible();
  // 切换英文 → 标题与分组列还原英文锚点。
  await page.getByRole("button", { name: "Switch to English", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Report", exact: true })).toBeVisible();
  await expect(table.getByRole("columnheader", { name: "Campaign", exact: true })).toBeVisible();
});

test("zh-CN Exported reports renders Chinese headings and table chrome", async ({ page }) => {
  await seedLocale(page, "zh-CN");
  await mockReportPages(page);
  await page.goto("/reports/exported");
  await expect(page.getByRole("heading", { name: "导出的报表", exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "文件名", exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "格式", exact: true })).toBeVisible();
  await expect(page.getByTestId("exports-row-1")).toContainText("clicks-log-24h.csv");
});
