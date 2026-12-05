// D1：Campaign 右栏的 Edit 在 Campaign 页内打开共享 Flow 编辑器（?flow=<id>），
// 关闭/保存后回到当前 Campaign，而不是 /flows 列表；被多个 Campaign 复用的 Flow 保存前先确认影响面。
import { test, expect, type Page } from "@playwright/test";
import { mockCampaignClickApiMetadata, mockSettingsApi } from "./helpers";

type Row = Record<string, unknown>;

async function campaignFlowApi(
  page: Page,
  options: { campaignIds?: string[]; omitMembership?: boolean; dismissImpact?: boolean } = {},
) {
  const writes: Row[] = [];
  const dialogMessages: string[] = [];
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
  page.on("dialog", (dialog) => {
    dialogMessages.push(dialog.message());
    void (options.dismissImpact ? dialog.dismiss() : dialog.accept());
  });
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
  return { writes, dialogMessages };
}

test("D1 Edit opens the Flow editor in place and closing returns to the Campaign", async ({ page }) => {
  await campaignFlowApi(page);
  await page.goto("/campaigns/1");
  await expect(page.getByTestId("campaign-flows").getByRole("row", { name: /Alpha Shared/ })).toBeVisible();

  await page.getByTestId("campaign-flow-edit-10").click();
  // 覆盖层是 Campaign 路由上的 ?flow=，不是跳转到 /flows/:id。
  await expect(page).toHaveURL(/\/campaigns\/1\?flow=10$/);
  await expect(page.getByRole("dialog", { name: "Flow #10" })).toBeVisible();

  // 关闭后回到 Campaign 本身（查询参数被丢掉）。
  await page.getByRole("button", { name: /Close|关闭/ }).click();
  await expect(page).toHaveURL(/\/campaigns\/1$/);
  await expect(page.getByTestId("campaign-editor")).toBeVisible();
});

test("D1 saving a Flow shared by several Campaigns confirms the impact first", async ({ page }) => {
  const { writes, dialogMessages } = await campaignFlowApi(page, { campaignIds: ["1", "2", "3"] });
  await page.goto("/campaigns/1?flow=10");
  const dialog = page.getByRole("dialog", { name: "Flow #10" });
  await expect(dialog).toBeVisible();

  await dialog.getByRole("button", { name: "Save", exact: true }).click();

  await expect.poll(() => dialogMessages.length).toBe(1);
  expect(dialogMessages[0]).toContain("used by 3 Campaigns");
  expect(dialogMessages[0]).toContain("apply to all of them");
  // 确认后才真正写入，并落到同一个共享对象（PUT /flows/10）。
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).not.toHaveProperty("campaign_id");
  await expect(page).toHaveURL(/\/campaigns\/1$/);
});

test("D1 saving with unavailable membership requires confirmation and can be cancelled", async ({ page }) => {
  const { writes, dialogMessages } = await campaignFlowApi(page, { omitMembership: true, dismissImpact: true });
  await page.goto("/campaigns/1?flow=10");
  const dialog = page.getByRole("dialog", { name: "Flow #10" });
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => dialogMessages.length).toBe(1);
  expect(dialogMessages[0]).toContain("Could not verify");
  await expect(dialog).toBeVisible();
  expect(writes).toHaveLength(0);
});
