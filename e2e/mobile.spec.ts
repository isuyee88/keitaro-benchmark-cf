import { test, expect } from "@playwright/test";
import { mockEntityApi, mockDashboardApi, mockSettingsApi, mockBrandingApi } from "./helpers";

// mobile.spec.ts — 移动端响应式验证（iPhone SE 视口）
test.describe("Mobile viewport (375×667)", () => {
  test.use({ viewport: { width: 375, height: 667 } });

  test.beforeEach(async ({ page }) => {
    await mockDashboardApi(page);
    await mockSettingsApi(page);
    await mockBrandingApi(page);
    await mockEntityApi(page);
  });

  test("sidebar hidden by default, toggle shows it", async ({ page }) => {
    await page.goto("/");
    const sidebar = page.getByTestId("app-sidebar");
    const toggle = page.getByRole("button", { name: "切换侧栏", exact: true });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(sidebar).toHaveAttribute("inert", "");

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(sidebar).not.toHaveAttribute("inert", "");
    await expect(sidebar).toHaveClass(/translate-x-0/);

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(sidebar).toHaveAttribute("inert", "");
    await expect(sidebar).toHaveClass(/-translate-x-full/);
  });

  test("global search opens on mobile", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "打开搜索", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "全局搜索" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "全局搜索" })).toBeFocused();
  });

  test("campaign list renders on mobile without page overflow", async ({ page }) => {
    await page.goto("/campaigns");
    await expect(page.getByTestId("object-list-campaigns")).toBeVisible();
    const table = page.getByTestId("campaigns-table");
    await expect(table).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test("modal should be readable on mobile", async ({ page }) => {
    await page.goto("/settings/conversion-types");
    await page.waitForSelector('[data-testid="conversion-type-add"]', { timeout: 5000 });
    await page.click('[data-testid="conversion-type-add"]');

    // 弹窗应在视口内可见
    const modal = page.locator('[role="dialog"]');
    await expect(modal).toBeVisible();

    const box = await modal.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      // 弹窗宽度不应超过视口（375px）
      expect(box.width).toBeLessThanOrEqual(375);
    }
  });

  test("touch target size for primary buttons", async ({ page }) => {
    await page.goto("/");
    await page.click('[aria-label="切换侧栏"]');

    // 检查侧栏链接的触摸目标尺寸
    const firstLink = page.locator("aside a").first();
    const box = await firstLink.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      // 高度应 ≥40px（h-10 = 40px，接近 48px 推荐值）
      expect(box.height).toBeGreaterThanOrEqual(40);
    }
  });

  test("theme toggle button accessible on mobile", async ({ page }) => {
    await page.goto("/");
    const themeToggle = page.locator('[data-testid="theme-toggle"]');
    await expect(themeToggle).toBeVisible();

    const box = await themeToggle.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      // h-10 w-10 = 40×40px
      expect(box.width).toBeGreaterThanOrEqual(40);
      expect(box.height).toBeGreaterThanOrEqual(40);
    }
  });
});

test.describe("Tablet viewport (768×1024)", () => {
  test.use({ viewport: { width: 768, height: 1024 } });

  test.beforeEach(async ({ page }) => {
    await mockDashboardApi(page);
    await mockSettingsApi(page);
    await mockBrandingApi(page);
    await mockEntityApi(page);
  });

  test("sidebar visible by default on tablet", async ({ page }) => {
    await page.goto("/");
    const sidebar = page.locator("aside");
    // md: 断点（768px）侧栏默认显示
    await expect(sidebar).toBeVisible();
  });

  test("search visible on tablet", async ({ page }) => {
    await page.goto("/");
    const trigger = page.getByRole("button", { name: "打开搜索", exact: true });
    await expect(trigger).toBeVisible();
    await trigger.click();
    await expect(page.getByRole("dialog", { name: "全局搜索" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "全局搜索" })).toBeFocused();
  });
});
