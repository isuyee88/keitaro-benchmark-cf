import { expect, test } from "@playwright/test";
import { E2E_TOKEN, mockBrandingApi, mockEntityApi, seedLocale } from "./helpers";

test.beforeEach(async ({ page }) => {
  await seedLocale(page, "en-US");
  await page.addInitScript((token: string) => {
    localStorage.setItem("tc_token", token);
  }, E2E_TOKEN);
});

test.describe("Phase 2: Landing 4-Tab Workspace, Puck Offer Binding & Rules", () => {
  test("着陆页编辑器支持顶部可收缩基础设置、四 Tab 切换、Puck 画布与 R2 媒体库弹窗", async ({ page }) => {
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
    await expect(page.getByTestId("landing-top-settings-card")).toBeVisible();
    await expect(page.getByTestId("landing-workspace-tabs")).toBeVisible();
    await expect(page.getByTestId("modular-template-form")).toBeVisible();
    await expect(page.getByTestId("puck-editor-shell")).toBeVisible();

    await page.getByTestId("landing-meta-toggle-btn").click();
    await expect(page.getByTestId("landing-meta-toggle-btn")).toContainText("展开基础设置");
    await page.getByTestId("landing-meta-toggle-btn").click();

    await page.getByTestId("landing-tab-html").click();
    await expect(page.getByTestId("landing-html-mode-panel")).toBeVisible();
    await expect(page.getByTestId("modular-template-form")).toHaveCount(0);

    await page.getByTestId("landing-tab-template").click();
    await expect(page.getByTestId("landing-zip-mode-panel")).toBeVisible();
    await expect(page.getByTestId("landing-html-mode-panel")).toHaveCount(0);

    await page.getByTestId("landing-tab-rules").click();
    await expect(page.getByTestId("landing-rules-panel")).toBeVisible();

    await page.getByTestId("landing-tab-rich").click();
    await expect(page.getByTestId("puck-editor-shell")).toBeVisible();

    await page.getByTestId("modular-settings-drawer-btn").click();
    await expect(page.getByTestId("modular-settings-drawer")).toBeVisible();
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: /\+ r2 image/i }).click();
    await expect(page.getByTestId("r2-media-upload-btn")).toBeVisible();
  });
});
