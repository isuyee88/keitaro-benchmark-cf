import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { mockBrandingApi, mockDashboardApi, mockEntityApi, mockSettingsApi } from "./helpers";

// #881 Phase 2：全局搜索已迁移到 @mantine/spotlight 命令面板。
// 入口为顶栏搜索按钮（打开 Spotlight 对话框）；输入聚焦、对象联想、Enter 直达路由、
// 键盘选与 Escape 关闭均由 Spotlight 内置提供。本 spec 覆盖移动端入口 + 桌面端入口 + a11y。

async function openPage(page: Page) {
  await mockDashboardApi(page);
  await mockSettingsApi(page);
  await mockBrandingApi(page);
  await mockEntityApi(page);
  await page.route("**/api/admin/campaigns?**", (route) => {
    const q = new URL(route.request().url()).searchParams.get("q") ?? "";
    return route.fulfill({
      json: {
        ok: true,
        rows: "camp mobile".includes(q.toLowerCase())
          ? [{ id: "548", name: "Camp Mobile", state: "active", created_at: "2026-11-28T00:00:00Z" }]
          : [],
        total: q.toLowerCase().startsWith("camp") ? 1 : 0,
      },
    });
  });
  await page.goto("/offers");
}

const trigger = (page: Page) => page.getByRole("button", { name: "打开搜索" });
const dialog = (page: Page) => page.getByRole("dialog", { name: "全局搜索" });
const input = (page: Page) => dialog(page).getByRole("textbox", { name: "全局搜索" });

test.describe("全局搜索（移动端）", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test.beforeEach(async ({ page }) => openPage(page));

  test("触摸打开聚焦输入并选中 Campaign 直达带 q 的列表", async ({ page }) => {
    const t = trigger(page);
    await expect(t).toBeVisible();
    const box = await t.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(40);
    expect(box?.height).toBeGreaterThanOrEqual(40);
    await t.tap();
    await expect(input(page)).toBeFocused();
    await input(page).fill("camp");
    const hit = dialog(page).getByTestId("search-object-campaigns").getByRole("button", { name: "Camp Mobile" });
    await expect(hit).toBeVisible();
    await hit.tap();
    await expect(page).toHaveURL(/\/campaigns\?q=Camp%20Mobile$/);
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.getByTestId("object-list-campaigns")).toBeVisible();
  });

  test("键盘打开、聚焦输入、Escape 关闭并归还触发器焦点", async ({ page }) => {
    const t = trigger(page);
    await t.focus();
    await page.keyboard.press("Enter");
    await expect(input(page)).toBeFocused();
    // 焦点陷阱：Shift+Tab 后焦点仍在对话框内。
    await page.keyboard.press("Shift+Tab");
    await expect.poll(() => dialog(page).evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(t).toBeFocused();
  });

  test("打开搜索会关闭侧栏，导航结果直达路由", async ({ page }) => {
    const sidebar = page.getByRole("button", { name: "切换侧栏" });
    await sidebar.click();
    await expect(sidebar).toHaveAttribute("aria-expanded", "true");
    await trigger(page).click();
    await expect(sidebar).toHaveAttribute("aria-expanded", "false");
    await input(page).fill("点击日志");
    await dialog(page).getByRole("button", { name: "点击日志", exact: true }).click();
    await expect(page).toHaveURL(/\/reports\/clicks(?:\?|$)/);
    await expect(dialog(page)).toHaveCount(0);
  });

  test("空结果展示空态，Escape 后重开口令清空输入", async ({ page }) => {
    await trigger(page).click();
    await input(page).fill("does-not-exist-548");
    await expect(dialog(page).getByText("无匹配项", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await trigger(page).click();
    await expect(input(page)).toHaveValue("");
  });

  test("移动端搜索对话框无 serious/critical a11y 违规", async ({ page }) => {
    await trigger(page).click();
    await input(page).fill("camp");
    await expect(dialog(page).getByTestId("search-object-campaigns")).toBeVisible();
    const result = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
    expect(result.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
  });

  test("英文文案与触摸关闭在窄屏可用", async ({ page }) => {
    await page.getByTestId("language-switcher").click();
    const t = page.getByRole("button", { name: "Open search", exact: true });
    await t.tap();
    await expect(page.getByRole("dialog", { name: "Global search" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(t).toBeFocused();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});

test("桌面端：触发器打开命令面板，对象检索与 Enter 直达可用", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openPage(page);
  await expect(trigger(page)).toBeVisible();
  await trigger(page).click();
  await input(page).fill("camp");
  await expect(dialog(page).getByTestId("search-object-campaigns")).toBeVisible();
  await input(page).press("Enter"); // 首个命中：动作 Campaigns
  await expect(page).toHaveURL(/\/campaigns$/);
  await trigger(page).click();
  await input(page).fill("Offers");
  await dialog(page).getByRole("button", { name: "Offers", exact: true }).click();
  await expect(page).toHaveURL(/\/offers$/);
});
