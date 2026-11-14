import { test, expect, type Locator, type Page } from "@playwright/test";
import { mockBrandingApi, mockSettingsApi, pickRelation } from "./helpers";

// Browser contract fixtures only. D1 atomicity and creation replay use server integration tests.
type Row = Record<string, unknown>;
type Entry = "standalone" | "inline";
const DESTINATION = "https://example.org/flow-monitoring-destination";
const PROBE = "https://example.org/flow-monitoring-probe";

async function creationApi(page: Page) {
  await mockSettingsApi(page);
  await mockBrandingApi(page);
  const campaign = { id: "1", name: "Monitoring draft campaign", state: "inactive", archived_at: null };
  const control = {
    creates: [] as Row[],
    apiWrites: [] as string[],
    taskRequests: [] as string[],
    unexpected: [] as string[],
    flows: [] as Row[],
  };
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (method !== "GET") control.apiWrites.push(`${method} ${path}`);
    if (/\/monitoring-(tasks|events)(?:\/|$)/.test(path)) {
      control.taskRequests.push(`${method} ${path}`);
      return json({ ok: true, tasks: [], events: [], total: 0, limit: 20, offset: 0 });
    }
    if (
      path.startsWith("/api/admin/settings") ||
      path.startsWith("/api/admin/branding") ||
      path.startsWith("/api/branding") ||
      path === "/api/runtime/geo-profiles" ||
      path === "/api/admin/system/status" ||
      path === "/api/admin/rollup/status"
    )
      return route.fallback();
    if (path === "/api/admin/auth/me") return json({ ok: true, sub: "admin", exp: 9999999999 });
    if (path === "/api/admin/campaigns/1/click-api-token")
      return json({ ok: true, enabled: false, has_token: false, issued_at: null });
    if (path === "/api/report/group") return json({ ok: true, dims: ["flowId"], rows: [], has_more: false });
    if (path === "/api/admin/flows" && method === "POST") {
      const body = request.postDataJSON() as Row;
      control.creates.push(body);
      const row = {
        ...body,
        id: String(control.flows.length + 10),
        schema_rows: body.rows ?? [],
        landing_pool: body.landing_pool ?? [],
        offer_pool: body.offer_pool ?? [],
        schema_revision: "created-schema-revision",
        runtime_revision: "created-runtime-revision",
      };
      control.flows = [...control.flows, row];
      return json({ ok: true, row }, 201);
    }
    const entity =
      /^\/api\/admin\/(campaigns|flows|offers|landings|groups|sources|networks|domains)(?:\/([^/]+))?$/.exec(path);
    if (entity && method === "GET") {
      const [, name, id] = entity;
      const rows = name === "campaigns" ? [campaign] : name === "flows" ? control.flows : [];
      return id
        ? json({ ok: true, row: rows.find((row) => String(row.id) === id) })
        : json({ ok: true, rows, total: rows.length, limit: 200, offset: 0 });
    }
    control.unexpected.push(`${method} ${path}`);
    return json({ ok: false, error: `Unmocked API: ${method} ${path}` }, 501);
  });
  return control;
}

async function openCreation(page: Page, entry: Entry, reopen = false): Promise<Locator> {
  if (entry === "standalone") await page.goto("/flows/new");
  else {
    if (!reopen) await page.goto("/campaigns/1");
    await page.getByRole("button", { name: "Create Flow", exact: true }).click();
  }
  const editor = page.getByRole("dialog", { name: "Create Flow", exact: true });
  await expect(editor).toBeVisible();
  await editor.getByLabel("Flow name", { exact: true }).fill(`Monitored ${entry} Flow`);
  await editor.getByLabel("Status", { exact: true }).selectOption("inactive");
  if (entry === "standalone") await pickRelation(editor, "Campaign", "Monitoring draft campaign");
  await editor.getByRole("button", { name: "Schema", exact: true }).click();
  await editor.getByRole("radio", { name: "Direct URL", exact: true }).check();
  await editor.getByRole("textbox", { name: "Direct URL", exact: true }).fill(DESTINATION);
  return editor;
}

async function beginTask(editor: Locator) {
  const tab = editor.getByRole("button", { name: "Monitoring", exact: true });
  await tab.click();
  await expect(tab).toHaveText("Monitoring (0)");
  const enabled = editor.getByRole("checkbox", { name: "Monitoring", exact: true });
  await expect(enabled).not.toBeChecked();
  await enabled.check();
  await expect(tab).toHaveText("Monitoring (0)");
  await editor.getByRole("button", { name: "Add task", exact: true }).click();
  // Gallery 037 shows an immediately editable card, counted before its fields are complete.
  await expect(tab).toHaveText("Monitoring (1)");
  await expect(tab).toHaveAccessibleDescription("1 monitoring task");
  await expect(editor.getByTestId("monitoring-draft-0")).toBeVisible();
  return tab;
}

async function fillTask(card: Locator, target = PROBE) {
  await card.getByLabel("Target type", { exact: true }).selectOption("url");
  await card.getByLabel("Target", { exact: true }).fill(target);
  await card.getByLabel("Condition", { exact: true }).selectOption("always");
  await card.getByLabel("Action", { exact: true }).selectOption("do_nothing");
  await card.getByLabel("Interval minutes", { exact: true }).fill("7");
  await card.getByLabel("Task state", { exact: true }).selectOption("paused");
}

for (const entry of ["standalone", "inline"] as const) {
  test(`#172 ${entry} creates one complete Flow payload with Monitoring drafts preserved across tabs`, async ({
    page,
  }) => {
    const control = await creationApi(page);
    const editor = await openCreation(page, entry);
    expect(control.unexpected).toEqual([]);
    const tab = await beginTask(editor);
    const first = editor.getByTestId("monitoring-draft-0");
    await fillTask(first);
    await editor.getByRole("button", { name: "Add task", exact: true }).click();
    await expect(tab).toHaveText("Monitoring (2)");
    const second = editor.getByTestId("monitoring-draft-1");
    await fillTask(second, "https://example.org/removed-monitoring-probe");
    await second.getByLabel("Interval minutes", { exact: true }).fill("11");
    await expect(first.getByLabel("Target", { exact: true })).toHaveValue(PROBE);
    await expect(first.getByLabel("Interval minutes", { exact: true })).toHaveValue("7");
    await editor.getByRole("button", { name: "Notes", exact: true }).click();
    await editor.getByLabel("Notes", { exact: true }).fill("Created with a monitoring draft");
    await tab.click();
    await expect(first.getByLabel("Target", { exact: true })).toHaveValue(PROBE);
    await expect(first.getByLabel("Condition", { exact: true })).toHaveValue("always");
    await expect(first.getByLabel("Action", { exact: true })).toHaveValue("do_nothing");
    await expect(first.getByLabel("Interval minutes", { exact: true })).toHaveValue("7");
    await expect(first.getByLabel("Task state", { exact: true })).toHaveValue("paused");
    await expect(second.getByLabel("Target", { exact: true })).toHaveValue(
      "https://example.org/removed-monitoring-probe",
    );
    await expect(second.getByLabel("Interval minutes", { exact: true })).toHaveValue("11");
    await second.getByRole("button", { name: "Remove task 2", exact: true }).click();
    await expect(second).toHaveCount(0);
    await expect(tab).toHaveText("Monitoring (1)");
    await expect(tab).toHaveAccessibleDescription("1 monitoring task");
    await expect(
      editor.getByRole("button", { name: /^(Add to Flow|Update task draft|Cancel task edit)$/ }),
    ).toHaveCount(0);
    expect(control.apiWrites).toEqual([]);
    expect(control.taskRequests).toEqual([]);
    await editor.getByRole("button", { name: "Main", exact: true }).click();
    await expect(editor.getByLabel("Status", { exact: true })).toHaveValue("inactive");
    await editor.getByRole("button", { name: "Schema", exact: true }).click();
    await expect(editor.getByRole("textbox", { name: "Direct URL", exact: true })).toHaveValue(DESTINATION);
    await expect(editor.getByRole("button", { name: "Apply", exact: true })).toBeEnabled();
    await editor.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(editor).toBeHidden();
    await expect.poll(() => control.creates.length).toBe(1);
    expect(control.apiWrites).toEqual(["POST /api/admin/flows"]);
    expect(control.taskRequests).toEqual([]);
    expect(control.unexpected).toEqual([]);
    expect(control.creates[0]).toMatchObject({
      name: `Monitored ${entry} Flow`,
      campaign_id: "1",
      state: "inactive",
      monitoring: 1,
      notes: "Created with a monitoring draft",
      direct_url: DESTINATION,
      action_type: null,
      offer_id: null,
      landing_id: null,
      rows: [],
      landing_pool: [],
      offer_pool: [],
    });
    expect(control.creates[0].create_request_id).toMatch(
      /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i,
    );
    expect(control.creates[0].monitoring_tasks).toEqual([
      {
        target_type: "url",
        target_value: PROBE,
        condition_type: "always",
        condition_value: null,
        action_type: "do_nothing",
        action_value: null,
        alternative_urls: "",
        scan_page: 0,
        interval_minutes: 7,
        state: "paused",
      },
    ]);
  });

  test(`#172 ${entry} removing task cards and cancelling the Flow sends no writes and reopens empty`, async ({
    page,
  }) => {
    const control = await creationApi(page);
    const editor = await openCreation(page, entry);
    const tab = await beginTask(editor);
    const first = editor.getByTestId("monitoring-draft-0");
    await fillTask(first);
    await first.getByRole("button", { name: "Remove task 1", exact: true }).click();
    await expect(first).toHaveCount(0);
    await expect(tab).toHaveText("Monitoring (0)");
    await expect(editor.getByText("No monitoring tasks added yet.", { exact: true })).toBeVisible();
    await editor.getByRole("button", { name: "Add task", exact: true }).click();
    await fillTask(first);
    await expect(tab).toHaveText("Monitoring (1)");
    await first.getByLabel("Target", { exact: true }).fill("https://example.org/unsaved-edit");
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(editor).toBeHidden();
    expect(control.apiWrites).toEqual([]);
    expect(control.taskRequests).toEqual([]);
    const reopened = await openCreation(page, entry, true);
    const monitoring = reopened.getByRole("button", { name: "Monitoring", exact: true });
    await monitoring.click();
    await expect(monitoring).toHaveText("Monitoring (0)");
    await expect(reopened.getByRole("checkbox", { name: "Monitoring", exact: true })).not.toBeChecked();
    await expect(reopened.getByText("No monitoring tasks added yet.", { exact: true })).toBeVisible();
    await expect(reopened.getByTestId("monitoring-draft-0")).toHaveCount(0);
    expect(control.apiWrites).toEqual([]);
    expect(control.taskRequests).toEqual([]);
    expect(control.unexpected).toEqual([]);
  });

  test(`#172 ${entry} outer Apply validates every task card and returns to the invalid card`, async ({ page }) => {
    const control = await creationApi(page);
    const editor = await openCreation(page, entry);
    const tab = await beginTask(editor);
    const valid = editor.getByTestId("monitoring-draft-0");
    await fillTask(valid);
    await editor.getByRole("button", { name: "Add task", exact: true }).click();
    const invalid = editor.getByTestId("monitoring-draft-1");
    await fillTask(invalid, "not-a-url");
    await expect(tab).toHaveText("Monitoring (2)");
    await editor.getByRole("button", { name: "Notes", exact: true }).click();
    await editor.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(invalid.getByLabel("Target", { exact: true })).toBeVisible();
    await expect(invalid.getByLabel("Target", { exact: true })).toHaveValue("not-a-url");
    await expect(invalid.getByRole("alert")).toContainText(/target URL/i);
    await expect(valid.getByLabel("Target", { exact: true })).toHaveValue(PROBE);
    await expect(tab).toHaveText("Monitoring (2)");
    expect(control.apiWrites).toEqual([]);
    expect(control.taskRequests).toEqual([]);
    expect(control.unexpected).toEqual([]);
  });
}
