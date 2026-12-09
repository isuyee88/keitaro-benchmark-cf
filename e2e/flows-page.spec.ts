// flow-open-once.spec.ts —— B2b：Flows 一级页与「归属来自关联」的最小可见性。
// 只验证页面机制（导航入口、列表渲染、共享 Flow 归属计数），业务链路由 flow-attach/flow-detach 覆盖。
import { expect, test, type Page } from "@playwright/test";

const FLOWS = [
  { id: "10", campaign_id: "1", campaign_ids: ["1", "2"], name: "Shared Flow", offer_id: null, is_default: 0 },
  { id: "11", campaign_id: "1", campaign_ids: ["1"], name: "Owned Flow", offer_id: null, is_default: 1 },
  { id: "12", campaign_id: null, campaign_ids: [], name: "Unattached Flow", offer_id: null, is_default: 0 },
];

async function mockFlows(page: Page) {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
  await page.route("**/api/**", (route) =>
    route.fulfill({ json: { ok: true, rows: [], total: 0, settings: {}, assets: { logo: null, favicon: null } } }),
  );
  await page.route("**/api/health", (route) =>
    route.fulfill({ json: { ok: true, status: "ok", environment: "test", db: "ok", version: "test" } }),
  );
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({ json: { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 } }),
  );
  await page.route("**/api/admin/flows?**", (route) => {
    const url = new URL(route.request().url());
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? 250);
    return route.fulfill({
      json: { ok: true, total: FLOWS.length, rows: FLOWS.slice(offset, offset + limit) },
    });
  });
}

test("sidebar exposes a first-class Flows entry that opens the global list", async ({ page }) => {
  await mockFlows(page);
  await page.goto("/campaigns");
  // 先等 Campaigns 惰性 chunk 渲染完成再点击：否则 React Router 会在该 chunk 解析完成时
  // 用 replaceState 覆盖正在进行的导航（真实用户不会在空白页上点击）。
  await expect(page.getByTestId("object-list-campaigns")).toBeVisible();
  const nav = page.getByTestId("app-sidebar").getByRole("link", { name: "Flows", exact: true });
  await expect(nav).toHaveAttribute("href", "/flows");
  await nav.click();
  await expect(page).toHaveURL(/\/flows$/);
  await expect(page.getByTestId("object-list-flows")).toBeVisible();
  await expect(page.getByText("Shared Flow", { exact: true })).toBeVisible();
  await expect(page.getByText("Unattached Flow", { exact: true })).toBeVisible();
});

test("Flows list reports the association count, not the mirror Campaign", async ({ page }) => {
  await mockFlows(page);
  await page.goto("/flows");
  const table = page.getByTestId("object-list-flows");
  // 共享 Flow 的镜像列只命名 Campaign 1，但关联覆盖 1 与 2。
  await expect(table.getByRole("row", { name: /Shared Flow/ })).toContainText("2");
  await expect(table.getByRole("row", { name: /Owned Flow/ })).toContainText("1");
});

test("creating a Flow is reachable without choosing a Campaign first", async ({ page }) => {
  await mockFlows(page);
  await page.goto("/flows");
  await page.getByTestId("object-create").click();
  await expect(page.getByTestId("fullpage-entity-editor")).toBeVisible();
  // Campaign 字段仍然可选（历史归属），但不是必填——保存不被它阻断。
  await expect(page.getByRole("dialog")).toBeVisible();
});
