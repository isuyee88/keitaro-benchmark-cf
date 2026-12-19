// maintenance-simulate.spec.ts —— #530 模拟器 4 输入 + dry-run 载荷；删除类请求全程 0。
// 只走本地桩：/api/admin/simulate 捕获载荷并回 fake 决策；deprecated /api/admin/maintenance/simulate
// 与 /api/admin/maintenance/delete-stats 仅计数并拦截（远端/删除请求 0）。
import { expect, test, type Page } from "@playwright/test";

import { mockSettingsApi } from "./helpers";

const DECISION = {
  ok: true,
  result: {
    httpStatus: 302,
    destination: "https://matched.example/?c=k",
    flowId: "1",
    offerId: "1",
    landingId: null,
    clickId: "c-sim-1",
    type: "redirect",
    isBot: false,
    unique: true,
    streamUnique: true,
    globalUnique: true,
    reputation: null,
    asnEvaluated: false,
  },
};

async function openShell(
  page: Page,
  simulateFailure?: { status: number; error: string },
): Promise<{ bodies: unknown[]; forbidden: () => number }> {
  let forbidden = 0;
  const bodies: unknown[] = [];
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  // 删除类/旧模拟端点：任何出现都计数并本地拒绝（不触远端）。
  await page.route("**/api/admin/maintenance/simulate**", (route) => {
    forbidden += 1;
    return route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ ok: false }) });
  });
  await page.route("**/api/admin/maintenance/delete-stats**", (route) => {
    forbidden += 1;
    return route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ ok: false }) });
  });
  await page.route("**/api/admin/simulate**", async (route) => {
    bodies.push(route.request().postDataJSON());
    if (simulateFailure) {
      await route.fulfill({
        status: simulateFailure.status,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, error: simulateFailure.error }),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(DECISION) });
  });
  await mockSettingsApi(page);
  await page.goto("/settings/main");
  await expect(page.getByTestId("settings-save")).toBeDisabled();
  return { bodies, forbidden: () => forbidden };
}

async function openSimulateModal(page: Page) {
  await page.getByTestId("app-nav-maintenance").click();
  await page.getByTestId("app-nav-action-simulate").click();
  await expect(page.getByRole("dialog", { name: "Simulate traffic" })).toBeVisible();
}

test("#530：模拟器 4 输入（Source/Keyword/Sub ID 1/Parameters）随 dry-run 载荷提交且无删除类请求", async ({ page }) => {
  const { bodies, forbidden } = await openShell(page);
  await openSimulateModal(page);

  await page.getByLabel("Simulate source").fill("cnn.com");
  await page.getByLabel("Simulate keyword").fill("shoes");
  await page.getByLabel("Simulate sub ID 1").fill("s123");
  await page.getByLabel("Simulate parameters").fill("utm_campaign=x\ncost=1.5");
  await page.getByRole("button", { name: "Simulate", exact: true }).click();

  await expect(page.getByTestId("simulate-result")).toBeVisible();
  await expect(page.getByTestId("simulate-result")).toContainText("302");
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({
    campaignId: "1",
    ip: "203.0.113.10",
    source: "cnn.com",
    keyword: "shoes",
    subId1: "s123",
    parameters: { utm_campaign: "x", cost: "1.5" },
  });
  expect(forbidden()).toBe(0);
});

test("#530：非法参数行本地拒绝，不发请求", async ({ page }) => {
  const { bodies, forbidden } = await openShell(page);
  await openSimulateModal(page);

  await page.getByLabel("Simulate parameters").fill("a b=v");
  await page.getByRole("button", { name: "Simulate", exact: true }).click();

  await expect(page.getByRole("alert")).toContainText("Invalid parameter name: a b");
  expect(bodies).toHaveLength(0);
  expect(forbidden()).toBe(0);
});

test("#530：上游失败显示安全文案，不回显上游错误原文", async ({ page }) => {
  const { bodies } = await openShell(page, { status: 503, error: "click shard upstream exploded" });
  await openSimulateModal(page);
  await page.getByRole("button", { name: "Simulate", exact: true }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toBeVisible();
  // #1185：上游错误只展示安全可操作文案，不回显服务端 error 字段。
  await expect(alert).toContainText(/模拟运行失败|Could not run the simulation/);
  await expect(alert).not.toContainText("click shard upstream exploded");
  await expect(page.getByTestId("simulate-result")).toHaveCount(0);
  expect(bodies).toHaveLength(1);
});

test("#530：Delete statistics 为禁用入口（保留说明，无 delete-stats 请求）", async ({ page }) => {
  const { forbidden } = await openShell(page);
  await page.getByTestId("app-nav-maintenance").click();
  const item = page.getByTestId("app-nav-item-delete-statistics");
  await expect(item).toHaveAttribute("aria-disabled", "true");
  await expect(item).toHaveAttribute("aria-describedby", "app-nav-disabled-delete-statistics");
  await expect(page.locator("#app-nav-disabled-delete-statistics")).toHaveText(/已有意禁用/);
  await item.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(forbidden()).toBe(0);
});
