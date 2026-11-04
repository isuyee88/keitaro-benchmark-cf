import { test, expect } from "@playwright/test";

import { mockEntityApi } from "./helpers";

// FE1 路由矩阵：逐路由断言 h1 渲染 + 控制台 error=0。
// 每个用例独立 page（Playwright 按 test 隔离），避免错误累积。
const ROUTES: Array<{ path: string; heading: string }> = [
  { path: "/", heading: "Dashboard" },
  { path: "/reports/trends", heading: "Trends" },
  { path: "/reports/create", heading: "Create report" },
  { path: "/reports/clicks", heading: "Click log" },
  { path: "/reports/conversions", heading: "Conversion log" },
  { path: "/campaigns", heading: "Campaigns" },
  { path: "/campaigns/demo", heading: "Campaign 编辑器" },
  { path: "/flows/f-demo", heading: "Flow 编辑器" },
  { path: "/offers", heading: "Offers" },
  { path: "/offers/o-demo", heading: "Offer 编辑器" },
  { path: "/flows", heading: "Flows" },
  { path: "/landings", heading: "Landings" },
  { path: "/landings/l-demo", heading: "Landing 编辑器" },
  { path: "/sources", heading: "Sources" },
  { path: "/sources/s-demo", heading: "Source 编辑器" },
  { path: "/networks", heading: "Networks" },
  { path: "/networks/n-demo", heading: "Network 编辑器" },
  { path: "/domains", heading: "Domains" },
  { path: "/domains/d-demo", heading: "Domain 编辑器" },
  { path: "/settings", heading: "Settings" },
  { path: "/login", heading: "管理员登录" },
  { path: "/no-such-page", heading: "页面不存在" },
];

for (const route of ROUTES) {
  test(`route ${route.path} renders "${route.heading}" without console errors`, async ({ page }) => {
    // 报表路由会请求 /api/report/over 与 /api/stats/summary；空 fixture 保证路由矩阵确定性。
    await page.route("**/api/report/over**", (r) =>
      r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: [] }) })
    );
    await page.route("**/api/stats/summary**", (r) =>
      r.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, clicks: 0, uniques: 0, conversions: 0, rejected: 0, revenue: 0, payout: 0, conversionRate: 0 }),
      })
    );
    await page.route("**/api/admin/clicks**", (r) =>
      r.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, rows: [], next_before: null }),
      })
    );
    await page.route("**/api/admin/conversions**", (r) =>
      r.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, rows: [], next_before: null, next_before_id: null }),
      })
    );
    await page.route("**/api/admin/auth/me**", (r) =>
      r.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, sub: "admin", iat: 1, exp: 9999999999 }),
      })
    );
    await mockEntityApi(page);
    const errors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    const res = await page.goto(route.path);
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: route.heading, exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("sidebar navigates between sections", async ({ page }) => {
  await page.route("**/api/report/over**", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: [] }) })
  );
  await page.route("**/api/stats/summary**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, clicks: 0, uniques: 0, conversions: 0, rejected: 0, revenue: 0, payout: 0, conversionRate: 0 }),
    })
  );
  await mockEntityApi(page);
  await page.goto("/");
  await page.getByRole("link", { name: "Offers", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Offers", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/offers$/);
});
