import { expect, test } from "@playwright/test";

const scenarios = [
  { locale: "en-GB", viewport: { width: 1440, height: 900 }, initial: "en-US", next: "zh-CN" },
  { locale: "zh-Hans", viewport: { width: 375, height: 667 }, initial: "zh-CN", next: "en-US" },
] as const;
const headings = { "en-US": "Admin Login", "zh-CN": "管理员登录" };
const nextLabels = { "en-US": "切换到中文", "zh-CN": "Switch to English" };

for (const { locale, viewport, initial, next } of scenarios) {
  test.describe(`${locale} / ${viewport.width}px`, () => {
    test.use({ locale, viewport, storageState: { cookies: [], origins: [] } });

    test("detects region variants and switches the visible and document language with one click", async ({ page }) => {
      await page.goto("/login");
      const html = page.locator("html");
      await expect(page.getByRole("heading", { name: headings[initial] })).toBeVisible();
      await expect(html).toHaveAttribute("lang", initial);
      await page.getByRole("button", { name: nextLabels[initial], exact: true }).click();
      await expect(page.getByRole("heading", { name: headings[next] })).toBeVisible();
      await expect(html).toHaveAttribute("lang", next);
      await page.reload();
      await expect(page.getByRole("heading", { name: headings[next] })).toBeVisible();
      await expect(html).toHaveAttribute("lang", next);
    });
  });
}
