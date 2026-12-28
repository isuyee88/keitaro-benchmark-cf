import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import { mockBrandingApi, mockDashboardApi, mockEntityApi, mockSettingsApi, seedLocale } from "./helpers";

// F06 可访问性门禁：关键页 axe 扫描，阻断 critical + serious（moderate 记录不阻断）。
// 报表接口用空 fixture，避免网络与数据波动影响 a11y 判定。
// axe 在全量并行套件下会受 CPU 争用影响，单页放宽到 60s（默认 30s 会误报超时）。
//
// 2026-12-15 复核：Trends 图例已改用 --tc-text、TimezoneSelect 已使用 withExpandedAttribute，
// 旧的 2026-12-10 两条缺陷注释已过期并移除；当前已知 serious 对比度项跟踪在 #1543。
test.describe.configure({ timeout: 60_000 });
// 标题锚点口径 = 默认 locale（zh-CN，playwright.config.ts 固定）：i18n 化的页面标题断言
// 必须写 zh 渲染值（Clicks log→点击日志 / Conversions log→转化日志 / Users→用户）；
// 仍硬编码英文的页面（Dashboard/Trends/Reports…）保持英文锚点。
const PAGES: Array<{ path: string; heading: string; testId?: string }> = [
  { path: "/", heading: "仪表盘" },
  { path: "/reports/trends", heading: "趋势" },
  { path: "/reports/create", heading: "Report" },
  { path: "/reports/clicks", heading: "点击日志" },
  { path: "/reports/conversions", heading: "转化日志" },
  { path: "/offers", heading: "Offers", testId: "object-list-offers" },
  { path: "/settings/main", heading: "常规设置" },
  { path: "/settings/custom-metrics", heading: "自定义指标" },
  { path: "/users", heading: "用户" },
  { path: "/maintenance/logs", heading: "日志" },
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
    // Dashboard 首屏会请求 `/api/dashboard/bootstrap`，/users 会请求 `/api/admin/users`；
    // 缺桩 401 会清 token 并跳登录，导致标题断言与 axe 扫描都落在登录页。
    await mockDashboardApi(page);
    await page.route("**/api/admin/users**", (route) =>
      route.fulfill({ json: { ok: true, users: [], environmentAdmin: null } }),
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

    // Wait for table/page loading states and finite CSS transitions (e.g. mantine-datatable emptyState
    // opacity fade-in) to settle before axe measures computed color contrast.
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
    await page.evaluate(async () => {
      const finite = document
        .getAnimations({ subtree: true })
        .filter((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity);
      if (finite.length === 0) return;
      await Promise.race([
        Promise.allSettled(finite.map((a) => a.finished)),
        new Promise((resolve) => setTimeout(resolve, 1000)),
      ]);
    });

    const results = await new AxeBuilder({ page }).analyze();
    const blocking = results.violations.filter((v) => v.impact === "critical" || v.impact === "serious");
    expect(
      blocking.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => n.target) })),
      `critical/serious a11y violations on ${p.path}`,
    ).toEqual([]);
  });
}

// #1542 / F-SETTINGS-03/04：Report timezone 标签与控件关联；Main URL 输入与 PostbackModal 输入焦点可见。
test.describe("#1542 settings form focus and labels", () => {
  test("Report timezone label focuses the combobox and URL path focus ring is not clipped", async ({ page }) => {
    await mockDashboardApi(page);
    await mockSettingsApi(page);
    await mockEntityApi(page);
    await mockBrandingApi(page);
    await page.goto("/settings/main");
    await expect(page.getByRole("heading", { name: "常规设置", exact: true })).toBeVisible();

    const timezone = page.locator("#settings-report-timezone");
    await expect(timezone).toBeVisible();
    await expect(timezone).toHaveAttribute("role", "combobox");
    await expect(timezone).toHaveAccessibleName("报表时区");
    await page.locator('label[for="settings-report-timezone"]').click();
    await expect(timezone).toBeFocused();
    // 可搜索下拉仍可键盘选择。
    await timezone.fill("UTC");
    await expect(page.locator('[role="listbox"] [role="option"]').first()).toBeVisible();
    await page.keyboard.press("Escape");

    const path = page.locator("#settings-landing-path");
    await path.focus();
    const ring = await path.evaluate((element) => {
      const style = getComputedStyle(element);
      const parent = element.parentElement;
      return {
        outlineStyle: style.outlineStyle,
        outlineWidth: Number.parseFloat(style.outlineWidth),
        parentOverflow: parent ? getComputedStyle(parent).overflow : "",
      };
    });
    expect(ring.outlineStyle).not.toBe("none");
    expect(ring.outlineWidth).toBeGreaterThanOrEqual(2);
    // F-SETTINGS-03：父容器不得再把焦点环裁成 2px 竖条。
    expect(ring.parentOverflow).not.toBe("hidden");
  });

  test("PostbackSettings alias input keeps a visible focus outline", async ({ page }) => {
    await mockDashboardApi(page);
    await mockSettingsApi(page);
    await mockEntityApi(page);
    await mockBrandingApi(page);
    await page.goto("/settings/postback");
    await expect(page.getByTestId("postback-panel")).toBeVisible();
    const input = page.getByLabel("添加 subid 别名");
    await input.focus();
    const outline = await input.evaluate((element) => {
      const style = getComputedStyle(element);
      return { outlineStyle: style.outlineStyle, outlineWidth: Number.parseFloat(style.outlineWidth) };
    });
    expect(outline.outlineStyle).not.toBe("none");
    expect(outline.outlineWidth).toBeGreaterThanOrEqual(2);
  });
});
