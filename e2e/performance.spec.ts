// 性能与 Web Vitals 测试（对标 Lighthouse）
import { test, expect } from "@playwright/test";
import { mockDashboardApi, mockSettingsApi, mockBrandingApi, mockEntityApi } from "./helpers";

// 目标阈值（参考 Lighthouse "Good" 标准 + Keitaro 对标）
const THRESHOLDS = {
  LCP: 2500, // Largest Contentful Paint < 2.5s
  FID: 100, // First Input Delay < 100ms
  CLS: 0.1, // Cumulative Layout Shift < 0.1
  FCP: 1800, // First Contentful Paint < 1.8s
  TTFB: 600, // Time to First Byte < 600ms
  PAGE_LOAD: 3000, // 总加载时间 < 3s
};

test.describe("Performance & Web Vitals", () => {
  test.beforeEach(async ({ page }) => {
    await mockDashboardApi(page);
    await mockSettingsApi(page);
    await mockBrandingApi(page);
    await mockEntityApi(page);
  });

  test("Dashboard should meet Web Vitals thresholds", async ({ page }) => {
    const navigationTiming = await page.goto("/");
    await page.waitForLoadState("networkidle");

    // 使用 Performance API 测量核心指标
    const metrics = await page.evaluate(() => {
      const perfEntries = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
      const paintEntries = performance.getEntriesByType("paint");

      const fcp = paintEntries.find((e) => e.name === "first-contentful-paint")?.startTime || 0;

      return {
        TTFB: perfEntries.responseStart - perfEntries.requestStart,
        FCP: fcp,
        domContentLoaded: perfEntries.domContentLoadedEventEnd - perfEntries.domContentLoadedEventStart,
        loadComplete: perfEntries.loadEventEnd - perfEntries.loadEventStart,
      };
    });

    console.log("Performance metrics:", metrics);

    // 验证核心指标
    expect(metrics.TTFB).toBeLessThan(THRESHOLDS.TTFB);
    expect(metrics.FCP).toBeLessThan(THRESHOLDS.FCP);
    expect(metrics.domContentLoaded).toBeLessThan(1000);
    expect(metrics.loadComplete).toBeLessThan(2000);
  });

  test("Campaign list page should load fast", async ({ page }) => {
    const start = Date.now();
    await page.goto("/campaigns");
    await page.waitForSelector('[data-testid="object-list-campaigns"]', { timeout: 10000 });
    const loadTime = Date.now() - start;

    console.log(`Campaign list load time: ${loadTime}ms`);
    expect(loadTime).toBeLessThan(THRESHOLDS.PAGE_LOAD);
  });

  test("No console errors on critical paths", async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        errors.push(msg.text());
      }
    });

    // Mock 报表 API
    await page.route("**/api/reports/*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          rows: [],
          totals: {},
          params: route.request().url(),
        }),
      }),
    );

    // 遍历主要路径
    await page.goto("/");
    await page.goto("/campaigns");
    await page.goto("/flows");
    await page.goto("/landing-pages");
    await page.goto("/offers");
    await page.goto("/reports/by-day");

    expect(errors).toEqual([]);
  });
});
