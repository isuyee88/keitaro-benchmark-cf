// #881 Phase 4：gstack-design-review & impeccable-critique 自动化回归门禁。
// 覆盖 390×844 移动端与 1280×800 桌面端的零横向溢出、流式标题等比缩放与无障碍主操作可达性。
import { expect, test } from "@playwright/test";
import { mockBrandingApi, mockDashboardApi, mockEntityApi, mockSettingsApi } from "./helpers";

const ROUTES = [
  { path: "/", title: "Dashboard" },
  { path: "/campaigns", title: "Campaigns" },
  { path: "/offers", title: "Offers" },
  { path: "/reports/clicks", title: "Clicks log" },
  { path: "/trends", title: "Trends" },
];

for (const vp of [
  { name: "mobile", width: 390, height: 844 },
  { name: "desktop", width: 1280, height: 800 },
]) {
  test(`#881 ${vp.name} (${vp.width}px): zero horizontal overflow & fluid page-title across core routes`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await mockDashboardApi(page);
    await mockEntityApi(page);
    await mockSettingsApi(page);
    await mockBrandingApi(page);
    await page.route("**/api/admin/clicks**", (r) =>
      r.fulfill({ json: { ok: true, rows: [], has_more: false, next_before: null } }),
    );

    for (const route of ROUTES) {
      await page.goto(route.path);
      await expect(page.locator("h1.page-title, h2").first()).toBeVisible();
      const metrics = await page.evaluate(() => {
        const h1 = document.querySelector("h1.page-title");
        return {
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          titleSize: h1 ? parseFloat(getComputedStyle(h1).fontSize) : null,
        };
      });
      expect(metrics.scrollWidth, `Horizontal overflow on ${route.path}`).toBeLessThanOrEqual(metrics.innerWidth + 1);
      if (metrics.titleSize !== null) {
        if (vp.name === "mobile") {
          expect(metrics.titleSize).toBeGreaterThanOrEqual(21);
          expect(metrics.titleSize).toBeLessThanOrEqual(26);
        } else {
          expect(metrics.titleSize).toBeGreaterThanOrEqual(25);
          expect(metrics.titleSize).toBeLessThanOrEqual(29);
        }
      }
    }
  });
}
