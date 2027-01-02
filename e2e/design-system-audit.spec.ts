// #881 Phase 4 & #1956 PR-4：gstack-design-review & impeccable-critique 自动化回归门禁。
// 覆盖 320/375/390/640/1280 视口的零横向溢出、流式标题等比缩放与 TcDataTable 统一页面。
import { expect, test } from "@playwright/test";
import { mockBrandingApi, mockDashboardApi, mockEntityApi, mockSettingsApi } from "./helpers";

const ROUTES = [
  { path: "/", title: "Dashboard" },
  { path: "/campaigns", title: "Campaigns" },
  { path: "/offers", title: "Offers" },
  { path: "/users", title: "Users" },
  { path: "/reports/clicks", title: "Clicks log" },
  { path: "/trends", title: "Trends" },
];

// #1541：补 320 CSS px 重排与 200% 缩放等效视口（1280×800 物理 → 640×400 CSS）。
for (const vp of [
  { name: "mobile-320", width: 320, height: 720 },
  { name: "mobile-375", width: 375, height: 812 },
  { name: "mobile", width: 390, height: 844 },
  { name: "zoom-200", width: 640, height: 400 },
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
    await page.route("**/api/admin/auth/me**", (r) =>
      r.fulfill({ json: { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 } }),
    );
    await page.route("**/api/admin/clicks**", (r) =>
      r.fulfill({ json: { ok: true, rows: [], has_more: false, next_before: null } }),
    );
    await page.route("**/api/admin/users**", (r) =>
      r.fulfill({ json: { ok: true, users: [], environmentAdmin: null } }),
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
        if (vp.name !== "desktop") {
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
