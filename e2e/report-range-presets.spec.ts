import { test, expect, type Page } from "@playwright/test";

import { mockBrandingApi, mockEntityApi, seedLocale } from "./helpers";

// #232：报表日期预设统一——三个报表页共享同一预设集（report.ts RANGES + report-range.ts
// 扩展）与 URL 键名（range=<key>）。本 spec 验证：切换预设 → URL range 键更新 →
// reload 恢复同视图 → API 收到对应 UTC 窗口（含新增 This year / All time）。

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

async function mockReports(page: Page) {
  await seedLocale(page);
  await mockEntityApi(page);
  await mockBrandingApi(page);
  await page.route("**/api/runtime/currency", (route) => route.fulfill({ json: { currency: "USD" } }));
  await page.route("**/api/runtime/custom-metrics**", (route) => route.fulfill({ json: { ok: true, items: [] } }));
  await page.route("**/api/stats/summary**", (route) => route.fulfill({ json: { ok: true, clicks: 1 } }));
  await page.route("**/api/admin/clicks**", (route) =>
    route.fulfill({ json: { ok: true, since: "", limit: 10, rows: [], next_before: null } }),
  );
  await page.route("**/api/report/group**", (route) =>
    route.fulfill({ json: { ok: true, dims: ["offerId"], since: "", metrics: true, rows: [], has_more: false } }),
  );
  await page.route("**/api/report/over**", (route) => {
    const url = new URL(route.request().url());
    if (!url.searchParams.has("bucket")) {
      return route.fulfill({ json: { ok: true, rows: [] } });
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

/** UTC+8 本地当年 1 月 1 日 00:00 的 UTC 时刻（与 report-range.ts yearStartUtc 同式）。 */
function localYearStartIso(now = new Date()): string {
  const year = new Date(now.getTime() + 8 * 3600_000).getUTCFullYear();
  return new Date(Date.UTC(year, 0, 1) - 8 * 3600_000).toISOString();
}

test("Trends switches to Last 7 days, restores from URL after reload, and drops the key at the 30d default", async ({
  page,
}) => {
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
  await page.getByRole("button", { name: "Time range" }).click();
  await page.getByRole("dialog", { name: "Time range" }).getByRole("button", { name: "Last 7 days" }).click();

  // URL 键名沿用既有 range=<key> 契约（#47/#141）。
  await expect.poll(() => new URL(page.url()).searchParams.get("range")).toBe("7d");
  await expect.poll(() => requests.at(-1)?.searchParams.get("until_iso")).not.toBeNull();
  const windowMs = (u: URL | undefined) =>
    u ? Date.parse(u.searchParams.get("until_iso")!) - Date.parse(u.searchParams.get("since_iso")!) : NaN;
  // Last 7 days = 滚动 168h（UTC 算术，无 DST 歧义）。
  await expect.poll(() => windowMs(requests.at(-1))).toBe(7 * 24 * 3600_000);

  // reload 恢复同视图：触发按钮文案与 API 窗口都还原。
  await page.reload();
  await expect(page.getByRole("button", { name: "Time range" })).toContainText("Last 7 days");
  await expect.poll(() => requests.some((url) => windowMs(url) === 7 * 24 * 3600_000)).toBe(true);

  // 切回默认 Last 30 days：Trends 默认预设省略 range 键（既有 canonical 语义不回归）。
  await page.getByRole("button", { name: "Time range" }).click();
  await page.getByRole("dialog", { name: "Time range" }).getByRole("button", { name: "Last 30 days" }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("range")).toBeNull();
});

test("Trends This year preset travels through URL and sends the local-year-start window", async ({ page }) => {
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
  await page.getByRole("button", { name: "Time range" }).click();
  await page.getByRole("dialog", { name: "Time range" }).getByRole("button", { name: "This year" }).click();

  await expect.poll(() => new URL(page.url()).searchParams.get("range")).toBe("this_year");
  await expect.poll(() => requests.at(-1)?.searchParams.get("since_iso")).toBe(localYearStartIso());

  await page.reload();
  await expect(page.getByRole("button", { name: "Time range" })).toContainText("This year");
});

test("Dashboard All time preset restores from URL", async ({ page }) => {
  await mockReports(page);
  const requests: URL[] = [];
  await page.route("**/api/stats/summary**", (route) => {
    requests.push(new URL(route.request().url()));
    return route.fulfill({ json: { ok: true, clicks: 1 } });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Date Range" }).click();
  await page.getByRole("dialog", { name: "Date Range" }).getByRole("button", { name: "All time" }).click();

  await expect.poll(() => new URL(page.url()).searchParams.get("range")).toBe("all");
  // All time = [epoch, 当前 5 分钟桶)：summary 查询的 since 为 epoch 下界。
  await expect.poll(() => requests.at(-1)?.searchParams.get("since_iso")).toBe("1970-01-01T00:00:00.000Z");

  await page.reload();
  await expect(page.getByRole("button", { name: "Date Range" })).toContainText("All time");
});

test("qa-batch1 F1/F2: custom since/until round-trips through URL and canonicalization does not stack history", async ({
  page,
}) => {
  await mockReports(page);
  await page.goto("/reports/trends");
  // F2：非法 segment 进站被规范化 replace——URL 修正但不堆积历史（后退一步即离开页面）。
  await page.goto("/reports/trends?segment=bogus");
  await expect.poll(() => new URL(page.url()).searchParams.get("segment")).toBeNull();
  await page.goBack();
  await expect.poll(() => new URL(page.url()).searchParams.get("segment")).toBeNull();

  // F1：custom since/until 经 URL 往返——reload 恢复同窗口（本批风险最高的 effect 重写区）。
  await page.goto("/reports/trends?range=custom&since=2026-11-01T00%3A00%3A00.000Z&until=2026-11-07T00%3A00%3A00.000Z");
  await expect.poll(() => new URL(page.url()).searchParams.get("range")).toBe("custom");
  await page.reload();
  await expect.poll(() => new URL(page.url()).searchParams.get("since")).toBe("2026-11-01T00:00:00.000Z");
  await expect.poll(() => new URL(page.url()).searchParams.get("until")).toBe("2026-11-07T00:00:00.000Z");
});
