import { expect, test } from "@playwright/test";
import { E2E_TOKEN, mockBrandingApi, mockEntityApi, seedLocale } from "./helpers";

test.beforeEach(async ({ page }) => {
  await seedLocale(page, "en-US");
  await page.addInitScript((token: string) => {
    localStorage.setItem("tc_token", token);
  }, E2E_TOKEN);
});

test.describe("PR-4: Landing Puck Modular Editor & Collapsible Drawers", () => {
  test("着陆页编辑器支持互斥三模式切换、可收缩规则与模板抽屉、Puck 画布与 R2 媒体库弹窗", async ({ page }) => {
    await mockBrandingApi(page);
    await mockEntityApi(page);

    await page.route("**/api/admin/landings/media*", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            configured: true,
            items: [
              {
                key: "landings/sample.png",
                url: "/lp/media/landings/sample.png",
                size: 1024,
                uploadedAt: "2026-12-15T00:00:00Z",
                contentType: "image/png",
              },
            ],
          }),
        });
        return;
      }
      await route.continue();
    });

    await page.goto("/landings/new");
    await expect(page.getByTestId("landing-page-editor")).toBeVisible();
    await expect(page.getByTestId("landing-content-mode")).toBeVisible();
    await expect(page.getByTestId("modular-template-form")).toBeVisible();
    await expect(page.getByTestId("puck-editor-shell")).toBeVisible();

    await page.getByText("HTML 源码").click();
    await expect(page.getByTestId("landing-html-mode-panel")).toBeVisible();
    await expect(page.getByTestId("modular-template-form")).toHaveCount(0);

    await page.getByText("压缩包上传").click();
    await expect(page.getByTestId("landing-zip-mode-panel")).toBeVisible();
    await expect(page.getByTestId("landing-html-mode-panel")).toHaveCount(0);

    await page.getByText("富媒体积木 (Puck)").click();
    await expect(page.getByTestId("puck-editor-shell")).toBeVisible();

    await page.getByTestId("landing-rules-drawer-btn").click();
    await expect(page.getByTestId("landing-rules-drawer")).toBeVisible();
    await page.keyboard.press("Escape");

    await page.getByTestId("modular-settings-drawer-btn").click();
    await expect(page.getByTestId("modular-settings-drawer")).toBeVisible();
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: /\+ r2 image/i }).click();
    await expect(page.getByTestId("r2-media-upload-btn")).toBeVisible();
  });
});
