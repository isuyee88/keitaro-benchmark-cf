// D1：Campaign 右栏的 Edit 在 Campaign 页内打开共享 Flow 编辑器（?flow=<id>），
// 保存后保留编辑器，返回时回到当前 Campaign；跨 Campaign 编辑前确认影响面。
import { test, expect, type Page } from "@playwright/test";
import { mockCampaignClickApiMetadata, mockSettingsApi } from "./helpers";

type Row = Record<string, unknown>;

async function campaignFlowApi(page: Page, options: { campaignIds?: string[]; omitMembership?: boolean } = {}) {
  const writes: Row[] = [];
  const flow: Row = {
    id: "10",
    name: "Alpha Shared",
    campaign_id: "1",
    campaign_ids: options.campaignIds ?? ["1"],
    campaign_count: options.omitMembership ? undefined : (options.campaignIds ?? ["1"]).length,
    offer_id: null,
    landing_id: null,
    direct_url: "https://target.example/",
    is_default: 0,
    weight: 100,
    position: 0,
    state: "active",
    collect_clicks: 1,
    monitoring: 0,
    landing_offer_mode: "paired",
    schema_revision: "schema-1",
    runtime_revision: "runtime-1",
    schema_rows: [],
    landing_pool: [],
    offer_pool: [],
    filters: "",
    notes: "",
  };

  await mockSettingsApi(page);
  await mockCampaignClickApiMetadata(page);
  await page.route("**/api/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/admin/notifications")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
      });
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (url.pathname.includes("settings") || url.pathname.includes("branding") || url.pathname.includes("archive"))
      return route.fallback();
    if (url.pathname === "/api/admin/auth/me")
      return json({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 });
    if (url.pathname.includes("monitoring-tasks")) return json({ ok: true, tasks: [] });
    if (url.pathname === "/api/report/group") return json({ ok: true, dims: ["flowId"], rows: [], has_more: false });
    if (url.pathname === "/api/admin/tracking-links")
      return json({ ok: true, url: "", token: null, campaignId: "1", offerId: "", issuedAt: "" });
    // #1540/F-MODAL-02：MAB 预览接口（空池即可验证 Esc 归属）。
    if (url.pathname === "/api/admin/campaigns/1/mab-weights")
      return json({ ok: true, flows: 0, offers: 0, byFlow: [] });
    if (url.pathname === "/api/admin/campaigns/1") return json({ ok: true, row: { id: "1", name: "Campaign One" } });
    if (url.pathname === "/api/admin/flows/10") {
      if (method === "PUT") {
        const body = request.postDataJSON() as Row;
        writes.push(body);
        Object.assign(flow, body);
      }
      return json({ ok: true, row: flow });
    }
    if (url.pathname === "/api/admin/flows") {
      // Campaign 右栏读的是本 Campaign 的关联集合。
      const scoped = url.searchParams.get("campaign_id") === "1";
      const rows = scoped ? [flow] : [flow];
      return json({ ok: true, limit: 250, offset: 0, total: rows.length, rows });
    }
    return json({ ok: true, rows: [], total: 0, limit: 100, offset: 0, settings: {}, logo: null, favicon: null });
  });
  return { writes };
}

function flowEditor(page: Page) {
  return page
    .getByTestId("fullpage-entity-editor")
    .filter({ has: page.getByRole("heading", { name: "Flow #10", exact: true }) });
}

function impactConfirmation(page: Page) {
  return page
    .getByRole("dialog")
    .filter({ has: page.getByRole("heading", { name: "Update shared Flow", exact: true }) });
}

test("D1 Edit opens the Flow editor in place and closing returns to the Campaign", async ({ page }) => {
  await campaignFlowApi(page);
  await page.goto("/campaigns/1");
  await expect(page.getByTestId("campaign-flows").getByRole("row", { name: /Alpha Shared/ })).toBeVisible();

  await page.getByTestId("campaign-flow-edit-10").click();
  // 覆盖层是 Campaign 路由上的 ?flow=，不是跳转到 /flows/:id。
  await expect(page).toHaveURL(/\/campaigns\/1\?flow=10$/);
  const editor = flowEditor(page);
  await expect(editor).toBeVisible();

  // 关闭后回到 Campaign 本身（查询参数被丢掉）。
  await editor.getByRole("button", { name: "← Back", exact: true }).click();
  await expect(page).toHaveURL(/\/campaigns\/1$/);
  await expect(page.getByTestId("campaign-editor")).toBeVisible();
});

test("D1 saving a Flow shared by several Campaigns confirms the impact first", async ({ page }) => {
  const { writes } = await campaignFlowApi(page, { campaignIds: ["1", "2", "3"] });
  await page.goto("/campaigns/1?flow=10");
  const editor = flowEditor(page);
  await expect(editor).toBeVisible();

  await editor.getByRole("button", { name: "Save", exact: true }).click();

  const confirmation = impactConfirmation(page);
  await expect(confirmation).toContainText("used by 3 Campaigns");
  await expect(confirmation).toContainText("apply to all of them");
  expect(writes).toHaveLength(0);
  await confirmation.getByRole("button", { name: "Save", exact: true }).click();
  // 确认后才真正写入，并落到同一个共享对象（PUT /flows/10）。
  await expect(page.getByText("Flow saved", { exact: true })).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).not.toHaveProperty("campaign_id");
  await expect(page).toHaveURL(/\/campaigns\/1\?flow=10$/);
  await editor.getByRole("button", { name: "← Back", exact: true }).click();
  await expect(page).toHaveURL(/\/campaigns\/1$/);
});

test("D1 saving with unavailable membership requires confirmation and can be cancelled", async ({ page }) => {
  const { writes } = await campaignFlowApi(page, { omitMembership: true });
  await page.goto("/campaigns/1?flow=10");
  const editor = flowEditor(page);
  const confirmation = impactConfirmation(page);
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(confirmation).toContainText("Could not verify how many Campaigns use this Flow");
  expect(writes).toHaveLength(0);
  await confirmation.getByTestId("confirm-cancel").click();
  await expect(confirmation).toBeHidden();
  await expect(editor).toBeVisible();
  expect(writes).toHaveLength(0);

  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(confirmation).toContainText("Changes apply to all linked Campaigns");
  await confirmation.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Flow saved", { exact: true })).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).not.toHaveProperty("campaign_id");
});

test("F-MODAL-02 MAB 弹窗：Esc 只关闭弹窗不离开 Campaign；脏表单再按 Esc 才触发离开确认", async ({ page }) => {
  await campaignFlowApi(page);
  await page.goto("/campaigns/1");
  await expect(page.getByTestId("campaign-editor")).toBeVisible();
  const leaveConfirm = page.getByRole("dialog", { name: "未保存的更改", exact: true });
  const mab = page.getByRole("dialog", { name: /MAB 智能调权/ });

  // 干净 Campaign：打开 MAB → Esc 只关弹窗，URL 不变、无离开确认。
  await page.getByTestId("campaign-mab-open").click();
  await expect(mab).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(mab).toBeHidden();
  await expect(page).toHaveURL(/\/campaigns\/1$/);
  await expect(leaveConfirm).toHaveCount(0);

  // 脏 Campaign：打开 MAB → Esc 仍只关弹窗（不得连带触发离开确认/离开）；再按 Esc 才走离开确认。
  await page.getByLabel("Campaign name").fill("Campaign Dirty");
  await page.getByTestId("campaign-mab-open").click();
  await expect(mab).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(mab).toBeHidden();
  await expect(page).toHaveURL(/\/campaigns\/1$/);
  await expect(leaveConfirm).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(leaveConfirm).toBeVisible();
  await leaveConfirm.getByTestId("confirm-cancel").click();
  await expect(leaveConfirm).toBeHidden();
  await expect(page).toHaveURL(/\/campaigns\/1$/);
});

// #1545 残余：MAB 弹窗操作区移入 Modal footer；预览失败可见并给出 Retry。
test("MAB 弹窗：footer 常驻操作区；预览失败可重试", async ({ page }) => {
  await campaignFlowApi(page);
  let fail = true;
  await page.route("**/api/admin/campaigns/1/mab-weights", (route) =>
    fail
      ? route.fulfill({ status: 503, json: { ok: false, error: "mab weights temporarily unavailable" } })
      : route.fulfill({ json: { ok: true, flows: 0, offers: 0, byFlow: [] } }),
  );
  await page.goto("/campaigns/1");
  await expect(page.getByTestId("campaign-editor")).toBeVisible();
  await page.getByTestId("campaign-mab-open").click();
  const mab = page.getByRole("dialog", { name: /MAB 智能调权/ });
  await expect(mab).toBeVisible();
  const footer = mab.getByTestId("modal-footer");
  await expect(footer).toBeVisible();
  await expect(footer.getByTestId("campaign-mab-apply")).toBeDisabled();
  await expect(footer.getByRole("button", { name: /Cancel|取消/ })).toBeVisible();

  // #1185：预览失败不再回显上游原文；使用安全文案 + Retry，并显式断言原始错误文本不出现。
  const alert = mab.getByRole("alert");
  await expect(alert).toBeVisible({ timeout: 20_000 });
  await expect(alert).toContainText(/MAB 推荐权重加载失败|Could not load MAB recommendations/);
  await expect(alert).not.toContainText("mab weights temporarily unavailable");
  fail = false;
  await mab.getByRole("button", { name: /Retry|重试/ }).click();
  await expect(mab.getByRole("alert")).toHaveCount(0);
  await expect(footer.getByTestId("campaign-mab-apply")).toBeDisabled();
});
