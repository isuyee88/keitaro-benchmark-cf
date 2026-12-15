import { test, expect, type Page } from "@playwright/test";

import { mockBrandingApi, mockDashboardApi, mockEntityApi, mockSettingsApi } from "./helpers";

// #541 通知中心：真实信号列表、未读角标、来源页跳转、空态/失败态与键盘可用性。
// 数据项 at 固定在过去（2026-01-01），保证「打开＝标记已读」后角标确定性归零
// （不依赖测试机时钟相对未来时间的行为）。

const ITEMS = [
  {
    id: "domain:1",
    kind: "domain",
    severity: "warning",
    at: "2026-01-01T03:00:00.000Z",
    detail: "broken.example.com：no A/AAAA records",
    entity: { type: "domain", id: "1" },
  },
  {
    id: "rollup:2026-01-01T00:00:00.000Z",
    kind: "rollup",
    severity: "error",
    at: "2026-01-01T02:00:00.000Z",
    detail: "AE query failed",
    entity: null,
  },
  {
    id: "postback:42",
    kind: "postback",
    severity: "error",
    at: "2026-01-01T01:00:00.000Z",
    detail: "POST https://tracker.example.com · HTTP 500",
    entity: { type: "campaign_id", id: "camp-1" },
  },
];

async function openShellWithNotifications(
  page: Page,
  items: unknown[] = ITEMS,
  status = 200,
  gate?: Promise<void>,
): Promise<void> {
  await mockDashboardApi(page);
  await mockSettingsApi(page);
  await mockBrandingApi(page);
  await mockEntityApi(page);
  await page.route("**/api/admin/notifications*", async (route) => {
    if (gate) await gate;
    return route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(
        status === 200
          ? { ok: true, generatedAt: "2026-01-01T04:00:00.000Z", limit: 20, items }
          : { ok: false, status, error: "unauthorized" },
      ),
    });
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
}

test.describe("#541 通知中心", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("有未读事件时角标 > 0；打开面板后标记已读、角标归零", async ({ page }) => {
    await openShellWithNotifications(page);
    const badge = page.getByTestId("notifications-badge");
    await expect(badge).toHaveText("3");
    const trigger = page.getByRole("button", { name: /^通知/ });
    await expect(trigger).toHaveAccessibleName("通知（3 条未读）");

    await trigger.click();
    // 3 条通知各含 1 个主条目 + 1 个静音菜单项；静音动作也纳入 menuitem 键盘循环。
    await expect(page.getByRole("menuitem")).toHaveCount(6);
    await expect(page.getByTestId("notification-mute-domain:1")).toHaveAttribute("role", "menuitem");
    await expect(page.getByTestId("notification-domain")).toBeVisible();
    await expect(page.getByTestId("notification-rollup")).toBeVisible();
    await expect(page.getByTestId("notification-postback")).toBeVisible();
    await page.keyboard.press("Escape");
    // 打开即视为已读：角标消失，触发器回到静态名。
    await expect(page.getByTestId("notifications-badge")).toHaveCount(0);
    await expect(trigger).toHaveAccessibleName("通知");
  });

  test("点击通知条目跳转到来源页（域名→/domains，汇总→/maintenance/logs）", async ({ page }) => {
    await openShellWithNotifications(page);
    await page.getByRole("button", { name: /^通知/ }).click();
    await page.getByTestId("notification-domain").click();
    await expect(page).toHaveURL(/\/domains(?:\?|$)/);

    await openShellWithNotifications(page);
    await page.getByRole("button", { name: /^通知/ }).click();
    await page.getByTestId("notification-rollup").click();
    await expect(page).toHaveURL(/\/maintenance\/logs(?:\?|$)/);
  });

  test("无事件时显示明确空态，不伪造通知、无 menuitem", async ({ page }) => {
    await openShellWithNotifications(page, []);
    const trigger = page.getByRole("button", { name: "通知", exact: true });
    await expect(trigger).not.toHaveAttribute("aria-haspopup", /.+/);
    await trigger.click();
    const empty = page.getByTestId("notifications-empty");
    await expect(empty).toBeVisible();
    await expect(empty).toHaveText("暂无通知");
    await expect(page.getByRole("menuitem")).toHaveCount(0);
  });

  test("读取失败显示「不可用」空态，不跳登录、不中断当前页", async ({ page }) => {
    await openShellWithNotifications(page, [], 401);
    await page.getByRole("button", { name: "通知", exact: true }).click();
    const empty = page.getByTestId("notifications-empty");
    await expect(empty).toBeVisible();
    await expect(empty).toHaveText("通知暂不可用");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
  });

  test("键盘：ArrowDown 打开聚焦首项、Arrow 循环、Esc 归还触发器", async ({ page }) => {
    await openShellWithNotifications(page);
    const trigger = page.getByRole("button", { name: /^通知/ });
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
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
  });

  test("键盘可到达并触发静音，静音后焦点留在菜单内且条目移除", async ({ page }) => {
    await openShellWithNotifications(page);
    const trigger = page.getByRole("button", { name: /^通知/ });
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    const items = page.getByRole("menuitem");
    await expect(items.first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    const mute = page.getByTestId("notification-mute-domain:1");
    await expect(mute).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("notification-domain")).toHaveCount(0);
    await expect(page.getByTestId("notification-mute-domain:1")).toHaveCount(0);
    await expect(page.getByRole("menuitem")).toHaveCount(4);
    // 静音项卸载后焦点交给相邻条目（不丢到 body）。
    await expect(page.getByTestId("notification-rollup")).toBeFocused();
  });

  test("加载中打开、数据到达不抢已主动移走的焦点", async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    await openShellWithNotifications(page, ITEMS, 200, gate);
    const trigger = page.getByRole("button", { name: /^通知/ });
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("status")).toContainText("加载中");
    // 用户主动把焦点移到主题切换按钮（菜单仍开着）。
    await page.getByTestId("theme-toggle").focus();
    release();
    await expect(page.getByRole("menuitem").first()).toBeVisible();
    await expect(page.getByTestId("theme-toggle")).toBeFocused();
  });

  test("加载中打开、焦点仍在触发器时数据到达自动聚焦首项", async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    await openShellWithNotifications(page, ITEMS, 200, gate);
    const trigger = page.getByRole("button", { name: /^通知/ });
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("status")).toContainText("加载中");
    release();
    await expect(page.getByRole("menuitem").first()).toBeFocused();
  });

  test("窄屏 375px：菜单与条目不溢出视口", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await openShellWithNotifications(page);
    await page.getByRole("button", { name: /^通知/ }).click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    const box = (await menu.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(375);
    const item = page.getByTestId("notification-domain");
    await expect(item).toBeVisible();
  });
});
