import { test, expect, type Locator, type Page, type Route } from "@playwright/test";
import { mockBrandingApi, mockSettingsApi, pickRelation } from "./helpers";

// Browser contract fixtures only. D1 atomicity and creation replay use server integration tests.
type Row = Record<string, unknown>;
type Entry = "standalone" | "inline";
const DESTINATION = "https://example.org/flow-monitoring-destination";
const PROBE = "https://example.org/flow-monitoring-probe";

function creationReply(body: Row, id = 10) {
  const tasks = Array.isArray(body.monitoring_tasks) ? (body.monitoring_tasks as Row[]) : [];
  return {
    ok: true,
    row: {
      ...Object.fromEntries(
        Object.entries(body).filter(([key]) => !["create_request_id", "monitoring_tasks"].includes(key)),
      ),
      id,
      schema_rows: body.rows ?? [],
      landing_pool: body.landing_pool ?? [],
      offer_pool: body.offer_pool ?? [],
      schema_revision: "created-schema-revision",
      runtime_revision: "created-runtime-revision",
    },
    monitoring_tasks: tasks.map((task, index) => ({
      ...task,
      id: id * 1000 + index + 1,
      flow_id: id,
      task_revision: `created-task-${id}-${index}`,
    })),
  };
}

async function creationApi(page: Page) {
  await mockSettingsApi(page);
  await mockBrandingApi(page);
  const campaign = { id: "1", name: "Monitoring draft campaign", state: "inactive", archived_at: null };
  const offer = {
    id: "23",
    name: "Monitoring pool Offer",
    status: "active",
    archived_at: null,
    url: "https://example.org/offer",
  };
  const control = {
    creates: [] as Row[],
    apiWrites: [] as string[],
    taskRequests: [] as string[],
    unexpected: [] as string[],
    flows: [] as Row[],
    create: null as null | ((route: Route, body: Row) => Promise<void>),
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
    if (path === "/api/rum" && method === "POST") return route.fulfill({ status: 204 });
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
    if (path === "/api/runtime/currency") return json({ ok: true, currency: "USD", rates: { USD: 1 } });
    if (path === "/api/admin/campaigns/1/click-api-token")
      return json({ ok: true, enabled: false, has_token: false, issued_at: null });
    if (path === "/api/report/group") return json({ ok: true, dims: ["flowId"], rows: [], has_more: false });
    if (path === "/api/admin/flows" && method === "POST") {
      const body = request.postDataJSON() as Row;
      control.creates.push(body);
      if (control.create) return control.create(route, body);
      const response = creationReply(body, control.flows.length + 10);
      control.flows = [...control.flows, response.row];
      return json(response, 201);
    }
    const entity =
      /^\/api\/admin\/(campaigns|flows|offers|landings|groups|sources|networks|domains)(?:\/([^/]+))?$/.exec(path);
    if (entity && method === "GET") {
      const [, name, id] = entity;
      const rows =
        name === "campaigns" ? [campaign] : name === "flows" ? control.flows : name === "offers" ? [offer] : [];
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
  const editor =
    entry === "standalone"
      ? page.getByTestId("fullpage-entity-editor")
      : page.getByRole("dialog", { name: "Create Flow", exact: true });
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

async function startSubmittedDraft(page: Page, entry: Entry) {
  const editor = await openCreation(page, entry);
  await beginTask(editor);
  await fillTask(editor.getByTestId("monitoring-draft-0"));
  await editor.getByRole("button", { name: "Notes", exact: true }).click();
  await editor.getByLabel("Notes", { exact: true }).fill(`Original ${entry} submission notes`);
  return editor;
}

async function pendingEditor(page: Page, entry: Entry) {
  if (entry === "inline") await page.getByRole("button", { name: "Create Flow", exact: true }).click();
  const editor =
    entry === "standalone"
      ? page.getByTestId("fullpage-entity-editor")
      : page.getByRole("dialog", { name: "Create Flow", exact: true });
  await expect(editor.getByTestId("flow-creation-recovery")).toContainText("not confirmed");
  await expect(editor.getByRole("button", { name: "Retry original creation", exact: true })).toBeEnabled();
  return editor;
}

for (const entry of ["standalone", "inline"] as const) {
  test(`Default Flow ${entry} preserves dormant drafts through type changes and retries the exact original creation`, async ({
    page,
  }) => {
    const control = await creationApi(page);
    const editor = await openCreation(page, entry);
    const apply = editor.getByRole("button", { name: "Apply", exact: true });
    const filters = editor.getByRole("button", { name: "Filters", exact: true });
    await editor.getByRole("button", { name: "Main", exact: true }).click();
    await editor.getByLabel("Position", { exact: true }).fill("19");
    if (entry === "standalone") await editor.getByLabel("Weight", { exact: true }).fill("37");
    await filters.click();
    await editor.getByTestId("flow-filters-add").click();
    await editor.getByLabel("Filter type 1").selectOption("parameter");
    await editor.getByLabel("Filter values 1").fill("draft, ");
    await expect(apply).toBeDisabled();
    await editor.getByRole("button", { name: "Main", exact: true }).click();
    await editor.getByRole("radio", { name: "Default", exact: true }).check();
    await expect(editor.getByRole("radio", { name: "Regular", exact: true })).not.toBeChecked();
    await expect(editor.getByRole("radio", { name: "Forced", exact: true })).not.toBeChecked();
    await expect(filters).toBeHidden();
    await expect(editor.getByLabel("Position", { exact: true })).toBeHidden();
    await expect(editor.getByLabel("Weight", { exact: true })).toBeHidden();
    await expect(editor.getByTestId("flow-filters-editor")).toHaveCount(1);
    await expect(editor.getByTestId("flow-filters-editor")).toBeHidden();
    await expect(apply).toBeEnabled();
    await editor.getByRole("radio", { name: "Forced", exact: true }).check();
    await expect(editor.getByRole("radio", { name: "Default", exact: true })).not.toBeChecked();
    await expect(editor.getByRole("radio", { name: "Regular", exact: true })).not.toBeChecked();
    await expect(editor.getByLabel("Position", { exact: true })).toHaveValue("19");
    if (entry === "standalone") await expect(editor.getByLabel("Weight", { exact: true })).toHaveValue("37");
    await expect(apply).toBeDisabled();
    await editor.getByRole("radio", { name: "Regular", exact: true }).check();
    await expect(editor.getByRole("radio", { name: "Default", exact: true })).not.toBeChecked();
    await expect(editor.getByRole("radio", { name: "Forced", exact: true })).not.toBeChecked();
    await expect(filters).toHaveText("Filters (1)");
    await filters.click();
    await expect(editor.getByLabel("Filter configuration JSON")).toHaveCount(0);
    await expect(editor.getByLabel("Filter values 1")).toHaveValue("draft, ");
    await expect(editor.getByLabel("Filter parameter 1")).toHaveValue("");
    await expect(apply).toBeDisabled();
    await editor.getByRole("button", { name: "Main", exact: true }).click();
    await editor.getByRole("radio", { name: "Default", exact: true }).check();
    control.create = async (route, body) => {
      if (control.creates.length === 1) return route.abort("failed");
      await route.fulfill({ status: 201, json: creationReply(body) });
    };
    await apply.click();
    await expect(editor.getByRole("button", { name: "Retry original creation", exact: true })).toBeEnabled();
    expect(control.creates).toHaveLength(1);
    const original = control.creates[0];
    expect(original).toMatchObject({ is_default: 1, position: 19, direct_url: DESTINATION });
    expect(JSON.parse(String(original.filters)).rows).toEqual([
      expect.objectContaining({ type: "parameter", values: ["draft"], parameter: "" }),
    ]);
    if (entry === "standalone") expect(original.weight).toBe(37);
    await page.reload();
    const restored = await pendingEditor(page, entry);
    await restored.getByRole("button", { name: "Main", exact: true }).click();
    await expect(restored.getByRole("radio", { name: "Default", exact: true })).toBeChecked();
    await expect(restored.getByRole("radio", { name: "Default", exact: true })).toBeDisabled();
    await expect(restored.getByLabel("Flow name", { exact: true })).toBeDisabled();
    await expect(restored.getByRole("button", { name: "Filters", exact: true })).toBeHidden();
    await expect(restored.getByLabel("Position", { exact: true })).toBeHidden();
    await expect(restored.getByLabel("Weight", { exact: true })).toBeHidden();
    await restored.getByRole("button", { name: "Schema", exact: true }).click();
    await expect(restored.getByRole("textbox", { name: "Direct URL", exact: true })).toHaveValue(DESTINATION);
    await restored.getByRole("button", { name: "Retry original creation", exact: true }).click();
    await expect(restored).toBeHidden();
    expect(control.creates).toHaveLength(2);
    expect(control.creates[1]).toEqual(original);
    expect(control.apiWrites).toEqual(["POST /api/admin/flows", "POST /api/admin/flows"]);
    expect(control.taskRequests).toEqual([]);
    expect(control.unexpected).toEqual([]);
    const key = `flow-creation:v2:${entry === "standalone" ? "standalone" : "inline:1"}`;
    expect(await page.evaluate((recoveryKey) => sessionStorage.getItem(recoveryKey), key)).toBeNull();
  });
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
    expect(control.creates[0]).not.toHaveProperty("rotation_panel");
    expect(control.creates[0]).not.toHaveProperty("monitoring_panel");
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
    // #612：独立新建（standalone）取消已编辑草稿会异步弹「放弃未保存」确认，确认后退出；
    // Campaign 内嵌新建的 Cancel 直接关闭并清草稿（两种入口都不得产生写请求，也不得给 inline 强行加确认）。
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    const confirmation = page.getByRole("dialog", { name: "未保存的更改", exact: true });
    if (entry === "standalone") {
      await expect(confirmation).toBeVisible();
      await expect(confirmation).toHaveCount(1);
      await confirmation.getByTestId("confirm-accept").click();
    }
    await expect(editor).toBeHidden();
    await expect(confirmation).toHaveCount(0);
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

  test(`#172 ${entry} reload after an unknown result restores and retries the original payload and UUID`, async ({
    page,
  }) => {
    const control = await creationApi(page);
    const editor = await startSubmittedDraft(page, entry);
    control.create = async (route, body) => {
      if (control.creates.length === 1) return route.abort("failed");
      await route.fulfill({ status: 201, json: creationReply(body) });
    };
    await editor.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(editor.getByRole("button", { name: "Retry original creation", exact: true })).toBeEnabled();
    expect(control.creates).toHaveLength(1);
    const original = control.creates[0];
    await page.reload();
    const restored = await pendingEditor(page, entry);
    await restored.getByRole("button", { name: "Main", exact: true }).click();
    await expect(restored.getByLabel("Flow name", { exact: true })).toHaveValue(`Monitored ${entry} Flow`);
    await expect(restored.getByLabel("Flow name", { exact: true })).toBeDisabled();
    if (entry === "inline") await expect(restored.getByRole("radio", { name: "Regular", exact: true })).toBeChecked();
    if (entry === "standalone")
      await expect(restored.getByRole("combobox", { name: "Campaign", exact: true })).toBeDisabled();
    await restored.getByRole("button", { name: "Notes", exact: true }).click();
    await expect(restored.getByLabel("Notes", { exact: true })).toHaveValue(`Original ${entry} submission notes`);
    await restored.getByRole("button", { name: "Schema", exact: true }).click();
    await expect(restored.getByRole("textbox", { name: "Direct URL", exact: true })).toHaveValue(DESTINATION);
    await restored.getByRole("button", { name: "Monitoring", exact: true }).click();
    await expect(restored.getByTestId("monitoring-draft-0").getByLabel("Target", { exact: true })).toHaveValue(PROBE);
    await restored.getByRole("button", { name: "Retry original creation", exact: true }).click();
    await expect(restored).toBeHidden();
    expect(control.creates).toHaveLength(2);
    expect(control.creates[1]).toEqual(original);
    expect(control.taskRequests).toEqual([]);
    expect(control.unexpected).toEqual([]);
    const recoveryKey = `flow-creation:v2:${entry === "standalone" ? "standalone" : "inline:1"}`;
    expect(await page.evaluate((key) => sessionStorage.getItem(key), recoveryKey)).toBeNull();
  });

  test(`#172 ${entry} a later 400 cannot unlock an unknown creation or change its retry identity`, async ({ page }) => {
    const control = await creationApi(page);
    const editor = await startSubmittedDraft(page, entry);
    control.create = async (route, body) => {
      if (control.creates.length === 1) return route.abort("failed");
      if (control.creates.length === 2)
        return route.fulfill({
          status: 400,
          json: { ok: false, error: "Original creation still cannot be reconciled" },
        });
      await route.fulfill({ status: 201, json: creationReply(body) });
    };
    await editor.getByRole("button", { name: "Apply", exact: true }).click();
    await editor.getByRole("button", { name: "Retry original creation", exact: true }).click();
    await expect(editor.getByTestId("flow-creation-recovery").getByRole("alert")).toContainText(
      "still cannot be reconciled",
    );
    await editor.getByRole("button", { name: "Main", exact: true }).click();
    await expect(editor.getByLabel("Flow name", { exact: true })).toBeDisabled();
    await expect(editor.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
    await editor.getByRole("button", { name: "Retry original creation", exact: true }).click();
    await expect(editor).toBeHidden();
    expect(control.creates).toHaveLength(3);
    expect(control.creates[1]).toEqual(control.creates[0]);
    expect(control.creates[2]).toEqual(control.creates[0]);
    expect(control.taskRequests).toEqual([]);
    expect(control.unexpected).toEqual([]);
  });

  test(`#172 ${entry} a first confirmed uncommitted 409 permits correction and a fresh creation UUID`, async ({
    page,
  }) => {
    const control = await creationApi(page);
    const editor = await startSubmittedDraft(page, entry);
    control.create = async (route, body) => {
      if (control.creates.length === 1)
        return route.fulfill({
          status: 409,
          json: { ok: false, code: "flow_create_not_committed", error: "Target changed before commit" },
        });
      await route.fulfill({ status: 201, json: creationReply(body) });
    };
    await editor.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(editor.getByTestId("flow-creation-recovery").getByRole("alert")).toContainText(
      "Target changed before commit",
    );
    await expect(editor.getByRole("button", { name: "Retry original creation", exact: true })).toHaveCount(0);
    await editor.getByRole("button", { name: "Main", exact: true }).click();
    await expect(editor.getByLabel("Flow name", { exact: true })).toBeEnabled();
    if (entry === "inline")
      await expect.soft(editor.getByRole("radio", { name: "Regular", exact: true })).toBeChecked();
    await editor.getByLabel("Flow name", { exact: true }).fill("Corrected new creation");
    await editor.getByRole("button", { name: "Monitoring", exact: true }).click();
    await editor
      .getByTestId("monitoring-draft-0")
      .getByLabel("Target", { exact: true })
      .fill("https://example.org/corrected-probe");
    await editor.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(editor).toBeHidden();
    expect(control.creates).toHaveLength(2);
    expect(control.creates[1].create_request_id).not.toBe(control.creates[0].create_request_id);
    expect(control.creates[1].name).toBe("Corrected new creation");
    if (entry === "inline")
      expect(control.creates[1]).toMatchObject({ is_default: 0, position: 0, collect_clicks: 1, monitoring: 1 });
    expect(control.creates[1].monitoring_tasks).toMatchObject([
      { target_value: "https://example.org/corrected-probe" },
    ]);
    expect(control.taskRequests).toEqual([]);
    expect(control.unexpected).toEqual([]);
  });

  test(`#172 ${entry} unavailable storage blocks creation before any HTTP write`, async ({ page }) => {
    const control = await creationApi(page);
    const editor = await startSubmittedDraft(page, entry);
    await page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException("No space", "QuotaExceededError");
      };
    });
    await editor.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(editor.getByTestId("flow-creation-recovery").getByRole("alert")).toContainText(
      "No new request was sent",
    );
    await editor.getByRole("button", { name: "Main", exact: true }).click();
    await expect(editor.getByLabel("Flow name", { exact: true })).toBeEnabled();
    expect(control.creates).toEqual([]);
    expect(control.apiWrites).toEqual([]);
    expect(control.taskRequests).toEqual([]);
    expect(control.unexpected).toEqual([]);
  });

  test(`#172 ${entry} a corrupt recovery record blocks new creation without discarding the record`, async ({
    page,
  }) => {
    const control = await creationApi(page);
    const recoveryKey = `flow-creation:v2:${entry === "standalone" ? "standalone" : "inline:1"}`;
    await page.addInitScript((key) => {
      sessionStorage.setItem(key, "{broken");
    }, recoveryKey);
    await page.goto(entry === "standalone" ? "/flows/new" : "/campaigns/1");
    if (entry === "inline") await page.getByRole("button", { name: "Create Flow", exact: true }).click();
    const editor =
      entry === "standalone"
        ? page.getByTestId("fullpage-entity-editor")
        : page.getByRole("dialog", { name: "Create Flow", exact: true });
    await expect(editor.getByTestId("flow-creation-recovery").getByRole("alert")).toContainText(
      "could not be restored",
    );
    await expect(editor.getByLabel("Flow name", { exact: true })).toBeDisabled();
    await expect(editor.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
    expect(await page.evaluate((key) => sessionStorage.getItem(key), recoveryKey)).toBe("{broken");
    expect(control.creates).toEqual([]);
    expect(control.apiWrites).toEqual([]);
    expect(control.taskRequests).toEqual([]);
    expect(control.unexpected).toEqual([]);
  });
}

test("#172 standalone and inline creation recoveries remain isolated for the same Campaign", async ({ page }) => {
  const control = await creationApi(page);
  control.create = async (route, body) => {
    if (control.creates.length <= 2) return route.abort("failed");
    await route.fulfill({ status: 201, json: creationReply(body, control.creates.length + 10) });
  };
  const standalone = await startSubmittedDraft(page, "standalone");
  await standalone.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(standalone.getByRole("button", { name: "Retry original creation", exact: true })).toBeEnabled();
  const inline = await startSubmittedDraft(page, "inline");
  await expect(inline.getByTestId("flow-creation-recovery")).not.toContainText("not confirmed");
  await inline.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(inline.getByRole("button", { name: "Retry original creation", exact: true })).toBeEnabled();
  expect(control.creates).toHaveLength(2);
  const originalStandalone = control.creates[0];
  const originalInline = control.creates[1];
  expect(originalStandalone.create_request_id).not.toBe(originalInline.create_request_id);
  await page.goto("/flows/new");
  const restoredStandalone = await pendingEditor(page, "standalone");
  await restoredStandalone.getByRole("button", { name: "Retry original creation", exact: true }).click();
  await expect(restoredStandalone).toBeHidden();
  expect(control.creates[2]).toEqual(originalStandalone);
  await page.goto("/campaigns/1");
  const restoredInline = await pendingEditor(page, "inline");
  await restoredInline.getByRole("button", { name: "Retry original creation", exact: true }).click();
  await expect(restoredInline).toBeHidden();
  expect(control.creates[3]).toEqual(originalInline);
  expect(control.creates).toHaveLength(4);
  expect(control.taskRequests).toEqual([]);
  expect(control.unexpected).toEqual([]);
});

test("#172 inline independent pools survive a confirmed uncommitted 409 and corrected creation", async ({ page }) => {
  const control = await creationApi(page);
  const editor = await startSubmittedDraft(page, "inline");
  await editor.getByRole("button", { name: "Schema", exact: true }).click();
  await editor.getByRole("radio", { name: "Landing pages & offers", exact: true }).check();
  await editor.getByLabel("Landing and Offer allocation", { exact: true }).selectOption("independent");
  await editor.getByRole("button", { name: "Add Offer to pool", exact: true }).click();
  await pickRelation(editor, "Offer pool 1 target", "Monitoring pool Offer");
  await editor.getByLabel("Offer pool 1 weight", { exact: true }).fill("37");
  control.create = async (route, body) => {
    if (control.creates.length === 1)
      return route.fulfill({
        status: 409,
        json: { ok: false, code: "flow_create_not_committed", error: "Pool target changed before commit" },
      });
    await route.fulfill({ status: 201, json: creationReply(body) });
  };
  await editor.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(editor.getByTestId("flow-creation-recovery").getByRole("alert")).toContainText(
    "Pool target changed before commit",
  );
  expect(control.creates).toHaveLength(1);
  const originalPool = [{ offer_id: "23", weight: 37, position: 0 }];
  expect(control.creates[0]).toMatchObject({
    state: "inactive",
    landing_offer_mode: "independent",
    landing_pool: [],
    offer_pool: originalPool,
  });
  await editor.getByRole("button", { name: "Main", exact: true }).click();
  await expect(editor.getByLabel("Status", { exact: true })).toHaveValue("inactive");
  await editor.getByLabel("Flow name", { exact: true }).fill("Corrected independent creation");
  await editor.getByRole("button", { name: "Schema", exact: true }).click();
  await expect(editor.getByLabel("Landing and Offer allocation", { exact: true })).toHaveValue("independent");
  await expect(editor.getByRole("combobox", { name: "Offer pool 1 target", exact: true })).toHaveValue(
    "Monitoring pool Offer",
  );
  await expect(editor.getByLabel("Offer pool 1 weight", { exact: true })).toHaveValue("37");
  await editor.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(editor).toBeHidden();
  expect(control.creates).toHaveLength(2);
  expect(control.creates[1]).toMatchObject({
    name: "Corrected independent creation",
    state: "inactive",
    landing_offer_mode: "independent",
    landing_pool: [],
    offer_pool: originalPool,
  });
  expect(control.creates[1].create_request_id).not.toBe(control.creates[0].create_request_id);
  expect(control.apiWrites).toEqual(["POST /api/admin/flows", "POST /api/admin/flows"]);
  expect(control.taskRequests).toEqual([]);
  expect(control.unexpected).toEqual([]);
});

for (const malformed of ["missing tasks", "missing a created task", "wrong task Flow"] as const) {
  test(`#172 standalone incomplete creation receipt (${malformed}) remains recoverable with the original UUID`, async ({
    page,
  }) => {
    const control = await creationApi(page);
    const editor = await startSubmittedDraft(page, "standalone");
    control.create = async (route, body) => {
      const complete = creationReply(body);
      if (control.creates.length === 1) {
        const reply =
          malformed === "missing tasks"
            ? { ok: complete.ok, row: complete.row }
            : {
                ...complete,
                monitoring_tasks:
                  malformed === "missing a created task"
                    ? []
                    : complete.monitoring_tasks.map((task) => ({ ...task, flow_id: 999 })),
              };
        return route.fulfill({ status: 201, json: reply });
      }
      await route.fulfill({ status: 201, json: complete });
    };
    await editor.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(editor.getByTestId("flow-creation-recovery")).toContainText("not confirmed");
    await expect(editor.getByRole("button", { name: "Retry original creation", exact: true })).toBeEnabled();
    await editor.getByRole("button", { name: "Main", exact: true }).click();
    await expect(editor.getByLabel("Flow name", { exact: true })).toBeDisabled();
    await expect(editor.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
    expect(control.creates).toHaveLength(1);
    await editor.getByRole("button", { name: "Retry original creation", exact: true }).click();
    await expect(editor).toBeHidden();
    expect(control.creates).toHaveLength(2);
    expect(control.creates[1]).toEqual(control.creates[0]);
    expect(control.taskRequests).toEqual([]);
    expect(control.unexpected).toEqual([]);
    expect(await page.evaluate(() => sessionStorage.getItem("flow-creation:v2:standalone"))).toBeNull();
  });
}
