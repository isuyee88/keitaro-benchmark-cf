import { test, expect, type Page } from "@playwright/test";
import { mockCampaignClickApiMetadata, mockSettingsApi } from "./helpers";

type Row = Record<string, unknown>;

async function cacheApi(page: Page, options: { shared?: boolean; rejectSecond?: boolean } = {}) {
  let membership = options.shared ? ["1", "2"] : ["1"];
  let revision = 1;
  let override: Row = {};
  const detailReads: number[] = [];
  const writes: Row[] = [];
  const attachCalls: string[] = [];
  const row = (): Row => ({
    id: "10",
    name: "Alpha Shared",
    campaign_id: "1",
    campaign_ids: membership,
    campaign_count: membership.length,
    is_favourite: 1,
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
    schema_revision: `schema-${revision}`,
    runtime_revision: `runtime-${revision}`,
    schema_rows: [],
    landing_pool: [],
    offer_pool: [],
    filters: "",
    notes: "",
  });
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en"));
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
    if (/settings|branding|archive/.test(url.pathname)) return route.fallback();
    if (url.pathname === "/api/admin/auth/me")
      return json({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 });
    if (url.pathname.includes("monitoring-tasks")) return json({ ok: true, tasks: [] });
    if (url.pathname === "/api/report/group") return json({ ok: true, dims: ["flowId"], rows: [], has_more: false });
    const campaigns = [
      { id: "1", name: "Campaign One", state: "active" },
      { id: "2", name: "Campaign Two", state: "active" },
    ];
    const campaign = campaigns.find((item) => url.pathname === `/api/admin/campaigns/${item.id}`);
    if (campaign) return json({ ok: true, row: campaign });
    if (url.pathname === "/api/admin/campaigns")
      return json({ ok: true, rows: campaigns, total: 2, limit: 250, offset: 0 });
    const attach = /^\/api\/admin\/flows\/(\d+)\/attach$/.exec(url.pathname);
    if (attach && request.method() === "POST") {
      attachCalls.push(attach[1]);
      if (attach[1] === "11" && options.rejectSecond)
        return json({ ok: false, status: 409, error: "Cannot attach a self-referencing Transfer Flow" }, 409);
      membership = ["1", "2"];
      revision += 1;
      return json({ ok: true, attached: 1, skipped: 0 }, 201);
    }
    if (url.pathname === "/api/admin/flows/10/attach/2") {
      if (request.method() === "DELETE") {
        membership = ["1"];
        revision += 1;
      } else override = { ...override, ...request.postDataJSON() };
      return json({ ok: true });
    }
    if (url.pathname === "/api/admin/flows/10") {
      if (request.method() === "PUT") {
        const body = request.postDataJSON() as Row;
        writes.push(body);
        if (body.schema_revision !== `schema-${revision}`)
          return json({ ok: false, status: 409, error: "Flow changed; reopen the latest revision" }, 409);
      } else detailReads.push(revision);
      return json({ ok: true, row: row() });
    }
    if (url.pathname === "/api/admin/flows") {
      const campaignId = url.searchParams.get("campaign_id");
      const rows = [
        row(),
        ...(options.rejectSecond
          ? [
              {
                ...row(),
                id: "11",
                name: "Beta Transfer",
                campaign_ids: [],
                campaign_count: 0,
                action_type: "send_to_campaign",
                action_payload: "2",
              },
            ]
          : []),
      ]
        .filter((flow) => !campaignId || (flow.campaign_ids as string[]).includes(campaignId))
        .map((flow) => (campaignId === "2" ? { ...flow, ...override } : flow));
      return json({ ok: true, rows, total: rows.length, limit: 250, offset: 0 });
    }
    return json({ ok: true, rows: [], total: 0, limit: 100, offset: 0, settings: {}, logo: null, favicon: null });
  });
  return { detailReads, writes, attachCalls };
}

function sharedFlowConfirmation(page: Page) {
  return page.getByRole("dialog").filter({
    has: page.getByRole("heading", { name: "Update shared Flow", exact: true }),
  });
}

function flowSaveResponse(page: Page) {
  return page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/admin/flows/10" && response.request().method() === "PUT",
  );
}

async function navigateCampaign(page: Page, id: string) {
  // Router links preserve the QueryClient and its 60-second cache across Campaigns.
  await page.getByTestId("app-sidebar").getByRole("link", { name: "Campaigns", exact: true }).click();
  await page.getByRole("link", { name: id === "1" ? "Campaign One" : "Campaign Two", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/campaigns/${id}$`));
}

test("cache P2 attach retires the previously opened Flow detail before confirming and saving", async ({ page }) => {
  const api = await cacheApi(page);
  await page.goto("/campaigns/1?flow=10");
  const editor = page.getByTestId("fullpage-entity-editor").filter({
    has: page.getByRole("heading", { name: "Flow #10", exact: true }),
  });
  await expect(editor.getByLabel("Flow name", { exact: true })).toHaveValue("Alpha Shared");
  await editor.getByRole("button", { name: "← Back", exact: true }).click();
  await navigateCampaign(page, "2");
  await page.getByTestId("campaign-flow-attach").click();
  await page.getByTestId("flow-attach-select-10").check();
  await page.getByTestId("flow-attach-submit").click();
  await expect(page.getByTestId("flow-attach-result")).toContainText("Attached 1 Flow");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  const editBtn1 = page.getByTestId("campaign-flow-edit-10");
  await editBtn1.scrollIntoViewIfNeeded();
  await editBtn1.click();
  await expect(editor.getByLabel("Flow name", { exact: true })).toHaveValue("Alpha Shared");
  expect(api.detailReads).toEqual([1, 2]);
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  const confirmation = sharedFlowConfirmation(page);
  await expect(confirmation).toContainText("This Flow is used by 2 Campaigns; changes apply to all of them.");
  expect(api.writes).toHaveLength(0);
  const response = flowSaveResponse(page);
  await confirmation.getByRole("button", { name: "Save", exact: true }).click();
  expect((await response).ok()).toBe(true);
  await expect(page.getByText("Flow saved", { exact: true })).toBeVisible();
  expect(api.writes).toMatchObject([{ schema_revision: "schema-2", runtime_revision: "runtime-2" }]);
  await expect(editor).toBeVisible();
  await editor.getByRole("button", { name: "← Back", exact: true }).click();
  await expect(editor).toBeHidden();
});

test("cache P2 detach retires detail before reopening the remaining Campaign", async ({ page }) => {
  const api = await cacheApi(page, { shared: true });
  await page.goto("/campaigns/2?flow=10");
  const editor = page.getByTestId("fullpage-entity-editor").filter({
    has: page.getByRole("heading", { name: "Flow #10", exact: true }),
  });
  await expect(editor.getByLabel("Flow name", { exact: true })).toHaveValue("Alpha Shared");
  await editor.getByRole("button", { name: "← Back", exact: true }).click();
  const moreBtn = page.getByTestId("campaign-flow-more-10");
  await moreBtn.scrollIntoViewIfNeeded();
  await moreBtn.click();
  await page.getByTestId("campaign-flow-detach-10").click();
  const detach = page
    .getByRole("dialog")
    .filter({ has: page.getByRole("heading", { name: "Detach flow", exact: true }) });
  await expect(detach).toContainText('Detach flow "Alpha Shared" from this Campaign?');
  await detach.getByRole("button", { name: "Detach", exact: true }).click();
  await expect(page.getByTestId("campaign-flow-row-10")).toHaveCount(0);
  await navigateCampaign(page, "1");
  const editBtn2 = page.getByTestId("campaign-flow-edit-10");
  await editBtn2.scrollIntoViewIfNeeded();
  await editBtn2.click();
  await expect(editor.getByLabel("Flow name", { exact: true })).toHaveValue("Alpha Shared");
  expect(api.detailReads).toEqual([1, 2]);
  const response = flowSaveResponse(page);
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  expect((await response).ok()).toBe(true);
  await expect(sharedFlowConfirmation(page)).toBeHidden();
  await expect(page.getByText("Flow saved", { exact: true })).toBeVisible();
  expect(api.writes).toMatchObject([{ schema_revision: "schema-2" }]);
  await expect(editor).toBeVisible();
  await editor.getByRole("button", { name: "← Back", exact: true }).click();
  await expect(editor).toBeHidden();
});

test("cache P2 partial attach preserves completed results and refreshes picker and Campaign", async ({ page }) => {
  const api = await cacheApi(page, { rejectSecond: true });
  await page.goto("/campaigns/2");
  await page.getByTestId("campaign-flow-attach").click();
  await page.getByTestId("flow-attach-select-10").check();
  await page.getByTestId("flow-attach-select-11").check();
  await page.getByTestId("flow-attach-submit").click();
  await expect(page.getByTestId("flow-attach-error")).toContainText("self-referencing Transfer");
  await expect(page.getByTestId("flow-attach-result")).toContainText("Attached 1 Flow");
  await expect(page.getByTestId("flow-attach-select-10")).toBeDisabled();
  await expect(page.getByTestId("flow-attach-select-11")).toBeEnabled();
  await expect(page.getByTestId("campaign-flow-row-10")).toBeVisible();
  await expect(page.getByTestId("campaign-flow-row-11")).toHaveCount(0);
  expect(api.attachCalls).toEqual(["10", "11"]);
});

for (const field of ["weight", "position", "active"] as const) {
  test(`cache P2 ${field} edits refresh both Favourite list variants`, async ({ page }) => {
    await cacheApi(page, { shared: true });
    await page.goto("/campaigns/2");
    const input = page.getByTestId(`campaign-flow-${field}-10`);
    await expect(input).toBeVisible();
    await page.getByRole("checkbox", { name: "Favourite flows", exact: true }).check();
    const changed = page.waitForResponse(
      (response) => response.url().endsWith("/flows/10/attach/2") && response.request().method() === "PATCH",
    );
    if (field === "active") await input.click();
    else {
      await input.fill(field === "weight" ? "42" : "7");
      await input.blur();
    }
    expect((await changed).status()).toBe(200);
    if (field === "active") await expect(input).not.toBeChecked();
    else await expect(input).toHaveValue(field === "weight" ? "42" : "7");
    await page.getByRole("checkbox", { name: "Favourite flows", exact: true }).uncheck();
    if (field === "active") await expect(input).not.toBeChecked();
    else await expect(input).toHaveValue(field === "weight" ? "42" : "7");
  });
}
