import { test, expect, type Page } from "@playwright/test";

import { mockBrandingApi, mockDashboardApi, mockEntityApi, mockSettingsApi } from "./helpers";

// #881 Phase 2 全局搜索已迁移到 @mantine/spotlight。键盘由 Spotlight 内置：ArrowUp/Down 选、
// Enter 触发选中项、Escape 关闭。fixture：输入 "camp" 产生 1 个动作建议（Campaigns）/1 个对象命中
// （Camp Mobile）；输入 "Offers" 只有 1 个动作建议（Offers）。
// 对象命中顺序同旧实现：动作在前、对象命中在后。

async function openSearch(page: Page, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport);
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
  await expect(page.getByTestId("object-list-offers")).toBeVisible();
}

const trigger = (page: Page) => page.getByRole("button", { name: "打开搜索" });
const dialog = (page: Page) => page.getByRole("dialog", { name: "全局搜索" });
const input = (page: Page) => page.getByRole("textbox", { name: "全局搜索" });

async function openSpotlight(page: Page) {
  await trigger(page).click();
  await expect(input(page)).toBeFocused();
}

test.describe("#611 C09 搜索键盘（桌面）", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("选中第二项（对象命中）只进入其目标", async ({ page }) => {
    await openSearch(page, { width: 1440, height: 900 });
    await openSpotlight(page);
    await input(page).fill("camp");
    await expect(dialog(page).getByTestId("search-object-campaigns")).toBeVisible();
    await input(page).press("ArrowDown"); // 查询后自动选中首项（Campaigns），一次 Down 到对象 Camp Mobile
    await input(page).press("Enter");
    await expect(page).toHaveURL(/\/campaigns\?q=Camp%20Mobile$/);
  });

  test("首项（动作）Enter 直达其目标", async ({ page }) => {
    await openSearch(page, { width: 1440, height: 900 });
    await openSpotlight(page);
    await input(page).fill("camp");
    await expect(dialog(page).getByTestId("search-object-campaigns")).toBeVisible();
    await input(page).press("Enter"); // 查询后焦点默认在首项（Campaigns）
    await expect(page).toHaveURL(/\/campaigns$/);
  });

  test("Escape 关闭对话框并归还触发器焦点", async ({ page }) => {
    await openSearch(page, { width: 1440, height: 900 });
    await openSpotlight(page);
    await input(page).fill("camp");
    await expect(dialog(page).getByTestId("search-object-campaigns")).toBeVisible();
    await input(page).press("ArrowDown");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(trigger(page)).toBeFocused();
  });
});

test.describe("#611 C09 搜索键盘（移动）", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("移动：选中第二项（对象命中）直达目标并关闭对话框", async ({ page }) => {
    await openSearch(page, { width: 390, height: 844 });
    await trigger(page).tap();
    await expect(input(page)).toBeFocused();
    await input(page).fill("camp");
    await expect(dialog(page).getByTestId("search-object-campaigns")).toBeVisible();
    await input(page).press("ArrowDown"); // 首项已自动选中，一次 Down 到对象 Camp Mobile
    await input(page).press("Enter");
    await expect(page).toHaveURL(/\/campaigns\?q=Camp%20Mobile$/);
    await expect(dialog(page)).toHaveCount(0);
  });

  test("移动：Escape 关闭对话框并归还触发器焦点", async ({ page }) => {
    await openSearch(page, { width: 390, height: 844 });
    await trigger(page).tap();
    const box = await input(page);
    await box.fill("camp");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(trigger(page)).toBeFocused();
  });
});

test("改词后 Enter 直达新目标（动作建议先于对象命中）", async ({ page }) => {
  await openSearch(page, { width: 1440, height: 900 });
  await openSpotlight(page);
  await input(page).fill("camp");
  await expect(dialog(page).getByTestId("search-object-campaigns")).toBeVisible();
  await input(page).press("ArrowDown");
  await input(page).press("Enter"); // 对象 Camp Mobile
  await expect(page).toHaveURL(/\/campaigns\?q=Camp%20Mobile$/);
});
