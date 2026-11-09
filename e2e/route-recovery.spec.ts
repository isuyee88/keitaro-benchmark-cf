import { expect, test } from "@playwright/test";

for (const target of [
  { path: "/users", chunk: "Users" },
  { path: "/trends", chunk: "Trends" },
  { path: "/campaigns", chunk: "EntityList" },
]) {
  test(`failed ${target.chunk} chunk offers explicit reload recovery`, async ({ page }) => {
    // Route recovery uses the synthetic E2E session, so authenticated report reads need fixtures.
    await page.route("**/api/report/**", (route) => route.fulfill({ json: { ok: true, rows: [] } }));
    let failed = false;
    await page.route(new RegExp(`/assets/${target.chunk}-.*\\.js`), async (route) => {
      if (!failed) {
        failed = true;
        await route.abort("failed");
        return;
      }
      await route.continue();
    });

    await page.goto(target.path);
    await expect(page.getByRole("alert")).toContainText(/could not be loaded/i);
    await Promise.all([page.waitForEvent("load"), page.getByRole("button", { name: /reload/i }).click()]);
    if (target.chunk === "Users") {
      await expect(page.getByTestId("users-page")).toBeVisible();
    } else if (target.chunk === "Trends") {
      await expect(page.getByRole("heading", { name: "Trends", exact: true })).toBeVisible();
    } else {
      await expect(page.getByRole("link", { name: "Create", exact: true })).toBeVisible();
    }
    await expect(page.getByRole("heading", { name: "This page could not be loaded", exact: true })).toHaveCount(0);
  });
}
