// C2：Campaign 右栏关联行内编辑与 Detach。
// 路由字段属于 campaign_flows 关联行：PATCH 只影响本 Campaign；Detach 只断开本 Campaign 的关联。
import { test, expect, type Page } from "@playwright/test";
import { mockCampaignClickApiMetadata, mockSettingsApi } from "./helpers";

type Row = Record<string, unknown>;

async function associationApi(page: Page, options: { conflict?: boolean; rejectWeight?: boolean } = {}) {
  const flows: Row[] = [
    {
      id: "10",
      name: "Alpha Shared",
      campaign_id: "1",
      campaign_ids: ["1"],
      is_default: 0,
      weight: 100,
      position: 0,
      state: "active",
      collect_clicks: 1,
    },
    {
      id: "11",
      name: "Beta Shared",
      campaign_id: "1",
      campaign_ids: ["1"],
      is_default: 0,
      weight: 50,
      position: 3,
      state: "active",
      collect_clicks: 0,
    },
  ];
  const attached = new Set(["10", "11"]);
  const writes: Array<{ method: string; path: string; body: unknown }> = [];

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
    if (url.pathname === "/api/admin/campaigns/1")
      return json({ ok: true, row: { id: "1", name: "Campaign One", state: "active" } });

    const association = /^\/api\/admin\/flows\/(\d+)\/attach\/1$/.exec(url.pathname);
    if (association) {
      const flowId = association[1];
      const method = request.method();
      const body = method === "PATCH" ? request.postDataJSON() : null;
      writes.push({ method, path: url.pathname, body });
      if (method === "PATCH") {
        if (options.rejectWeight && (body as Row).weight === 0) {
          return json({ ok: false, status: 409, error: "Campaign 1 must retain an executable route" }, 409);
        }
        // 该 Campaign 已存在另一个 Default/Forced Flow 时服务端 409（partial unique index）。
        if (options.conflict && (body as Row).is_default === 1) {
          return json({ ok: false, status: 409, error: "another Flow is already default" }, 409);
        }
        const row = flows.find((flow) => String(flow.id) === flowId);
        if (row) Object.assign(row, body as Row);
        return json({ ok: true });
      }
      if (method === "DELETE") {
        attached.delete(flowId);
        return json({ ok: true });
      }
    }
    if (url.pathname === "/api/admin/flows") {
      const campaignId = url.searchParams.get("campaign_id");
      const rows = flows
        .filter((flow) => (campaignId ? attached.has(String(flow.id)) : true))
        .map((flow) => ({ ...flow, campaign_ids: attached.has(String(flow.id)) ? ["1"] : [] }));
      return json({ ok: true, limit: 250, offset: 0, total: rows.length, rows });
    }
    return json({ ok: true, rows: [], total: 0, limit: 100, offset: 0, settings: {}, logo: null, favicon: null });
  });
  return writes;
}

test("C2 editing a row writes only this Campaign's association", async ({ page }) => {
  const writes = await associationApi(page);
  await page.goto("/campaigns/1");
  const panel = page.getByTestId("campaign-flows");
  await expect(panel.getByRole("row", { name: /Alpha Shared/ })).toBeVisible();

  // Weight 失焦才写，且只发该字段。
  const weight = page.getByTestId("campaign-flow-weight-10");
  await weight.fill("42");
  await weight.blur();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toEqual({ method: "PATCH", path: "/api/admin/flows/10/attach/1", body: { weight: 42 } });

  // 未改动就失焦不得发请求。
  await page.getByTestId("campaign-flow-position-10").focus();
  await page.getByTestId("campaign-flow-position-10").blur();
  expect(writes).toHaveLength(1);

  // Type/Status/Collect 是选择与勾选，改动即写。
  // 用 click 而不是 uncheck()：受控勾选框在写后回读期间会瞬时回到服务端旧值，
  // Playwright 的 uncheck 会把「点完那一刻仍未变」当成失败。
  await page.getByTestId("campaign-flow-active-11").click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1]).toMatchObject({ method: "PATCH", body: { state: "inactive" } });
  await expect(page.getByTestId("campaign-flow-active-11")).not.toBeChecked();
  await page.getByTestId("campaign-flow-collect-11").click();
  await expect.poll(() => writes.length).toBe(3);
  expect(writes[2]).toMatchObject({ method: "PATCH", body: { collect_clicks: 1 } });
  await expect(page.getByTestId("campaign-flow-collect-11")).toBeChecked();
});

test("C2 rejected routing weight restores the saved value before reopening", async ({ page }) => {
  await associationApi(page, { rejectWeight: true });
  await page.goto("/campaigns/1");
  const weight = page.getByTestId("campaign-flow-weight-10");
  await weight.fill("0");
  await weight.blur();
  await expect(page.getByTestId("flow-action-error")).toContainText("retain an executable route");
  await expect(weight).toHaveValue("100");
  await page.reload();
  await expect(page.getByTestId("campaign-flow-weight-10")).toHaveValue("100");
});

test("C2 a Default conflict is reported in place and the row is not optimistically changed", async ({ page }) => {
  await associationApi(page, { conflict: true });
  await page.goto("/campaigns/1");
  await page.getByTestId("campaign-flow-type-10").selectOption("1");
  await expect(page.getByTestId("flow-action-error")).toContainText("already default");
  // 服务端拒绝后回读服务端状态：仍显示 Regular。
  await expect(page.getByTestId("campaign-flow-type-10")).toHaveValue("0");
});

test("C2 detaching confirms, DELETEs only this association, and removes the row", async ({ page }) => {
  const writes = await associationApi(page);
  await page.goto("/campaigns/1");
  const panel = page.getByTestId("campaign-flows");
  await expect(panel.getByRole("row", { name: /Beta Shared/ })).toBeVisible();

  page.on("dialog", (dialog) => void dialog.accept());
  await page.getByTestId("campaign-flow-more-11").click();
  await page.getByTestId("campaign-flow-detach-11").click();

  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toEqual({ method: "DELETE", path: "/api/admin/flows/11/attach/1", body: null });
  await expect(panel.getByRole("row", { name: /Beta Shared/ })).toHaveCount(0);
  // 只断开本 Campaign：Flow 本身仍在共享对象里。
  await expect(panel.getByRole("row", { name: /Alpha Shared/ })).toBeVisible();
});

test("C2 cancelling the detach confirmation leaves the association untouched", async ({ page }) => {
  const writes = await associationApi(page);
  await page.goto("/campaigns/1");
  const panel = page.getByTestId("campaign-flows");
  await expect(panel.getByRole("row", { name: /Beta Shared/ })).toBeVisible();
  page.on("dialog", (dialog) => void dialog.dismiss());
  await page.getByTestId("campaign-flow-more-11").click();
  await page.getByTestId("campaign-flow-detach-11").click();
  await page.waitForTimeout(300);
  expect(writes).toHaveLength(0);
  await expect(panel.getByRole("row", { name: /Beta Shared/ })).toBeVisible();
});
