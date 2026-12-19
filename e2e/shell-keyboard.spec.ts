import { test, expect, type Page } from "@playwright/test";

import { mockBrandingApi, mockDashboardApi, mockEntityApi, mockSettingsApi } from "./helpers";

// #611 C03 顶栏菜单键盘 + #541 D09 账户部署身份三态（单次 health 请求，菜单展开才发起）。
// 基线：工作树 27c826b；shell.spec.ts 已覆盖路由/几何/Enter 直达，本 spec 只补键盘与版本对账。

type HealthBody = Record<string, unknown>;

async function openShell(
  page: Page,
  health?: HealthBody,
  healthStatus = 200,
  healthGate?: () => Promise<void>,
): Promise<{ healthCount: () => number }> {
  await mockDashboardApi(page);
  await mockSettingsApi(page);
  await mockBrandingApi(page);
  await mockEntityApi(page);
  let count = 0;
  await page.route("**/api/health", async (route) => {
    count++;
    if (healthGate) await healthGate();
    const body: HealthBody = {
      ok: true,
      status: "ok",
      version: "0.1.0",
      ts: "2026-11-29T08:00:00.000Z",
      environment: "test",
      db: "ok",
      ...health,
    };
    return route.fulfill({
      status: healthStatus,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  });
  await page.goto("/");
  // 默认 locale 为 zh-CN（见下方 HELP/ACCOUNT/NOTIFICATIONS 中文锚点），标题锚点同步为中文。
  await expect(page.getByRole("heading", { name: "仪表盘", exact: true })).toBeVisible();
  return { healthCount: () => count };
}

/** 剪贴板桩：navigator.clipboard 是 getter-only，须 defineProperty；写入内容记录到 window.__copied。 */
async function stubClipboard(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, "__copied", { value: "", writable: true });
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: (text: string) => {
          (window as unknown as { __copied: string }).__copied = text;
          return Promise.resolve();
        },
      },
      configurable: true,
    });
  });
}

const HELP = "帮助"; // 默认中文 locale（shell.nav/help 键）
const ACCOUNT = "账户";
const NOTIFICATIONS = "通知";

test.describe("#611 C03 顶栏菜单键盘（桌面）", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("帮助：ArrowDown 打开并聚焦首项，Arrow 循环，Esc 归还触发器，可再次打开", async ({ page }) => {
    await openShell(page);
    const trigger = page.getByRole("button", { name: HELP, exact: true });
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menu")).toBeVisible();
    const items = page.getByRole("menuitem");
    await expect(items.first()).toBeFocused();

    await page.keyboard.press("ArrowDown");
    await expect(items.nth(1)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(items.nth(2)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(items.nth(1)).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await trigger.press("ArrowDown");
    await expect(items.first()).toBeFocused();
  });

  test("帮助：ArrowUp 打开聚焦末项；Enter 打开同样可用", async ({ page }) => {
    await openShell(page);
    const trigger = page.getByRole("button", { name: HELP, exact: true });
    await trigger.focus();
    await page.keyboard.press("ArrowUp");
    const items = page.getByRole("menuitem");
    await expect(items.last()).toBeFocused();
    await page.keyboard.press("Escape");
    await trigger.press("Enter");
    await expect(items.first()).toBeFocused();
  });

  test("账户：复制与退出均为可键盘循环的 menuitem，Esc 归还触发器", async ({ page }) => {
    await openShell(page, {
      cloudflareVersion: { id: "deployment-abc", tag: "gh-27c826bdeploy", timestamp: "2026-11-29T08:30:00Z" },
    });
    const trigger = page.getByRole("button", { name: ACCOUNT, exact: true });
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    const copy = page.getByRole("menuitem", { name: "复制部署标识", exact: true });
    const logout = page.getByRole("menuitem", { name: "退出登录" });
    await expect(copy).toBeFocused(); // 首项（身份区在退出之前）
    await page.keyboard.press("ArrowDown");
    await expect(logout).toBeFocused();
    await page.keyboard.press("ArrowDown"); // 循环回首项
    await expect(copy).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await expect(page.getByRole("menu")).toHaveCount(0);
  });

  test("通知：静态面板无 menu 语义、不进条目循环、Tab 关闭、Esc 归还", async ({ page }) => {
    await openShell(page);
    const trigger = page.getByRole("button", { name: NOTIFICATIONS, exact: true });
    await expect(trigger).not.toHaveAttribute("aria-haspopup", /.+/);
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("status")).toBeVisible();
    await expect(trigger).toBeFocused(); // 无 menuitem → 焦点留在触发器
    await page.keyboard.press("ArrowDown"); // 无循环目标，不报错
    await expect(trigger).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("status")).toHaveCount(0);
    await trigger.focus();
    await trigger.press("ArrowDown");
    await expect(page.getByRole("status")).toBeVisible();
    await trigger.press("Escape");
    await expect(page.getByRole("status")).toHaveCount(0);
  });

  test("外部点击关闭不抢目标焦点", async ({ page }) => {
    await openShell(page);
    const trigger = page.getByRole("button", { name: HELP, exact: true });
    await trigger.click();
    await expect(page.getByRole("menu")).toBeVisible();
    // 打开全局搜索（真实可聚焦目标）；菜单关闭后焦点在搜索输入，不被抢回触发器。
    await page.getByRole("button", { name: "打开搜索", exact: true }).click();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "全局搜索" })).toBeFocused();
  });
  test("帮助详情：Esc 与关闭按钮两种出口都把焦点还给顶栏帮助触发器", async ({ page }) => {
    await openShell(page);
    const helpTrigger = page.getByRole("button", { name: HELP, exact: true });
    const openFirstTopic = async () => {
      await helpTrigger.focus();
      await helpTrigger.press("ArrowDown");
      await page.getByRole("menuitem").first().press("Enter");
      const dialog = page.getByRole("dialog", { name: /帮助 · 广告活动/ });
      await expect(dialog).toBeVisible();
      return dialog;
    };
    // Esc 出口
    let dialog = await openFirstTopic();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(helpTrigger).toBeFocused();
    // 关闭按钮出口
    dialog = await openFirstTopic();
    await dialog.getByRole("button", { name: "关闭" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(helpTrigger).toBeFocused();
  });
});

test.describe("#611 C03 顶栏菜单键盘（窄屏）", () => {
  test.use({ viewport: { width: 375, height: 667 } });

  test("窄屏帮助：键盘打开、Esc 归还、再次打开", async ({ page }) => {
    await openShell(page);
    const trigger = page.getByRole("button", { name: HELP, exact: true });
    await trigger.focus();
    await trigger.press("Enter");
    await expect(page.getByRole("menuitem").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await trigger.press("ArrowDown");
    await expect(page.getByRole("menuitem").first()).toBeFocused();
  });
});

test.describe("#1542 移动侧栏焦点/键盘闭环（窄屏）", () => {
  test.use({ viewport: { width: 375, height: 667 } });

  const insideSidebar = (page: Page) => page.evaluate(() => document.activeElement?.closest("#app-sidebar") !== null);

  test("打开后焦点入栏、Tab 循环不穿透、Esc 关闭还焦并恢复滚动锁", async ({ page }) => {
    await openShell(page);
    const toggle = page.getByRole("button", { name: "切换侧栏", exact: true });
    const sidebar = page.getByTestId("app-sidebar");
    await expect(toggle).toHaveAttribute("aria-controls", "app-sidebar");
    await expect(sidebar).toHaveAttribute("id", "app-sidebar");
    await toggle.focus();
    await toggle.press("Enter");

    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(sidebar).not.toHaveAttribute("inert", "");
    await expect(sidebar).toHaveAttribute("role", "dialog");
    await expect(page.locator("#main-content")).toHaveAttribute("inert", "");
    await expect(page.getByTestId("sidebar-overlay")).toHaveAttribute("aria-hidden", "true");
    await expect.poll(() => insideSidebar(page)).toBe(true);
    expect(await page.evaluate(() => document.body.style.overflow)).toBe("hidden");

    // Tab / Shift+Tab 在侧栏内循环，不会进入被遮罩的主内容或顶栏。
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press("Tab");
      expect(await insideSidebar(page), `Tab #${i + 1} escaped the sidebar`).toBe(true);
    }
    await page.keyboard.press("Shift+Tab");
    expect(await insideSidebar(page)).toBe(true);

    await page.keyboard.press("Escape");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(sidebar).toHaveAttribute("inert", "");
    await expect(toggle).toBeFocused();
    expect(await page.evaluate(() => document.body.style.overflow)).toBe("");
    await expect(page.locator("#main-content")).not.toHaveAttribute("inert", "");
    await expect(page.getByTestId("sidebar-overlay")).toHaveCount(0);

    // 遮罩点击同样关闭并归还焦点。
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await page.getByTestId("sidebar-overlay").click({ position: { x: 320, y: 120 } });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toBeFocused();
    await expect(sidebar).toHaveAttribute("inert", "");
  });

  test("路由变化（含浏览器后退）自动关闭移动侧栏", async ({ page }) => {
    await openShell(page);
    const toggle = page.getByRole("button", { name: "切换侧栏", exact: true });
    const sidebar = page.getByTestId("app-sidebar");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await sidebar.locator('a[href="/offers"]').click();
    await expect(page).toHaveURL(/\/offers$/);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(sidebar).toHaveAttribute("inert", "");
    await expect(page.getByTestId("sidebar-overlay")).toHaveCount(0);

    // 后退（pathname 变化）时自动关闭，不依赖点击链接分支。
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect.poll(() => insideSidebar(page)).toBe(true);
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(sidebar).toHaveAttribute("inert", "");
    await expect(page.getByTestId("sidebar-overlay")).toHaveCount(0);
    expect(await page.evaluate(() => document.body.style.overflow)).toBe("");
  });
});

test.describe("#1542 帮助菜单短视口滚动（F-SHELL-06）", () => {
  test.use({ viewport: { width: 375, height: 400 } });

  test("帮助菜单限制在视口内可滚动，并关联触发器（aria-controls/labelledby）", async ({ page }) => {
    await openShell(page);
    const trigger = page.getByRole("button", { name: HELP, exact: true });
    await trigger.click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem").first()).toBeVisible();
    const triggerId = await trigger.getAttribute("id");
    expect(triggerId).toBeTruthy();
    await expect(trigger).toHaveAttribute("aria-controls", (await menu.getAttribute("id")) as string);
    await expect(menu).toHaveAttribute("aria-labelledby", triggerId!);
    const metrics = await menu.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        bottom: box.bottom,
        viewportHeight: window.innerHeight,
        overflowY: style.overflowY,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
      };
    });
    expect(metrics.bottom).toBeLessThanOrEqual(metrics.viewportHeight);
    expect(["auto", "scroll"]).toContain(metrics.overflowY);
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
    // 末项可滚动到达。
    const last = menu.getByRole("menuitem").last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  });
});

test.describe("#541 D09 账户部署身份三态与单次请求", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("有元数据：菜单展开才发起 health（0→1），显示真实 tag/timestamp 原字节，复制写入精确 payload", async ({
    page,
  }) => {
    await stubClipboard(page);
    const api = await openShell(page, {
      cloudflareVersion: { id: "deployment-abc", tag: "gh-27c826bdeploy", timestamp: "2026-11-29T08:30:00Z" },
    });
    // HealthBadge/DeployIdentity 仅在账户菜单展开时挂载：展开前不请求。
    expect(api.healthCount()).toBe(0);
    const trigger = page.getByRole("button", { name: ACCOUNT, exact: true });
    await trigger.click();
    await expect(page.getByTestId("deploy-identity")).toBeVisible();
    await expect(page.getByTestId("deploy-tag")).toHaveText("gh-27c826bdeploy");
    await expect(page.getByTestId("deploy-timestamp")).toHaveText("2026-11-29T08:30:00Z");
    // 同 key inflight dedupe：两个展示块共享一次请求，保持 1。
    expect(api.healthCount()).toBe(1);
    const copy = page.getByRole("menuitem", { name: "复制部署标识", exact: true });
    await copy.click();
    await expect(copy).toBeFocused(); // 点击后焦点在按钮本身（页面行为，不强制回触发器）
    const copied = await page.evaluate(() => (window as unknown as { __copied: string }).__copied);
    expect(copied).toBe("tag: gh-27c826bdeploy\ntimestamp: 2026-11-29T08:30:00Z");
    expect(api.healthCount()).toBe(1);
  });

  test("无元数据：显示产品版本并明示缺少部署元数据，不伪造 tag，复制项禁用", async ({ page }) => {
    await openShell(page, {});
    await page.getByRole("button", { name: ACCOUNT, exact: true }).click();
    await expect(page.getByTestId("deploy-identity-fallback")).toBeVisible();
    await expect(page.getByTestId("deploy-product-version")).toContainText("0.1.0");
    await expect(page.getByTestId("deploy-no-metadata")).toBeVisible();
    await expect(page.getByTestId("deploy-tag")).toHaveCount(0);
    await expect(page.getByTestId("deploy-copy")).toHaveAttribute("aria-disabled", "true");
  });

  test("cold health：首项恒为复制（aria-disabled），resolve 后暖缓存启用且不抢焦点", async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    await openShell(
      page,
      { cloudflareVersion: { id: "deployment-abc", tag: "gh-27c826bdeploy", timestamp: "2026-11-29T08:30:00Z" } },
      200,
      () => gate,
    );
    const trigger = page.getByRole("button", { name: ACCOUNT, exact: true });
    await trigger.click();
    const copy = page.getByTestId("deploy-copy");
    await expect(copy).toBeVisible();
    // health 未到：复制项仍为首项且 aria-disabled（首项不是退出项，ArrowDown/Enter 不会直接登出）。
    await expect(copy).toHaveAttribute("aria-disabled", "true");
    await expect(copy).toBeFocused();
    // 暖缓存：resolve 后启用，且结果到达不抢用户当前焦点。
    release();
    await expect(copy).toHaveAttribute("aria-disabled", "false");
    await expect(copy).toBeFocused();
  });

  test("健康读取失败：版本不可用，不展示伪造版本", async ({ page }) => {
    await openShell(page, {}, 500);
    await page.getByRole("button", { name: ACCOUNT, exact: true }).click();
    await expect(page.getByTestId("deploy-identity-unavailable")).toBeVisible();
    await expect(page.getByTestId("deploy-tag")).toHaveCount(0);
    await expect(page.getByTestId("deploy-identity-fallback")).toHaveCount(0);
    await expect(page.getByTestId("health-status")).toHaveText("不可达");
  });
});

test.describe("#1185 侧栏导航激活与分组 aria-controls", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  async function openTrends(page: Page) {
    await mockDashboardApi(page);
    await mockSettingsApi(page);
    await mockBrandingApi(page);
    await mockEntityApi(page);
    await page.route("**/api/report/over**", (route) =>
      route.fulfill({ json: { ok: true, dim: "campaignId", since: "", rows: [] } }),
    );
    await page.route("**/api/report/group**", (route) =>
      route.fulfill({ json: { ok: true, dims: ["flowId"], rows: [], has_more: false } }),
    );
    await page.route("**/api/runtime/currency", (route) => route.fulfill({ json: { currency: "USD" } }));
    await page.route("**/api/runtime/custom-metrics**", (route) => route.fulfill({ json: { ok: true, items: [] } }));
    await page.goto("/reports/trends");
    await expect(page.getByRole("heading", { name: "趋势", exact: true })).toBeVisible();
  }

  test("/reports/trends：标题仍为 趋势 · 报表；高亮顶层 Trends，不误亮 Reports 分组", async ({ page }) => {
    await openTrends(page);
    await expect(page).toHaveTitle("趋势 · 报表 · Traffic Console");
    const sidebar = page.getByTestId("app-sidebar");
    const trendsLink = sidebar.locator('a[href="/trends"]');
    await expect(trendsLink).toHaveAttribute("aria-current", "page");
    await expect(trendsLink).toHaveAttribute("data-active", "true");
    // 决策（#1185）：/reports/trends 是 Trends 的旧深链，只高亮 Trends；Reports 分组保持折叠。
    const reports = page.getByTestId("app-nav-reports");
    await expect(reports).toHaveAttribute("aria-expanded", "false");
    await expect(reports).toHaveAttribute("aria-controls", "app-nav-group-reports");
    await expect(page.locator("#app-nav-group-reports")).toHaveCount(0);
    await expect(page).toHaveURL(/\/reports\/trends$/);
  });

  test("分组按钮 aria-controls 指向展开后的子 ul id；非激活分组不误高亮", async ({ page }) => {
    await openShell(page);
    const sidebar = page.getByTestId("app-sidebar");
    const reports = page.getByTestId("app-nav-reports");
    await reports.click();
    await expect(reports).toHaveAttribute("aria-expanded", "true");
    await expect(reports).toHaveAttribute("aria-controls", "app-nav-group-reports");
    const list = page.locator("#app-nav-group-reports");
    await expect(list).toBeVisible();
    // 子 ul 内包含报表子路由链接（Clicks log）。
    await expect(list.locator('a[href="/reports/clicks"]')).toBeVisible();
    // 首页只高亮 Dashboard；分组按钮不带 aria-current（仅链接带）。
    const dashboard = sidebar.locator('a[href="/"]');
    await expect(dashboard).toHaveAttribute("aria-current", "page");
    await expect(page.locator('#app-sidebar a[aria-current="page"]')).toHaveCount(1);
    // Settings 分组：同样有 aria-controls，展开前无对应 ul。
    const settings = page.getByTestId("app-nav-settings");
    await expect(settings).toHaveAttribute("aria-controls", "app-nav-group-settings");
    await expect(page.locator("#app-nav-group-settings")).toHaveCount(0);
  });
});
