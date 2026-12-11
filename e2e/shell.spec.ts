import { test, expect } from "@playwright/test";

import { mockArchiveApi, mockBrandingApi, mockEntityApi, mockSettingsApi, seedLocale } from "./helpers";

// M6.1 壳层：参考 IA 路由矩阵 + 几何/样式 + 键盘可达动作。
// 每个用例独立 page（Playwright 按 test 隔离），避免错误累积。
const ROUTES: Array<{ path: string; heading: string; testId?: string }> = [
  { path: "/", heading: "Dashboard" },
  { path: "/trends", heading: "Trends" },
  { path: "/reports/trends", heading: "Trends" },
  { path: "/reports/create", heading: "Report" },
  { path: "/reports/clicks", heading: "点击日志" },
  { path: "/reports/conversions", heading: "转化日志" },
  { path: "/reports/exported", heading: "Exported reports" },
  { path: "/campaigns", heading: "Campaigns", testId: "object-list-campaigns" },
  { path: "/campaigns/demo", heading: "Campaign 编辑器", testId: "campaign-editor" },
  { path: "/flows/f-demo", heading: "Flow 编辑器", testId: "fullpage-entity-editor" },
  { path: "/flows", heading: "Flows", testId: "object-list-flows" },
  { path: "/offers", heading: "Offers", testId: "object-list-offers" },
  { path: "/offers/o-demo", heading: "Offer 编辑器", testId: "fullpage-entity-editor" },
  { path: "/landings", heading: "Landings", testId: "object-list-landings" },
  { path: "/landings/l-demo", heading: "Landing 编辑器", testId: "landing-page-editor" },
  { path: "/sources", heading: "Sources", testId: "object-list-sources" },
  { path: "/sources/s-demo", heading: "Source 编辑器", testId: "object-editor" },
  { path: "/networks", heading: "Networks", testId: "object-list-networks" },
  { path: "/networks/n-demo", heading: "Network 编辑器", testId: "object-editor" },
  { path: "/domains", heading: "Domains", testId: "object-list-domains" },
  { path: "/domains/d-demo", heading: "Domain 编辑器", testId: "object-editor" },
  { path: "/users", heading: "用户" },
  { path: "/integrations", heading: "集成" },
  { path: "/integrations/google-ads", heading: "How to integrate with Google Ads?" },
  { path: "/settings", heading: "Main settings" },
  { path: "/settings/main", heading: "Main settings" },
  { path: "/settings/bots", heading: "Bot 名单" },
  { path: "/settings/system", heading: "System settings" },
  { path: "/settings/privacy", heading: "Privacy" },
  { path: "/settings/branding", heading: "Branding" },
  { path: "/settings/custom-metrics", heading: "Custom metrics" },
  { path: "/settings/conversion-types", heading: "转化类型" },
  { path: "/settings/geo-dbs", heading: "Geo & IP DBs" },
  { path: "/maintenance/geo-profiles", heading: "Geo profiles" },
  { path: "/maintenance/logs", heading: "Logs" },
  { path: "/maintenance/archive", heading: "Archive" },
  { path: "/login", heading: "管理员登录" },
  { path: "/no-such-page", heading: "页面不存在" },
];

async function mockShell(page: import("@playwright/test").Page) {
  await page.route("**/api/runtime/custom-metrics**", (r) => r.fulfill({ json: { ok: true, items: [] } }));
  await page.route("**/api/runtime/currency**", (r) => r.fulfill({ json: { currency: "USD" } }));
  await page.route("**/api/report/saved**", (r) => r.fulfill({ json: { ok: true, reports: [] } }));
  await page.route("**/api/report/over**", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: [] }) }),
  );
  await page.route("**/api/report/progression/landings**", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: [] }) }),
  );
  // #245: Campaign Flow stats must not send the synthetic session token to the real Worker.
  await page.route("**/api/report/group**", (r) =>
    r.fulfill({ json: { ok: true, dims: ["flowId"], rows: [], has_more: false } }),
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
  await page.route("**/api/admin/clicks**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, rows: [], next_before: null }),
    }),
  );
  await page.route("**/api/admin/conversions**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, rows: [], next_before: null, next_before_id: null }),
    }),
  );
  // #34：/reports/exported 首屏拉导出历史；未桩会打真实 Worker 401 并产生 console error。
  await page.route("**/api/admin/exports**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, limit: 100, rows: [] }),
    }),
  );
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        sub: "admin",
        // #614-C21：权限模型要求 administrator role 才放行 Offer 直达编辑器；
        // 与 mockDashboardApi 的 me 桩对齐，否则 /offers/o-demo 落入读取拒绝态。
        role: "administrator",
        iat: 1,
        exp: 9999999999,
      }),
    }),
  );
  await page.route("**/api/admin/users", (r) => r.fulfill({ json: { ok: true, users: [] } }));
  await page.route("**/api/admin/campaigns/*", (r) =>
    r.fulfill({ json: { ok: true, row: { id: "camp-1", name: "Campaign One" } } }),
  );
  await page.route("**/api/health", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, status: "ok", environment: "test", db: "ok", version: "test" }),
    }),
  );
  // #106-S1: Flow editors preload monitoring tasks; keep route smoke tests off the real Worker.
  await page.route("**/api/admin/flows/*/monitoring-tasks", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, tasks: [] }) }),
  );
  await page.route("**/api/admin/landings/*/zip", (r) => r.fulfill({ json: { ok: true, zip: null } }));
  await page.route("**/api/admin/landings/*/references", (r) => r.fulfill({ json: { ok: true, references: [] } }));
  await page.route("**/api/admin/sources/*/cost-connector", (r) => r.fulfill({ json: { ok: true, connector: null } }));
  await page.route("**/api/admin/networks/*/connector", (r) => r.fulfill({ json: { ok: true, connector: null } }));
  await page.route("**/api/admin/alarm-rules**", (r) => r.fulfill({ json: { ok: true, rules: [] } }));
  await page.route("**/api/admin/proposals**", (r) => r.fulfill({ json: { ok: true, proposals: [] } }));
  await page.route("**/api/admin/rollup/freshness**", (r) =>
    r.fulfill({ json: { ok: true, fresh: true, lagMs: 0, lastRollupAt: null } }),
  );
  await page.route("**/api/admin/system/status/cockpit**", (r) =>
    r.fulfill({ json: { ok: true, status: "ok", components: [] } }),
  );
  await page.route("**/api/dashboard/bootstrap**", (r) =>
    r.fulfill({
      json: {
        ok: true,
        summary: {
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
        },
        series: [],
        panels: { campaignId: [], landingId: [], offerId: [], sourceId: [] },
        recentClicks: [],
      },
    }),
  );
  await mockSettingsApi(page);
  await mockBrandingApi(page);
  await mockArchiveApi(page);
  await mockEntityApi(page);
}

for (const route of ROUTES) {
  test(`route ${route.path} renders "${route.heading}" without console errors`, async ({ page }) => {
    await mockShell(page);
    // 报表/创建/导出页双语：仅在这两页固定英文 heading 断言；其余路由保持默认（zh）锚点。
    if (route.path === "/reports/create" || route.path === "/reports/exported") await seedLocale(page);
    const errors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    const res = await page.goto(route.path);
    expect(res?.status()).toBe(200);
    if (route.testId) {
      await expect(page.getByTestId(route.testId)).toBeVisible();
    } else {
      await expect(page.getByRole("heading", { name: route.heading, exact: true })).toBeVisible();
    }
    expect(errors).toEqual([]);
  });
}

test("Campaign shell preserves its session after grouped Flow stats finish", async ({ page }) => {
  let escapedGroupRequests: string[] = [];
  let escapedClickApiRequests: string[] = [];
  await page.route("**/api/admin/campaigns/*/click-api-token", async (route) => {
    escapedClickApiRequests = [...escapedClickApiRequests, route.request().url()];
    await route.fulfill({ status: 401, json: { ok: false, error: "unmocked Click API metadata" } });
  });
  // Register first: a missing shell fixture must hit a deterministic 401, never the real Worker.
  await page.route("**/api/report/group**", async (route) => {
    escapedGroupRequests = [...escapedGroupRequests, route.request().url()];
    await route.fulfill({ status: 401, json: { ok: false, status: 401, error: "unmocked grouped report" } });
  });
  await mockShell(page);

  const clickApiMetadata = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith("/click-api-token"),
  );
  const groupedStats = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/report/group" && response.request().method() === "GET",
  );
  await page.goto("/campaigns/demo");
  const response = await groupedStats;
  expect((await clickApiMetadata).status()).toBe(200);
  expect(escapedClickApiRequests).toEqual([]);
  expect(await response.finished()).toBeNull();
  expect({ status: response.status(), escapedGroupRequests }).toEqual({ status: 200, escapedGroupRequests: [] });
  expect(await response.json()).toEqual({ ok: true, dims: ["flowId"], rows: [], has_more: false });
  const query = new URL(response.url()).searchParams;
  expect(query.get("dims")).toBe("flowId");
  expect(query.get("filter_campaignId")).toBe("demo");
  await expect(page).toHaveURL(/\/campaigns\/demo$/);
  expect(await page.evaluate(() => localStorage.getItem("admin.token"))).toBe("e2e-token");
  await expect(page.getByTestId("campaign-editor")).toBeVisible();
});

test("壳层几何与 token 对齐参考基线", async ({ page }) => {
  await mockShell(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");

  const header = page.locator("header").first();
  const sidebar = page.getByLabel("主导航");
  const main = page.locator("main");
  const title = page.getByRole("heading", { name: "Dashboard", exact: true });
  const dashboard = sidebar.getByRole("link", { name: "仪表盘", exact: true });

  const h = await header.boundingBox();
  const s = await sidebar.boundingBox();
  const m = await main.boundingBox();
  const t = await title.boundingBox();
  const d = await dashboard.boundingBox();
  expect(h?.height).toBe(44);
  expect(s?.width).toBe(240);
  expect(m?.x).toBe(240);
  expect(t?.x).toBe(256);
  expect(d?.width).toBe(223);
  expect(d?.height).toBe(40);

  const titleCss = await title.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { size: cs.fontSize, weight: cs.fontWeight, color: cs.color };
  });
  expect(titleCss).toMatchObject({ size: "28px", weight: "500", color: "rgb(33, 33, 33)" });

  const activeBg = await dashboard.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(activeBg).toBe("rgb(245, 245, 245)");

  const topbarBg = await header.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(topbarBg).toBe("rgb(44, 44, 46)");
});

test("页面标题覆盖 /reports/trends 精确映射与邻近路径（含英文）", async ({ page }) => {
  await mockShell(page);
  // E 当前入口：/reports/trends 必须显示 Trends · Reports，而不是错父级/仅品牌名。
  await page.goto("/reports/trends");
  await expect(page).toHaveTitle("趋势 · 报表 · Traffic Console");
  // 邻近路径不受影响：顶层 Trends 与 Clicks 日志的既有父级标题保持。
  await page.goto("/trends");
  await expect(page).toHaveTitle("趋势 · Traffic Console");
  await page.goto("/reports/clicks");
  await expect(page).toHaveTitle("点击日志 · 报表 · Traffic Console");
  // 语言切换后标题跟随 i18n 标签。
  await page.getByRole("button", { name: "Switch to English" }).click();
  await page.goto("/reports/trends");
  await expect(page).toHaveTitle("Trends · Reports · Traffic Console");
});

test("侧栏信息架构与二级展开顺序", async ({ page }) => {
  await mockShell(page);
  await page.goto("/");

  const sidebar = page.getByLabel("主导航");
  const topLevel = sidebar.locator("nav > ul > li");
  await expect(topLevel).toHaveCount(14);
  const labels = await topLevel.evaluateAll((els) =>
    els.map((el) => (el.querySelector("a,button")?.textContent ?? "").trim()),
  );
  expect(labels).toEqual([
    "仪表盘",
    "广告活动",
    "流程",
    "落地页",
    "联盟平台",
    "推广产品",
    "流量来源",
    "报表",
    "趋势",
    "域名",
    "用户",
    "设置",
    "维护",
    "集成",
  ]);

  await sidebar.getByRole("button", { name: "报表", exact: true }).click();
  await expect(sidebar.getByRole("link", { name: "点击日志", exact: true })).toBeVisible();
  await sidebar.getByRole("link", { name: "点击日志", exact: true }).click();
  await expect(page).toHaveURL(/\/reports\/clicks(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "点击日志", exact: true })).toBeVisible();
});

test("全局搜索可键盘跳转", async ({ page }) => {
  await mockShell(page);
  await page.goto("/");
  await page.getByRole("button", { name: "打开搜索", exact: true }).click();
  const search = page.getByRole("textbox", { name: "全局搜索" });
  await search.fill("Offers");
  await search.press("Enter");
  await expect(page).toHaveURL(/\/offers$/);
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 375, height: 667 },
]) {
  test(`共享导航翻译保留分组、路由和主题（${viewport.width}px）`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await mockShell(page);
    await page.goto("/reports/clicks");
    if (viewport.width < 768) {
      await expect(page.getByTestId("app-sidebar")).toHaveAttribute("inert", "");
      const header = page.locator("header").first();
      const brand = await header.getByRole("link", { name: "Traffic Console" }).boundingBox();
      const language = await page.getByTestId("language-switcher").boundingBox();
      const account = await header.getByRole("button", { name: "账户" }).boundingBox();
      expect(brand!.x + brand!.width).toBeLessThanOrEqual(language!.x);
      expect(account!.x + account!.width).toBeLessThanOrEqual(viewport.width);
      await page.getByRole("button", { name: "切换侧栏" }).click();
      await expect(page.getByTestId("app-sidebar")).not.toHaveAttribute("inert", "");
    }
    const sidebar = page.locator("aside");
    await sidebar.getByRole("button", { name: "报表", exact: true }).click();
    await expect(sidebar.getByRole("link", { name: "点击日志", exact: true })).toBeVisible();
    await expect(page).toHaveTitle(/点击日志 · 报表/);
    await page.getByRole("button", { name: "Switch to English" }).click();
    await expect(sidebar.getByRole("button", { name: "Reports", exact: true })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(sidebar.getByRole("link", { name: "Clicks log", exact: true })).toBeVisible();
    await expect(page).toHaveTitle(/Clicks log · Reports/);
    await expect(page).toHaveURL(/\/reports\/clicks(?:\?|$)/);
    await expect(page.getByTestId("theme-toggle")).toHaveAccessibleName(/Change theme/);
  });
}

test("中文全局搜索能直达报表，英文术语仍可检索", async ({ page }) => {
  await mockShell(page);
  await page.goto("/");
  await page.getByRole("button", { name: "打开搜索", exact: true }).click();
  const search = page.getByRole("textbox", { name: "全局搜索" });
  await search.fill("点击日志");
  await expect(page.getByRole("button", { name: "点击日志", exact: true })).toBeVisible();
  await search.press("Enter");
  await expect(page).toHaveURL(/\/reports\/clicks(?:\?|$)/);
  await page.getByRole("button", { name: "打开搜索", exact: true }).click();
  await search.fill("Offers");
  await expect(page.getByRole("button", { name: "推广产品", exact: true })).toBeVisible();
});

test("Maintenance/Status 是弹层且 Esc 可关", async ({ page }) => {
  await mockShell(page);
  await page.goto("/");
  const sidebar = page.getByLabel("主导航");
  await sidebar.getByRole("button", { name: "维护", exact: true }).click();
  await sidebar.getByTestId("app-nav-action-status").click();
  const dialog = page.getByRole("dialog", { name: /状态|Status/ });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
