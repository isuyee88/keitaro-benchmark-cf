import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import { mockEntityApi, mockSettingsApi } from "./helpers";

// #57 主题：auto 跟随系统 / 显式固定优先于系统 / 顶栏切换+刷新持久化 / 暗色档 axe 无 critical。
// 接口 mock（空 fixture）与 a11y.spec 同源，避免网络与数据波动影响判定。
test.describe.configure({ timeout: 60_000 });

async function stubApi(page: Page) {
  await page.route("**/api/report/over**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, dim: "campaignId", since: "", rows: [] }),
    })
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
    })
  );
  await page.route("**/api/admin/clicks**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, rows: [], next_before: null }),
    })
  );
  await page.route("**/api/admin/conversions**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, rows: [], next_before: null, next_before_id: null }),
    })
  );
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", iat: 1, exp: 9999999999 }),
    })
  );
  await mockEntityApi(page);
  await mockSettingsApi(page);
}

test("默认 auto：data-theme 跟随系统色", async ({ page }) => {
  await stubApi(page);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/login");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/login");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

test("显式固定（localStorage）优先于系统色", async ({ page }) => {
  await stubApi(page);
  await page.addInitScript(() => localStorage.setItem("tc-theme", "light"));
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/login");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

test("顶栏切换：图标语义=当前主题，点击翻转并刷新持久", async ({ page }) => {
  await stubApi(page);
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  const toggle = page.getByTestId("theme-toggle");
  await expect(toggle).toBeVisible();
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-theme", "light");
  // 图标语义=当前主题：浅色档 aria-label 为"当前浅色"
  await expect(toggle).toHaveAttribute("aria-label", /当前浅色/);

  await toggle.click();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(toggle).toHaveAttribute("aria-label", /当前深色/);

  // 系统仍是 light：刷新后仍为 dark → localStorage 持久化生效
  await page.reload();
  await expect(html).toHaveAttribute("data-theme", "dark");
});

test("暗色档 axe 扫描 Dashboard 无 critical", async ({ page }) => {
  await stubApi(page);
  await page.addInitScript(() => localStorage.setItem("tc-theme", "dark"));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();

  const results = await new AxeBuilder({ page }).analyze();
  const critical = results.violations.filter((v) => v.impact === "critical");
  expect(
    critical.map((v) => ({ id: v.id, help: v.help, nodes: v.nodes.map((n) => n.target) })),
    "critical a11y violations on dark dashboard"
  ).toEqual([]);
});
