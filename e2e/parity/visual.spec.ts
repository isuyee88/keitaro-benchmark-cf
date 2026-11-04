import { test, expect } from "@playwright/test";

import { PARITY_PAGES, hideMotion, mockParityApi, stabilize } from "./fixtures";

// M6.5 PA-3：像素基线。固定 fixture + 固定视口 + 关动画，diff 阈值 ≤1.5%。
// 1280×720 覆盖全部 P0 路由；核心 5 页额外跑 1440×900。
// 基线随仓库入库；更新基线必须显式 `--update-snapshots` 并在评审记录中说明原因。
test.describe("M6.5 PA-3 视觉基线", () => {
  for (const item of PARITY_PAGES) {
    for (const width of item.widths ?? [1280]) {
      const height = width === 1440 ? 900 : 720;
      test(`${item.path} @${width}×${height} 与基线一致（≤1.5%）`, async ({ page }) => {
        const mock = await mockParityApi(page);
        await stabilize(page, width, height);
        await page.goto(item.path);
        await page.waitForLoadState("networkidle");
        // networkidle 只保证请求结束；React Query 提交与首帧绘制还要几十毫秒，
        // 立即截图会拍到来不及渲染数据的表格（实测 dashboard 面板 ~50ms）。
        await page.waitForTimeout(200);
        await hideMotion(page);

        // 先证明在目标页（不是被 401 踢回登录页），且没有落进错误态。
        if (item.testId) {
          await expect(page.getByTestId(item.testId)).toBeVisible();
        } else {
          await expect(page.getByRole("heading", { name: item.heading, exact: true })).toBeVisible();
        }
        // 结构性断言：数据必须按该页语义渲染（维表值域 = 实体 id），
        // 否则同一份 campaign 桩会把 Offer/Landing/Source 面板也“凑满”，基线变成假阳性。
        for (const [testId, text] of item.checks ?? []) {
          await expect(page.getByTestId(testId)).toContainText(text);
        }
        await expect(page.locator('[role="alert"]')).toHaveCount(0);
        // 漏桩会让兜底 500 出现在页面上；必须显式失败，避免把错误态存成基线。
        expect(mock.unmocked, `unmocked admin APIs: ${mock.unmocked.join(", ")}`).toEqual([]);

        await expect(page).toHaveScreenshot(`${item.slug}-${width}.png`, {
          maxDiffPixelRatio: 0.015,
          animations: "disabled",
          caret: "hide",
          fullPage: true,
        });
      });
    }
  }
});
