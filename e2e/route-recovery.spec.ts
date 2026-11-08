import { expect, test } from "@playwright/test";

test("failed Users and report chunks offer explicit reload recovery", async ({ page }) => {
  const failedChunks = new Set<string>();
  await page.route(/\/assets\/(Users|Trends)-.*\.js/, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (!failedChunks.has(path)) {
      failedChunks.add(path);
      await route.abort("failed");
      return;
    }
    await route.continue();
  });

  await page.goto("/users");
  await expect(page.getByRole("alert")).toContainText(/could not be loaded/i);
  await expect(page.getByRole("button", { name: /reload/i })).toBeVisible();
  await page.getByRole("button", { name: /reload/i }).click();
  await expect(page.getByTestId("users-page")).toBeVisible();

  await page.goto("/reports/trends");
  await expect(page.getByRole("alert")).toContainText(/could not be loaded/i);
  await page.getByRole("button", { name: /reload/i }).click();
  await expect(page.getByRole("heading", { name: "Trends", exact: true })).toBeVisible();
});
