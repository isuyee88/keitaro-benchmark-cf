import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import { mockDashboardApi, mockEntityApi, mockSettingsApi } from "./helpers";

// #57 主题：auto 跟随系统 / 显式固定优先于系统 / 顶栏切换+刷新持久化 / 暗色档 axe 无 critical。
// 接口 mock（空 fixture）与 a11y.spec 同源，避免网络与数据波动影响判定。
test.describe.configure({ timeout: 60_000 });

async function stubApi(page: Page) {
  // Dashboard 首屏请求 `/api/dashboard/bootstrap`（含统计/最近点击/对比区间）；缺桩 401 会跳登录。
  await mockDashboardApi(page);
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

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 375, height: 667 },
]) {
  test(`顶栏三态主题：图标、系统联动及刷新持久（${viewport.width}px）`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await stubApi(page);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/");
    const toggle = page.getByTestId("theme-toggle");
    const html = page.locator("html");
    await expect(toggle).toHaveAttribute("aria-label", /当前深色.*跟随系统/);
    await expect(html).toHaveAttribute("data-theme", "dark");
    const autoIcon = await toggle.locator("svg").innerHTML();

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-label", /当前浅色.*浅色/);
    await expect(html).toHaveAttribute("data-theme", "light");
    const lightIcon = await toggle.locator("svg").innerHTML();
    expect(lightIcon).not.toBe(autoIcon);
    await page.reload();
    await expect(html).toHaveAttribute("data-theme", "light");
    await expect(toggle).toHaveAttribute("aria-label", /当前浅色.*浅色/);

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-label", /当前深色.*深色/);
    await expect(html).toHaveAttribute("data-theme", "dark");
    const darkIcon = await toggle.locator("svg").innerHTML();
    expect(darkIcon).not.toBe(lightIcon);
    expect(darkIcon).not.toBe(autoIcon);

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-label", /当前深色.*跟随系统/);
    await page.emulateMedia({ colorScheme: "light" });
    await expect(html).toHaveAttribute("data-theme", "light");
    await expect(toggle).toHaveAttribute("aria-label", /当前浅色.*跟随系统/);
    expect(await toggle.locator("svg").innerHTML()).toBe(autoIcon);
  });
}

test("预设档位：soft / dark-hc 直接写入 data-theme 并持久（#58）", async ({ page }) => {
  await stubApi(page);
  // init 脚本每次导航都会重跑，须幂等（仅空时写入），否则 reload 会覆盖 evaluate 写入的 dark-hc。
  await page.addInitScript(() => {
    if (!localStorage.getItem("tc-theme")) localStorage.setItem("tc-theme", "soft");
  });
  await page.goto("/login");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "soft");

  // 换档后刷新仍生效（dark-hc 归深色组但 data-theme 写档位名）
  await page.evaluate(() => localStorage.setItem("tc-theme", "dark-hc"));
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark-hc");
});

test("Settings → Appearance：切档即时生效、刷新持久、顶栏按钮双向同步（#58）", async ({ page }) => {
  await stubApi(page);
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => localStorage.setItem("admin.token", "test"));
  await page.goto("/settings/appearance");
  const html = page.locator("html");
  await expect(page.getByTestId("settings-appearance")).toBeVisible();

  // 默认 auto（系统 light）→ data-theme=light
  await expect(html).toHaveAttribute("data-theme", "light");

  // 选「深色」→ 即时生效 + 顶栏 aria 同步（当前深色，深色）
  const darkRadio = page.getByRole("radio", { name: "深色", exact: true });
  await darkRadio.check();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(page.getByTestId("theme-toggle")).toHaveAttribute("aria-label", /当前深色.*深色/);

  // 刷新持久
  await page.reload();
  await expect(html).toHaveAttribute("data-theme", "dark");

  // 顶栏可直接回到跟随系统；设置页同步，系统改色无需刷新。
  await page.getByTestId("theme-toggle").click();
  await expect(html).toHaveAttribute("data-theme", "light");
  await expect(page.getByRole("radio", { name: "跟随系统", exact: true })).toBeChecked();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(html).toHaveAttribute("data-theme", "dark");
});

for (const width of [1440, 375]) {
  test(`Appearance 切换语言并保留选项（${width}px）`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await stubApi(page);
    await page.goto("/settings/appearance");
    const settings = page.getByTestId("settings-appearance");
    await expect(settings.getByRole("heading", { name: "外观" })).toBeVisible();
    await settings.getByRole("radio", { name: "高对比深色", exact: true }).check();
    await settings.getByRole("radio", { name: "绿", exact: true }).check();
    await page.getByRole("button", { name: "Switch to English" }).click();
    await expect(settings.getByRole("heading", { name: "Appearance" })).toBeVisible();
    await expect(settings.getByRole("radio", { name: "High-contrast dark" })).toBeChecked();
    await expect(settings.getByRole("radio", { name: "Green", exact: true })).toBeChecked();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark-hc");
    await expect(page.locator("html")).toHaveAttribute("data-accent", "green");
    const viewportFits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    await expect.poll(viewportFits).toBe(true);
    await page.reload();
    await expect(settings.getByRole("radio", { name: "High-contrast dark" })).toBeChecked();
    await expect(settings.getByRole("radio", { name: "Green", exact: true })).toBeChecked();
    await page.getByRole("button", { name: "切换到中文" }).click();
    await expect(settings.getByRole("heading", { name: "外观" })).toBeVisible();
    await expect.poll(viewportFits).toBe(true);
    await settings.getByRole("button", { name: "主题", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "帮助 · 外观" })).toBeVisible();
  });
}

test("主题存储不可写时，顶栏和 Appearance 仍在当前页同步", async ({ page }) => {
  await stubApi(page);
  await page.addInitScript(() => {
    const getItem = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === "tc-theme") throw new DOMException("Theme storage unavailable", "SecurityError");
      return getItem.call(this, key);
    };
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "tc-theme") throw new DOMException("Theme storage unavailable", "QuotaExceededError");
      return setItem.call(this, key, value);
    };
  });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/settings/appearance");
  const toggle = page.getByTestId("theme-toggle");
  await expect(toggle).toHaveAttribute("aria-label", /当前深色.*跟随系统/);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await toggle.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.getByRole("radio", { name: "浅色", exact: true })).toBeChecked();
});

test("Settings → Appearance：accent 三主色系切换、默认无属性、刷新持久（#59）", async ({ page }) => {
  await stubApi(page);
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => localStorage.setItem("admin.token", "test"));
  await page.goto("/settings/appearance");
  const html = page.locator("html");
  await expect(page.getByTestId("appearance-accent-group")).toBeVisible();

  // 默认 blue → data-accent 不写属性（:root 基线）
  await expect(html).not.toHaveAttribute("data-accent", /.+/);

  // 选「绿」→ data-accent=green 即时生效，链接色随 token 切换
  await page.getByRole("radio", { name: "绿", exact: true }).check();
  await expect(html).toHaveAttribute("data-accent", "green");
  const linkColor = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--tc-link").trim(),
  );
  expect(linkColor).toBe("#15803d");

  // 刷新持久；再切紫验证可逆
  await page.reload();
  await expect(html).toHaveAttribute("data-accent", "green");
  await page.getByRole("radio", { name: "紫", exact: true }).check();
  await expect(html).toHaveAttribute("data-accent", "violet");

  // 回默认蓝 → 属性移除 + localStorage 归位
  await page.getByRole("radio", { name: "蓝（默认）", exact: true }).check();
  await expect(html).not.toHaveAttribute("data-accent", /.+/);
  const stored = await page.evaluate(() => localStorage.getItem("tc-accent"));
  expect(stored).toBe("blue");
});

test("暗色档 axe 扫描 Dashboard 无 critical", async ({ page }) => {
  await stubApi(page);
  await page.addInitScript(() => localStorage.setItem("tc-theme", "dark"));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "仪表盘", exact: true })).toBeVisible();

  const results = await new AxeBuilder({ page }).analyze();
  const critical = results.violations.filter((v) => v.impact === "critical");
  expect(
    critical.map((v) => ({ id: v.id, help: v.help, nodes: v.nodes.map((n) => n.target) })),
    "critical a11y violations on dark dashboard",
  ).toEqual([]);
});
