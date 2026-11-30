import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { mockBrandingApi, mockDashboardApi, mockEntityApi, mockSettingsApi } from "./helpers";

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

test.describe("Mobile global search", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test.beforeEach(async ({ page }) => openPage(page));

  test("touch opens focused search and selects a Campaign with its list filter", async ({ page }) => {
    const trigger = page.getByRole("button", { name: "打开搜索", exact: true });
    await expect(trigger).toBeVisible();
    const box = await trigger.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(40);
    expect(box?.height).toBeGreaterThanOrEqual(40);
    await trigger.tap();
    const dialog = page.getByRole("dialog", { name: "全局搜索" });
    const input = dialog.getByRole("combobox", { name: "全局搜索" });
    await expect(input).toBeFocused();
    await expect(page.getByRole("search")).toHaveCount(1);
    await input.fill("camp");
    const hit = dialog.getByTestId("search-object-campaigns").getByRole("option", { name: "Camp Mobile" });
    await expect(hit).toBeVisible();
    await hit.tap();
    await expect(page).toHaveURL(/\/campaigns\?q=Camp%20Mobile$/);
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("object-list-campaigns")).toBeVisible();
    await expect(page.getByRole("link", { name: "Camp Mobile", exact: true })).toBeVisible();
    await expect(page.getByTestId("campaigns-pagination").locator("p").first()).toHaveText("1 - 1 共 1");
    await page.goBack();
    await expect(page).toHaveURL(/\/offers$/);
    await expect(dialog).toHaveCount(0);
  });

  test("keyboard opens, traps focus, Escape closes and restores the trigger", async ({ page }) => {
    const trigger = page.getByRole("button", { name: "打开搜索", exact: true });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "全局搜索" });
    await expect(dialog.getByRole("combobox", { name: "全局搜索" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await trigger.click();
    await page.getByRole("button", { name: "关闭搜索", exact: true }).click();
    await expect(trigger).toBeFocused();
  });

  test("browser Back closes search before leaving the current page", async ({ page }) => {
    await page.getByRole("button", { name: "切换侧栏" }).click();
    await page.locator('aside a[href="/campaigns"]').click();
    await expect(page).toHaveURL(/\/campaigns$/);
    await page.locator('aside a[href="/offers"]').click();
    await expect(page).toHaveURL(/\/offers$/);
    const trigger = page.getByRole("button", { name: "打开搜索", exact: true });
    await trigger.tap();
    await expect(page.getByRole("dialog", { name: "全局搜索" })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/offers$/);
    await expect(page.getByRole("dialog", { name: "全局搜索" })).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await page.goBack();
    await expect(page).toHaveURL(/\/campaigns$/);
  });

  test("search closes the sidebar and navigation results work without object matches", async ({ page }) => {
    const sidebar = page.getByRole("button", { name: "切换侧栏" });
    await sidebar.click();
    await expect(sidebar).toHaveAttribute("aria-expanded", "true");
    await page.getByRole("button", { name: "打开搜索", exact: true }).click();
    await expect(sidebar).toHaveAttribute("aria-expanded", "false");
    const input = page.getByRole("combobox", { name: "全局搜索" });
    await input.fill("点击日志");
    await page.getByRole("option", { name: "点击日志", exact: true }).click();
    await expect(page).toHaveURL(/\/reports\/clicks(?:\?|$)/);
    await expect(page.getByRole("dialog", { name: "全局搜索" })).toHaveCount(0);
  });

  test("empty results, reopening and responsive resize leave one usable search", async ({ page }) => {
    const trigger = page.getByRole("button", { name: "打开搜索", exact: true });
    await trigger.click();
    await page.getByRole("combobox", { name: "全局搜索" }).fill("does-not-exist-548");
    await expect(page.getByText("无匹配项", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await trigger.click();
    await expect(page.getByRole("combobox", { name: "全局搜索" })).toHaveValue("");
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByRole("dialog", { name: "全局搜索" })).toHaveCount(0);
    await expect(page.getByRole("search")).toBeVisible();
    await expect(page.getByRole("search")).toHaveCount(1);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(trigger).toBeVisible();
    await trigger.click();
    await expect(page.getByRole("combobox", { name: "全局搜索" })).toBeFocused();
  });

  test("mobile search dialog adds no serious accessibility violations", async ({ page }) => {
    await page.getByRole("button", { name: "打开搜索", exact: true }).click();
    await page.getByRole("combobox", { name: "全局搜索" }).fill("camp");
    await expect(page.getByTestId("search-object-campaigns")).toBeVisible();
    const result = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
    expect(result.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
  });

  test("English labels and touch dismissal work on a narrow screen", async ({ page }) => {
    await page.getByTestId("language-switcher").click();
    const trigger = page.getByRole("button", { name: "Open search", exact: true });
    await trigger.tap();
    await expect(page.getByRole("dialog", { name: "Global search" })).toBeVisible();
    await page.getByRole("button", { name: "Close search", exact: true }).tap();
    await expect(trigger).toBeFocused();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});

test("desktop retains object search, Enter navigation and a single form", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openPage(page);
  await expect(page.getByRole("button", { name: "打开搜索", exact: true })).toBeHidden();
  await expect(page.getByRole("search")).toHaveCount(1);
  const input = page.getByRole("combobox", { name: "全局搜索" });
  await input.fill("camp");
  await expect(page.getByTestId("search-object-campaigns")).toBeVisible();
  await input.press("Enter");
  await expect(page).toHaveURL(/\/campaigns\?q=camp$/);
  await input.fill("Offers");
  await input.press("Enter");
  await expect(page).toHaveURL(/\/offers$/);
});
