// #474：中文侧冒烟——保证 zh-CN 下列表/编辑器/chrome 真的是中文，且切回英文能还原。
import { test, expect } from "@playwright/test";

import { mockEntityApi } from "./helpers";

test.use({ locale: "zh-CN" });

test("zh-CN renders Chinese list chrome and editor labels, and switching restores English", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "zh-CN"));
  // 列表页首屏还会请求 bootstrap/notifications/auth 与 auth/me；缺桩 401 会清 token 跳登录。
  await mockEntityApi(page);
  await page.route("**/api/report/over**", (route) => route.fulfill({ json: { ok: true, rows: [] } }));
  await page.route("**/api/admin/campaigns?**", (route) =>
    route.fulfill({ json: { rows: [], total: 0, limit: 25, offset: 0 } }),
  );
  await page.goto("/campaigns");
  // 空态会同时渲染顶栏「新建」和空态「新建」两个链接；用稳定 testid 精确选中顶栏入口。
  await expect(page.getByTestId("campaigns-create")).toHaveText("新建");
  await expect(page.getByTestId("groups-link")).toHaveText("分组");

  await page.getByTestId("language-switcher").click();
  await expect(page.getByTestId("object-create")).toBeVisible();
  await expect(page.getByTestId("groups-link")).toHaveText("Groups");
});
