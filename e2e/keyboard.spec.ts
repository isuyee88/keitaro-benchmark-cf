import { test, expect } from "@playwright/test";

import { mockDashboardApi, mockEntityApi } from "./helpers";

// F06 键盘可达性：Tab 能到达侧栏导航，Enter 可激活并完成路由跳转。
test("keyboard: Tab reaches sidebar link and Enter navigates", async ({ page }) => {
  await mockEntityApi(page);
  // Dashboard 首屏还会请求 `/api/dashboard/bootstrap`；缺桩 401 会跳登录页。
  await mockDashboardApi(page);
  await page.route("**/api/report/over**", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: [] }) }),
  );
  await page.route("**/api/admin/clicks**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, since: "", limit: 10, rows: [], next_before: null }),
    }),
  );
  await page.route("**/api/stats/summary**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        clicks: 0,
        uniques: 0,
        conversions: 0,
        rejected: 0,
        cost: 0,
        revenue: 0,
        payout: 0,
        profit: 0,
        roi: 0,
        conversionRate: 0,
      }),
    }),
  );

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "仪表盘", exact: true })).toBeVisible();

  // 最多 20 次 Tab，直到焦点落在 Offers 链接（侧栏顺序可能随导航组调整）。
  let reached = false;
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press("Tab");
    const href = await page.evaluate(() => document.activeElement?.getAttribute("href"));
    if (href === "/offers") {
      reached = true;
      break;
    }
  }
  expect(reached, "Tab 应能到达 Offers 链接").toBe(true);

  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/offers$/);
  // #44：对象列表页无 h1（参考实现对齐），落页标志改用实体表。
  await expect(page.getByTestId("entity-table")).toBeVisible();
});
