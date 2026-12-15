import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import { mockEntityApi, mockSettingsApi, seedLocale } from "./helpers";

// F06 可访问性门禁：关键页 axe 扫描，阻断 critical + serious（moderate 记录不阻断）。
// 报表接口用空 fixture，避免网络与数据波动影响 a11y 判定。
// axe 在全量并行套件下会受 CPU 争用影响，单页放宽到 60s（默认 30s 会误报超时）。
//
// 2026-12-15 复核：Trends 图例已改用 --tc-text、TimezoneSelect 已使用 withExpandedAttribute，
// 旧的 2026-12-10 两条缺陷注释已过期并移除；当前已知 serious 对比度项跟踪在 #1543。
test.describe.configure({ timeout: 60_000 });
// 标题锚点口径 = 默认 locale（zh-CN，playwright.config.ts 固定）：i18n 化的页面标题断言
// 必须写 zh 渲染值（Clicks log→点击日志 / Conversions log→转化日志 / Users→用户）；
// 仍硬编码英文的页面（Dashboard/Trends/Logs/Main settings…）保持英文锚点。
const PAGES: Array<{ path: string; heading: string; testId?: string }> = [
  { path: "/", heading: "Dashboard" },
  { path: "/reports/trends", heading: "Trends" },
  { path: "/reports/create", heading: "Report" },
  { path: "/reports/clicks", heading: "点击日志" },
  { path: "/reports/conversions", heading: "转化日志" },
  { path: "/offers", heading: "Offers", testId: "object-list-offers" },
  { path: "/settings/main", heading: "Main settings" },
  { path: "/settings/custom-metrics", heading: "Custom metrics" },
  { path: "/users", heading: "用户" },
  { path: "/maintenance/logs", heading: "Logs" },
  { path: "/integrations", heading: "集成" },
  { path: "/login", heading: "管理员登录" },
];

for (const p of PAGES) {
  test(`a11y ${p.path} has no critical violations`, async ({ page }) => {
    await page.route("**/api/report/over**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, dim: "campaignId", since: "", rows: [] }),
      }),
    );
    await page.route("**/api/stats/summary**", (route) =>
      route.fulfill({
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
    await page.route("**/api/admin/clicks**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, rows: [], next_before: null }),
      }),
    );
    await page.route("**/api/admin/conversions**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, rows: [], next_before: null, next_before_id: null }),
      }),
    );
    await page.route("**/api/admin/auth/me**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
      }),
    );
    await mockEntityApi(page);
    await mockSettingsApi(page);

    // /reports/create 双语后：a11y 标题断言固定英文（其余路由保持默认 zh 锚点）。
    if (p.path === "/reports/create") await seedLocale(page);
    await page.goto(p.path);
    if (p.testId) {
      await expect(page.getByTestId(p.testId)).toBeVisible();
    } else {
      await expect(page.getByRole("heading", { name: p.heading, exact: true })).toBeVisible();
    }

    const results = await new AxeBuilder({ page }).analyze();
    const blocking = results.violations.filter((v) => v.impact === "critical" || v.impact === "serious");
    expect(
      blocking.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => n.target) })),
      `critical/serious a11y violations on ${p.path}`,
    ).toEqual([]);
  });
}
