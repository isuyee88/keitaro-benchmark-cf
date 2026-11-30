import { test, expect, type Page } from "@playwright/test";

import { mockBrandingApi, mockDashboardApi, mockEntityApi, mockSettingsApi } from "./helpers";

// #611 C09 全局搜索键盘：动作建议 + 对象命中组成同一选择集合，
// ArrowUp/Down、Enter 激活当前项、Escape；桌面/移动各 3 条路径（共 6 条）。
// fixture：输入 "camp" 产生 1 个动作建议（Campaigns）+ 1 个对象命中（Camp Mobile）；
// 输入 "Offers" 只有 1 个动作建议（Offers）。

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
  // 语言中立：不依赖 heading 文案（zh-CN“推广产品”/en“Offers”）。
  await expect(page.getByTestId("object-list-offers")).toBeVisible();
}

const inputSel = (page: Page, mobile: boolean) =>
  mobile
    ? page.getByRole("dialog", { name: "全局搜索" }).getByRole("combobox")
    : page.getByRole("combobox", { name: "全局搜索" });

test.describe("#611 C09 搜索键盘（桌面）", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("选中第二项（对象命中）只进入其目标", async ({ page }) => {
    await openSearch(page, { width: 1440, height: 900 });
    const input = inputSel(page, false);
    await input.fill("camp");
    await expect(page.getByTestId("search-object-campaigns")).toBeVisible();
    await input.press("ArrowDown"); // 首项：动作 Campaigns
    await expect(input).toHaveAttribute("aria-activedescendant", /-a-Campaigns$/);
    await input.press("ArrowDown"); // 第二项：对象 Camp Mobile
    await input.press("Enter");
    await expect(page).toHaveURL(/\/campaigns\?q=Camp%20Mobile$/);
  });

  test("选中首项（动作）只进入动作目标", async ({ page }) => {
    await openSearch(page, { width: 1440, height: 900 });
    const input = inputSel(page, false);
    await input.fill("camp");
    await expect(page.getByTestId("search-object-campaigns")).toBeVisible();
    await input.press("ArrowDown");
    await input.press("Enter");
    await expect(page).toHaveURL(/\/campaigns$/);
  });

  test("Escape 关闭结果并保持输入焦点，活动项清空", async ({ page }) => {
    await openSearch(page, { width: 1440, height: 900 });
    const input = inputSel(page, false);
    await input.fill("camp");
    await expect(page.getByRole("listbox")).toBeVisible();
    await input.press("ArrowDown");
    await input.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(input).toBeFocused();
    await expect(input).not.toHaveAttribute("aria-activedescendant", /.+/);
  });
});

test.describe("#611 C09 搜索键盘（移动）", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("移动：选中第二项（对象命中）直达目标并关闭对话框", async ({ page }) => {
    await openSearch(page, { width: 390, height: 844 });
    const trigger = page.getByRole("button", { name: "打开搜索", exact: true });
    await trigger.tap();
    const input = inputSel(page, true);
    await expect(input).toBeFocused();
    await input.fill("camp");
    await expect(page.getByTestId("search-object-campaigns")).toBeVisible();
    await input.press("ArrowDown");
    await input.press("ArrowDown");
    await input.press("Enter");
    await expect(page).toHaveURL(/\/campaigns\?q=Camp%20Mobile$/);
    await expect(page.getByRole("dialog", { name: "全局搜索" })).toHaveCount(0);
  });

  test("移动：Escape 关闭对话框并归还触发器焦点", async ({ page }) => {
    await openSearch(page, { width: 390, height: 844 });
    const trigger = page.getByRole("button", { name: "打开搜索", exact: true });
    await trigger.tap();
    const input = inputSel(page, true);
    await input.fill("camp");
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "全局搜索" })).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
});

test("结果更新后活动项不指向卸载元素：改词后 Enter 直达新目标", async ({ page }) => {
  await openSearch(page, { width: 1440, height: 900 });
  const input = inputSel(page, false);
  await input.fill("camp");
  await expect(page.getByTestId("search-object-campaigns")).toBeVisible();
  await input.press("ArrowDown");
  await input.press("ArrowDown"); // 第二项
  await input.fill("Offers"); // 集合变化 → 活动项重置（新集合只有 1 个动作）
  await expect(page.getByRole("option", { name: "推广产品", exact: true })).toBeVisible();
  await expect(input).not.toHaveAttribute("aria-activedescendant", /.+/);
  await input.press("Enter");
  await expect(page).toHaveURL(/\/offers$/);
});
