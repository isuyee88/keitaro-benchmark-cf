import { test, expect, type Page } from "@playwright/test";

import { mockBrandingApi, mockSettingsApi, pickRelation, seedLocale } from "./helpers";

type Row = Record<string, unknown>;

// Browser submission contracts only; every API request stays inside these mocks.
// Flow creation uses numeric IDs and the complete creation receipt introduced by #172.
async function mockCheckboxEntities(page: Page) {
  await mockSettingsApi(page);
  await mockBrandingApi(page);
  const campaign = { id: "10", name: "Checkbox default campaign", state: "inactive", archived_at: null };
  const control = {
    flowPosts: [] as Row[],
    domainPosts: [] as Row[],
    writes: [] as string[],
    unexpected: [] as string[],
    flows: [] as Row[],
    domains: [] as Row[],
  };

  await page.route("**/api/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/admin/bootstrap")
      return route.fulfill({
        json: {
          ok: true,
          me: { ok: true, sub: "admin", role: "administrator" },
          currency: "USD",
          timezone: "Asia/Shanghai",
          customMetrics: [],
        },
      });
    if (new URL(route.request().url()).pathname === "/api/admin/notifications")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
      });
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    // RUM is a separate telemetry write, not an entity mutation in this fixture.
    if (path === "/api/rum" && method === "POST") return route.fulfill({ status: 204 });
    if (method !== "GET") control.writes.push(`${method} ${path}`);
    if (
      path.startsWith("/api/admin/settings") ||
      path.startsWith("/api/admin/branding") ||
      path.startsWith("/api/branding") ||
      path === "/api/runtime/geo-profiles" ||
      path === "/api/admin/system/status" ||
      path === "/api/admin/rollup/status"
    )
      return route.fallback();
    if (path === "/api/admin/auth/me" && method === "GET") return json({ ok: true, sub: "admin", exp: 9999999999 });
    if (path === "/api/runtime/currency" && method === "GET")
      return json({ ok: true, currency: "USD", rates: { USD: 1 } });
    if (path === "/api/admin/flows" && method === "POST") {
      const body = request.postDataJSON() as Row;
      control.flowPosts.push(body);
      const row = {
        ...Object.fromEntries(
          Object.entries(body).filter(([key]) => !["create_request_id", "monitoring_tasks"].includes(key)),
        ),
        id: 50,
        schema_rows: body.rows ?? [],
        landing_pool: body.landing_pool ?? [],
        offer_pool: body.offer_pool ?? [],
        schema_revision: "checkbox-schema-revision",
        runtime_revision: "checkbox-runtime-revision",
      };
      control.flows = [...control.flows, row];
      return json({ ok: true, row, monitoring_tasks: [] }, 201);
    }
    if (path === "/api/admin/domains" && method === "POST") {
      const body = request.postDataJSON() as Row;
      control.domainPosts.push(body);
      const row = { ...body, id: String(100 + control.domainPosts.length) };
      control.domains = [...control.domains, row];
      return json({ ok: true, row }, 201);
    }
    const entity =
      /^\/api\/admin\/(campaigns|flows|domains|groups|offers|landings|sources|networks)(?:\/([1-9]\d*))?$/.exec(path);
    if (entity && method === "GET") {
      const [, name, id] = entity;
      const rows =
        name === "campaigns"
          ? [campaign]
          : name === "flows"
            ? control.flows
            : name === "domains"
              ? control.domains
              : [];
      return id
        ? json({ ok: true, row: rows.find((row) => String(row.id) === id) })
        : json({ ok: true, rows, total: rows.length, limit: 200, offset: 0 });
    }
    control.unexpected.push(`${method} ${path}`);
    return json({ ok: false, error: `Unmocked API: ${method} ${path}` }, 501);
  });
  return control;
}

// #1148：flows/offers 新建已从 800px 弹窗改为整页工作区（data-testid="fullpage-entity-editor"），
// domains 等 page 编辑器为整页 object-editor；不再是 role=dialog。断言意图（未触碰的默认值随创建载荷提交）不变。
test("#325 standalone Flow preserves untouched Collect clicks in its creation payload", async ({ page }) => {
  const control = await mockCheckboxEntities(page);
  await seedLocale(page);
  await page.goto("/flows/new");
  const editor = page.getByTestId("fullpage-entity-editor");
  await expect(editor).toBeVisible();
  await expect(editor.getByRole("heading", { name: "Create Flow", exact: true })).toBeVisible();
  await expect(editor.getByRole("checkbox", { name: "Collect clicks", exact: true })).toBeChecked();
  await editor.getByLabel("Flow name", { exact: true }).fill("Untouched click collection");
  await editor.getByLabel("Status", { exact: true }).selectOption("inactive");
  await pickRelation(editor, "Campaign", "Checkbox default campaign");
  await editor.getByRole("button", { name: "Schema", exact: true }).click();
  await editor.getByRole("radio", { name: "Action", exact: true }).check();
  await editor.getByTestId("flow-action-type").selectOption("do_nothing");
  await editor.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(editor).toBeHidden();

  expect(control.flowPosts).toHaveLength(1);
  expect(control.flowPosts[0]).toMatchObject({
    campaign_id: "10",
    collect_clicks: 1,
    monitoring: 0,
    monitoring_tasks: [],
  });
  expect(control.flowPosts[0].create_request_id).toMatch(
    /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i,
  );
  expect(control.writes).toEqual(["POST /api/admin/flows"]);
  expect(control.unexpected).toEqual([]);
});

for (const batch of [false, true]) {
  test(`#325 Domain ${batch ? "Add more sends two creations" : "creation sends one payload"} with untouched enabled defaults`, async ({
    page,
  }) => {
    const control = await mockCheckboxEntities(page);
    await seedLocale(page);
    await page.goto("/domains/new");
    const editor = page.getByTestId("object-editor");
    await expect(editor).toBeVisible();
    await expect(editor.getByRole("heading", { name: "Add Domain", exact: true })).toBeVisible();
    await expect(editor.getByRole("checkbox", { name: "Crawlers", exact: true })).toBeChecked();
    await expect(editor.getByRole("checkbox", { name: "HTTPS-only", exact: true })).toBeChecked();
    await expect(editor.getByRole("checkbox", { name: "Admin dashboard", exact: true })).not.toBeChecked();
    await editor.getByLabel("Domain", { exact: true }).fill("checkbox-alpha.example.com");
    if (batch) {
      await editor.getByRole("button", { name: "Add more", exact: true }).click();
      await editor.getByLabel("Add more domain 2", { exact: true }).fill("checkbox-beta.example.com");
    }
    await editor.getByRole("button", { name: "Add", exact: true }).click();
    if (batch) {
      await expect(page.getByTestId("domain-batch-result")).toContainText("checkbox-alpha.example.com");
      await expect(page.getByTestId("domain-batch-result")).toContainText("checkbox-beta.example.com");
      await expect(page.getByTestId("domain-batch-result")).toContainText("Created");
      await expect(page.getByTestId("domain-batch-result").getByRole("alert")).toHaveCount(0);
    } else await expect(editor).toBeHidden();

    const expectedHosts = batch
      ? ["checkbox-alpha.example.com", "checkbox-beta.example.com"]
      : ["checkbox-alpha.example.com"];
    expect(control.domainPosts.map((body) => body.hostname)).toEqual(expectedHosts);
    for (const body of control.domainPosts)
      expect(body).toMatchObject({ crawlers: 1, https_only: 1, admin_dashboard: 0, is_primary: 0 });
    expect(control.writes).toEqual(expectedHosts.map(() => "POST /api/admin/domains"));
    expect(control.unexpected).toEqual([]);
  });
}
