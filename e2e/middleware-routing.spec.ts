import { expect, test } from "@playwright/test";
import { E2E_TOKEN, mockBrandingApi, mockSettingsApi, seedLocale } from "./helpers";

test.beforeEach(async ({ page }) => {
  await seedLocale(page, "en-US");
  await page.addInitScript((token: string) => {
    localStorage.setItem("tc_token", token);
  }, E2E_TOKEN);
});

test.describe("PR-4: Middleware Conditional A/B Routing UI & Persistence", () => {
  test("管理员可在 Settings → Main 配置中间件条件分流与 A/B 变体并保存", async ({ page }) => {
    await mockBrandingApi(page);
    const state = await mockSettingsApi(page);

    await page.goto("/settings/main");
    const addRuleBtn = page.getByTestId("middleware-routing-add-rule");
    await expect(addRuleBtn).toBeVisible();
    await addRuleBtn.click();

    await expect(page.getByTestId("middleware-rule-0")).toBeVisible();

    await page.getByRole("button", { name: /^save$/i }).click();
    await expect
      .poll(() =>
        Array.isArray(
          (state.saves.at(-1)?.value as { middlewareRoutingRules?: unknown[] } | undefined)?.middlewareRoutingRules,
        ),
      )
      .toBe(true);
  });
});
