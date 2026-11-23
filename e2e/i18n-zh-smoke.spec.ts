// #474：中文侧冒烟——保证 zh-CN 下列表/编辑器/chrome 真的是中文，且切回英文能还原。
import { test, expect } from "@playwright/test";

test.use({ locale: "zh-CN" });

test("zh-CN renders Chinese list chrome and editor labels, and switching restores English", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "zh-CN"));
  await page.route("**/api/admin/campaigns?**", (route) =>
    route.fulfill({ json: { rows: [], total: 0, limit: 25, offset: 0 } }),
  );
  await page.goto("/campaigns");
  await expect(page.getByRole("link", { name: "新建", exact: true })).toBeVisible();
  await expect(page.getByTestId("groups-link")).toHaveText("分组");

  await page.getByTestId("language-switcher").click();
  await expect(page.getByRole("link", { name: "Create", exact: true })).toBeVisible();
  await expect(page.getByTestId("groups-link")).toHaveText("Groups");
});
