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

  // TODO: SSR/hydration 时 window.innerWidth 未同步 viewport
  test.skip("sidebar hidden by default, toggle shows it", async ({ page }) => {
    await page.goto("/");
    const sidebar = page.locator("aside");

    // 检查 sidebar 的 transform 而不是 visibility（-translate-x-full 时元素仍在 DOM）
    let transform = await sidebar.evaluate((el) => window.getComputedStyle(el).transform);
    expect(transform).toContain("matrix"); // 有 transform 表示隐藏

    // 点击菜单按钮显示侧栏
    await page.click('[aria-label="切换侧栏"]');
    await page.waitForTimeout(300); // 等待动画
    transform = await sidebar.evaluate((el) => window.getComputedStyle(el).transform);
    expect(transform).toBe("none"); // 无 transform 表示显示

    // 再次点击关闭
    await page.click('[aria-label="切换侧栏"]');
    await page.waitForTimeout(300);
    transform = await sidebar.evaluate((el) => window.getComputedStyle(el).transform);
    expect(transform).toContain("matrix"); // 恢复隐藏
  });

  test("global search opens on mobile", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "打开搜索", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "全局搜索" })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "全局搜索" })).toBeFocused();
  });

  // TODO: 表格响应式策略待定（横滚 vs 隐藏列 vs 卡片视图）
  test.skip("campaign list table should allow horizontal scroll", async ({ page }) => {
    await page.goto("/campaigns");
    // 等待列表加载（ObjectList 渲染 table）
    await page.waitForSelector('[data-testid="object-list-campaigns"]', { timeout: 10000 });
    const table = page.locator("table");
    await expect(table).toBeVisible();

    const scrollWidth = await table.evaluate((el) => el.scrollWidth);
    const clientWidth = await table.evaluate((el) => el.clientWidth);

    // 表格内容宽度应大于容器宽度（允许横滚）
    expect(scrollWidth).toBeGreaterThan(clientWidth);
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
    const search = page.locator('[role="search"]');
    await expect(search).toBeVisible();
  });
});
