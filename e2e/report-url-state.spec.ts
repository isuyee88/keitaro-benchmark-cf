import { test, expect, type Page } from "@playwright/test";

import { mockBrandingApi, mockEntityApi, seedLocale } from "./helpers";

test.beforeEach(async ({ page }) => {
  await seedLocale(page);
});

// #141：报表查询状态入 URL——改筛选/分组 → URL 更新 → reload 恢复同视图 → 后退恢复上一状态。
// Dashboard 已由 dashboard-state 覆盖；本 spec 覆盖 Trends 与 CreateReport 的缺口。

const TIME_SERIES = [
  {
    bucket: "2026-11-01 00:00:00",
    clicks: 60,
    uniques: 40,
    conversions: 1,
    revenue: 2,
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

const GROUPED = [
  {
    values: ["offer-x"],
    clicks: 50,
    bots: 7,
    uniques: 20,
    conversions: 2,
    cost: 0.2,
    revenue: 8,
    payout: 2,
    profit: 7.8,
    cr: 0.04,
    epc: 0.16,
    roi: 39,
  },
];

async function mockReports(page: Page) {
  await mockEntityApi(page);
  await mockBrandingApi(page);
  await page.route("**/api/runtime/currency", (route) => route.fulfill({ json: { currency: "USD" } }));
  await page.route("**/api/runtime/custom-metrics**", (route) => route.fulfill({ json: { ok: true, items: [] } }));
  await page.route("**/api/stats/summary**", (route) => route.fulfill({ json: { ok: true, clicks: 1 } }));
  await page.route("**/api/admin/clicks**", (route) =>
    route.fulfill({ json: { ok: true, since: "", limit: 10, rows: [], next_before: null } }),
  );
  await page.route("**/api/report/group**", (route) =>
    route.fulfill({
      json: { ok: true, dims: ["offerId"], since: "", metrics: true, rows: GROUPED, has_more: false },
    }),
  );
  await page.route("**/api/report/over**", (route) => {
    const url = new URL(route.request().url());
    if (!url.searchParams.has("bucket")) {
      return route.fulfill({ json: { ok: true, rows: GROUPED } });
    }
    return route.fulfill({
      json: {
        ok: true,
        bucket: url.searchParams.get("bucket"),
        since: url.searchParams.get("since_iso") ?? "",
        rows: TIME_SERIES,
      },
    });
  });
}

test("Trends segment and filter travel through URL and survive reload and back", async ({ page }) => {
  await mockReports(page);
  const requests: URL[] = [];
  await page.route("**/api/report/over**", (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has("bucket")) requests.push(url);
    return route.fulfill({
      json: {
        ok: true,
        bucket: url.searchParams.get("bucket") ?? "day",
        since: url.searchParams.get("since_iso") ?? "",
        rows: TIME_SERIES,
      },
    });
  });

  await page.goto("/reports/trends");
  await page.getByRole("button", { name: "Hours", exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("segment")).toBe("hours");

  const filtersBtn = page.getByRole("button", { name: /^Filters/ });
  await filtersBtn.click();
  const dialog = page.getByRole("dialog", { name: "Filters" });
  await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
  await dialog.getByLabel("Filter field 1", { exact: true }).selectOption("browser");
  await dialog.getByLabel("Filter value 1", { exact: true }).fill("Safari");
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("filter_browser")).toBe("Safari");
  await expect.poll(() => requests.at(-1)?.searchParams.get("filter_browser")).toBe("Safari");

  // reload 恢复同视图：粒度与筛选都还原并重新发给 API。
  await page.reload();
  await expect(page.getByRole("button", { name: "Hours", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => new URL(page.url()).searchParams.get("filter_browser")).toBe("Safari");
  await expect
    .poll(() =>
      requests.some(
        (url) => url.searchParams.get("bucket") === "hour" && url.searchParams.get("filter_browser") === "Safari",
      ),
    )
    .toBe(true);

  // 后退恢复上一状态：filter 尚未设置、segment=hours 的那一步。
  await page.goBack();
  await expect.poll(() => new URL(page.url()).searchParams.get("segment")).toBe("hours");
  await expect.poll(() => new URL(page.url()).searchParams.get("filter_browser")).toBeNull();
  await expect(page.getByRole("button", { name: "Hours", exact: true })).toHaveAttribute("aria-pressed", "true");
  const filtersButton = page.getByRole("button", { name: /^Filters/ });
  await expect(filtersButton).toHaveText("Filters");
});

test("Create report applied grouping and filter survive reload and back", async ({ page }) => {
  await mockReports(page);
  await page.goto("/reports/create");
  await page.getByLabel("Grouping 1").selectOption("offerId");
  await page.getByRole("button", { name: "Source", exact: true }).click();
  await page.getByLabel("Source — value", { exact: true }).fill("src-a");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await page.getByRole("button", { name: "Create", exact: true }).click();

  await expect(page.getByRole("cell", { name: "offer-x", exact: true })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get("dims")).toBe("offerId");
  await expect.poll(() => new URL(page.url()).searchParams.get("filter_sourceId")).toBe("src-a");

  // reload 恢复同视图（不用再按 Create）。
  await page.reload();
  await expect(page.getByTestId("report-table")).toBeVisible();
  await expect(page.getByRole("cell", { name: "offer-x", exact: true })).toBeVisible();
  await expect(page.getByText("Filters: Source=src-a")).toBeVisible();
  await expect(page.getByLabel("Grouping 1")).toHaveValue("offerId");

  // 后退：回到 applied 之前（空白报表提示）。
  await page.goBack();
  await expect(page.getByText("Select grouping and press Create")).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get("dims")).toBeNull();
});

test("Create report shares grouped link with filters restored from URL only", async ({ page }) => {
  await mockReports(page);
  // 分享链接直达：dims + filter 全部从 URL 恢复，不依赖任何本地状态。
  await page.goto("/reports/create?dims=offerId&filter_sourceId=src-a");
  await expect(page.getByRole("cell", { name: "offer-x", exact: true })).toBeVisible();
  await expect(page.getByText("Filters: Source=src-a")).toBeVisible();
});

test("Trends segment restored from shared link only", async ({ page }) => {
  await mockReports(page);
  await page.goto("/reports/trends?segment=hours&filter_country=US");
  await expect(page.getByRole("button", { name: "Hours", exact: true })).toHaveAttribute("aria-pressed", "true");
  const requests: URL[] = [];
  await page.unroute("**/api/report/over**");
  await page.route("**/api/report/over**", (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has("bucket")) requests.push(url);
    return route.fulfill({
      json: {
        ok: true,
        bucket: url.searchParams.get("bucket") ?? "day",
        since: url.searchParams.get("since_iso") ?? "",
        rows: TIME_SERIES,
      },
    });
  });
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect.poll(() => requests.at(-1)?.searchParams.get("filter_country")).toBe("US");
  await expect.poll(() => requests.at(-1)?.searchParams.get("bucket")).toBe("hour");
});
