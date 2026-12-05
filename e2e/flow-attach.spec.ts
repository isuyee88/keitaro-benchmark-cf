// C1：Campaign 编辑器「Attach Flow」——把已存在的共享 Flow 关联到当前 Campaign。
// 归属写入发生在 campaign_flows（POST /flows/:id/attach），不是复制 Flow。
import { test, expect, type Page } from "@playwright/test";
import { mockCampaignClickApiMetadata, mockSettingsApi } from "./helpers";

type Row = Record<string, unknown>;

async function attachApi(page: Page) {
  const allFlows: Row[] = [
    {
      id: "10",
      name: "Alpha Shared",
      campaign_id: "1",
      campaign_ids: ["1"],
      offer_id: "5",
      is_default: 0,
      weight: 100,
      position: 0,
      state: "active",
      collect_clicks: 1,
    },
    {
      id: "11",
      name: "Beta Shared",
      campaign_id: null,
      campaign_ids: [],
      offer_id: null,
      is_default: 0,
      weight: 100,
      position: 0,
      state: "active",
      collect_clicks: 1,
    },
    {
      id: "12",
      name: "Gamma Shared",
      campaign_id: null,
      campaign_ids: ["9"],
      offer_id: null,
      is_default: 0,
      weight: 100,
      position: 0,
      state: "active",
      collect_clicks: 1,
    },
  ];
  const attachedTo1 = new Set(["10"]);
  const writes: Array<{ path: string; body: unknown }> = [];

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
    const attach = /^\/api\/admin\/flows\/(\d+)\/attach$/.exec(url.pathname);
    if (attach && request.method() === "POST") {
      const body = request.postDataJSON() as { campaign_ids: string[] };
      writes.push({ path: url.pathname, body });
      // The Flow being linked is the path id; the body names Campaigns.
      if (body.campaign_ids.includes("1")) attachedTo1.add(attach[1]);
      return json({ ok: true, attached: body.campaign_ids.length, skipped: 0 }, 201);
    }
    if (url.pathname === "/api/admin/flows") {
      const campaignId = url.searchParams.get("campaign_id");
      const search = (url.searchParams.get("q") ?? "").trim().toLowerCase();
      const favourite = url.searchParams.get("favourite") === "1";
      // Campaign-scoped reads report the association overrides the click path would apply.
      const rows = allFlows
        .filter((flow) => (campaignId ? attachedTo1.has(String(flow.id)) : true))
        .filter((flow) => (search ? String(flow.name).toLowerCase().includes(search) : true))
        .filter((flow) => (favourite ? flow.is_favourite === 1 : true))
        .map((flow) => ({
          ...flow,
          // Server-derived membership: the association set decides it, never the mirror.
          campaign_ids: attachedTo1.has(String(flow.id))
            ? [...new Set([...(flow.campaign_ids as string[]), "1"])]
            : (flow.campaign_ids as string[]),
        }));
      return json({ ok: true, limit: 250, offset: 0, total: rows.length, rows });
    }
    return json({ ok: true, rows: [], total: 0, limit: 100, offset: 0, settings: {}, logo: null, favicon: null });
  });
  return writes;
}

test("C1 attaching a shared Flow links it to the open Campaign through campaign_flows", async ({ page }) => {
  const writes = await attachApi(page);
  await page.goto("/campaigns/1");

  const panel = page.getByTestId("campaign-flows");
  await expect(panel.getByRole("row", { name: /Alpha Shared/ })).toBeVisible();
  await expect(panel.getByRole("row", { name: /Beta Shared/ })).toHaveCount(0);

  await page.getByTestId("campaign-flow-attach").click();
  const dialog = page.getByRole("dialog", { name: "Attach Flow" });
  await expect(dialog).toBeVisible();

  // 已关联的 Flow 不允许重复勾选（否则只会白白多打一次写）。
  await expect(page.getByTestId("flow-attach-select-10")).toBeDisabled();
  await expect(page.getByTestId("flow-attach-select-11")).toBeEnabled();

  await page.getByTestId("flow-attach-select-11").check();
  await page.getByTestId("flow-attach-select-12").check();
  await expect(dialog).toContainText("2 selected");
  await page.getByTestId("flow-attach-submit").click();

  await expect(page.getByTestId("flow-attach-result")).toHaveText(/Attached 2 Flows/);
  // 每个 Flow 一次 POST，body 只带当前 Campaign。
  expect(writes).toEqual([
    { path: "/api/admin/flows/11/attach", body: { campaign_ids: ["1"] } },
    { path: "/api/admin/flows/12/attach", body: { campaign_ids: ["1"] } },
  ]);

  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toHaveCount(0);
  // 面板必须回服务端重新读取关联，而不是就地补一行。
  await expect(panel.getByRole("row", { name: /Beta Shared/ })).toBeVisible();
  await expect(panel.getByRole("row", { name: /Gamma Shared/ })).toBeVisible();
});

test("C1 attach search filters the picker without touching the panel", async ({ page }) => {
  await attachApi(page);
  await page.goto("/campaigns/1");
  await page.getByTestId("campaign-flow-attach").click();
  await page.getByLabel("Search Flows").fill("Gamma");
  await page.getByRole("button", { name: "Search" }).click();
  const picker = page.getByTestId("flow-attach-table");
  await expect(picker.getByTestId("flow-attach-select-12")).toBeVisible();
  await expect(picker.getByTestId("flow-attach-select-11")).toHaveCount(0);
  // 搜索只作用于选择器：右栏仍展示已关联的 Flow。
  await expect(page.getByTestId("campaign-flows").getByRole("row", { name: /Alpha Shared/ })).toBeVisible();
});

// C3：在 Campaign 内新建 Flow——提交体带 campaign_id，服务端 writeFlow 已自动关联（B2a B4），
// 因此前端不应再多打一次 attach；新 Flow 应直接出现在右栏（回服务端重读后）。
test("C3 a Flow created inside a Campaign is linked by the create call alone, with no extra attach", async ({
  page,
}) => {
  await mockSettingsApi(page);
  await mockCampaignClickApiMetadata(page);
  const created: Row[] = [];
  const creates: Row[] = [];
  const attaches: string[] = [];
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
    if (url.pathname.includes("monitoring-tasks")) return json({ ok: true, tasks: [], events: [], total: 0 });
    if (url.pathname === "/api/report/group") return json({ ok: true, dims: ["flowId"], rows: [], has_more: false });
    if (url.pathname === "/api/admin/tracking-links")
      return json({ ok: true, url: "", token: null, campaignId: "1", offerId: "", issuedAt: "" });
    if (url.pathname === "/api/admin/campaigns/1")
      return json({ ok: true, row: { id: "1", name: "Campaign One", state: "active" } });
    if (/^\/api\/admin\/flows\/\d+\/attach$/.test(url.pathname)) {
      attaches.push(`${method} ${url.pathname}`);
      return json({ ok: true, attached: 1, skipped: 0 }, 201);
    }
    if (url.pathname === "/api/admin/flows" && method === "POST") {
      const body = request.postDataJSON() as Row;
      creates.push(body);
      const row: Row = {
        ...body,
        id: "20",
        campaign_id: "1",
        campaign_ids: ["1"],
        is_default: 0,
        weight: 100,
        position: 0,
        state: "active",
        collect_clicks: 1,
        schema_rows: [],
        landing_pool: [],
        offer_pool: [],
      };
      created.push(row);
      return json({ ok: true, row, monitoring_tasks: [] }, 201);
    }
    if (url.pathname === "/api/admin/flows") {
      const campaignId = url.searchParams.get("campaign_id");
      const rows = campaignId
        ? created.filter((flow) => (flow.campaign_ids as string[]).includes(campaignId))
        : created;
      return json({ ok: true, limit: 250, offset: 0, total: rows.length, rows });
    }
    return json({ ok: true, rows: [], total: 0, limit: 100, offset: 0, settings: {}, logo: null, favicon: null });
  });

  await page.goto("/campaigns/1");
  await page.getByRole("button", { name: "Create Flow", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Create Flow", exact: true });
  await expect(editor).toBeVisible();
  await editor.getByLabel("Flow name", { exact: true }).fill("Inline Created");
  await editor.getByRole("button", { name: "Schema", exact: true }).click();
  await editor.getByRole("radio", { name: "Direct URL", exact: true }).check();
  await editor.getByRole("textbox", { name: "Direct URL", exact: true }).fill("https://landing.example.org/go");
  await editor.getByRole("button", { name: "Apply", exact: true }).click();

  await expect(editor).toBeHidden();
  await expect.poll(() => creates.length).toBe(1);
  // 创建时即带上当前 Campaign，服务端据此自动关联。
  expect(creates[0]).toMatchObject({ name: "Inline Created", campaign_id: "1" });
  // 不再额外打 attach。
  expect(attaches).toEqual([]);
  // 新 Flow 直接出现在右栏。
  await expect(page.getByTestId("campaign-flows").getByRole("row", { name: /Inline Created/ })).toBeVisible();
});
