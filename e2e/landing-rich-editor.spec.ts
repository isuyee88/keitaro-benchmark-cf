import { expect, test } from "@playwright/test";
import { E2E_TOKEN, mockBrandingApi, mockEntityApi, seedLocale } from "./helpers";

test.beforeEach(async ({ page }) => {
  await seedLocale(page, "en-US");
  await page.addInitScript((token: string) => {
    localStorage.setItem("tc_token", token);
  }, E2E_TOKEN);
});

test.describe("PR-4: Landing Modular Template & Lazy Rich Media Editor", () => {
  test("着陆页编辑器按需加载模块化模板表单与富媒体编辑器，并支持 R2 媒体库弹窗", async ({ page }) => {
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
    await expect(page.getByTestId("modular-template-form")).toBeVisible();
    await expect(page.getByTestId("rich-media-editor")).toBeVisible();

    await page.getByRole("button", { name: /\+ r2 image/i }).click();
    await expect(page.getByTestId("r2-media-upload-btn")).toBeVisible();
  });
});
