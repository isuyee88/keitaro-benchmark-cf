import { test, expect, type Page } from "@playwright/test";
import { mockSettingsApi } from "./helpers";
import { mockEditorApi } from "./entity-editor-helpers";

// #1549 follow-up：Flow 监控面板已双语化，本 spec 的断言沿用英文文案，固定 en-US。
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
});

// Browser fixtures only; the real D1/action/lease contract is covered by server integration tests.
async function monitoringApi(page: Page) {
  await mockSettingsApi(page);
  const control = { writes: [] as Record<string, unknown>[], tasks: [] as Record<string, unknown>[], ran: false };
  const fixture = {
    id: 1,
    flow_id: 1,
    target_type: "url",
    target_value: "https://probe.example/",
    condition_type: "always",
    condition_value: null,
    action_type: "disable_flow",
    action_value: null,
    alternative_urls: "",
    scan_page: 0,
    interval_minutes: 15,
    state: "active",
    task_revision: "task-current",
    last_result: null,
    last_run_at: null,
  };
  await page.route("**/api/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/admin/notifications")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
      });
    const request = route.request();
    const url = new URL(request.url());
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (url.pathname.includes("settings")) return route.fallback();
    if (url.pathname === "/api/admin/auth/me") return json({ ok: true, sub: "admin", exp: 9999999999 });
    if (url.pathname === "/api/admin/flows/1")
      return json({
        ok: true,
        row: {
          id: "1",
          name: "Monitoring fixture",
          campaign_id: "1",
          state: "active",
          monitoring: 1,
          direct_url: "https://old.example/",
          landing_offer_mode: "paired",
          schema_revision: "schema-current",
          runtime_revision: "edit-current",
          schema_rows: [],
          landing_pool: [],
          offer_pool: [],
        },
      });
    if (url.pathname === "/api/admin/flows/1/monitoring-events")
      return json({
        ok: true,
        total: control.ran ? 1 : 0,
        events: control.ran
          ? [
              {
                id: "event-1",
                task_id: 1,
                source: "manual",
                started_at: "2026-11-10T01:00:00Z",
                completed_at: "2026-11-10T01:00:01Z",
                condition_outcome: "met",
                cause: "always",
                action_state: "unavailable",
                action_applied: 0,
                action_reason: "av-provider-unavailable",
              },
            ]
          : [],
      });
    if (/\/monitoring-tasks\/1\/run$/.test(url.pathname)) {
      control.ran = true;
      return json({
        ok: true,
        run: {
          outcome: "met",
          cause: "always",
          actionApplied: false,
          actionState: "unavailable",
          actionReason: "av-provider-unavailable",
        },
        task: fixture,
      });
    }
    if (/\/monitoring-tasks(?:\/1)?$/.test(url.pathname)) {
      if (["POST", "PUT"].includes(request.method())) {
        const body = request.postDataJSON() as Record<string, unknown>;
        control.writes.push(body);
        control.tasks = [{ ...fixture, ...body, task_revision: "task-next" }];
        return json({ ok: true, task: control.tasks[0] }, request.method() === "POST" ? 201 : 200);
      }
      return json({ ok: true, tasks: control.tasks });
    }
    return json({ ok: true, rows: [], total: 0, limit: 100, offset: 0, templates: {}, logo: null, favicon: null });
  });
  return { control, fixture };
}

test("standalone Monitoring stays unavailable until Flow details load successfully", async ({ page }) => {
  await monitoringApi(page);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/admin/flows/1", async (route) => {
    await pending;
    return route.fulfill({ status: 503, json: { ok: false, error: "Flow detail unavailable" } });
  });
  try {
    await page.goto("/flows/1");
    const editor = page.getByTestId("fullpage-entity-editor");
    await editor.getByRole("button", { name: "Monitoring", exact: true }).click();
    await expect(editor.getByTestId("flow-monitoring-panel")).toHaveCount(0);
    release();
    await expect(editor.getByRole("alert")).toContainText("Flow detail unavailable");
    await expect(editor.getByTestId("flow-monitoring-panel")).toHaveCount(0);
    await expect(editor.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  } finally {
    release();
  }
});

test("standalone Flow save keeps an invalid independent monitoring draft", async ({ page }) => {
  const { control } = await monitoringApi(page);
  const writes: Record<string, unknown>[] = [];
  await page.route("**/api/admin/flows/1", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    writes.push(body);
    return route.fulfill({ json: { ok: true, row: { ...body, id: "1" } } });
  });
  await page.goto("/flows/1");
  const editor = page.getByTestId("fullpage-entity-editor");
  const monitoring = editor.getByRole("button", { name: "Monitoring", exact: true });
  await monitoring.click();
  await editor.getByTestId("monitoring-add").click();
  await editor.getByLabel("Interval minutes", { exact: true }).fill("0");
  await editor.getByRole("button", { name: "Main", exact: true }).click();
  await editor.getByLabel("Flow name", { exact: true }).fill("Renamed independently");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ name: "Renamed independently" });
  expect(control.writes).toEqual([]);
  await monitoring.click();
  await expect(editor.getByLabel("Interval minutes", { exact: true })).toHaveValue("0");
});

test("standalone Flow Bot UA patterns survive save and reopen", async ({ page }) => {
  const fixture = await mockEditorApi(page, {
    flows: [
      {
        id: "1",
        name: "Bot UA fixture",
        state: "active",
        flow_type: "regular",
        campaign_id: "1",
        direct_url: "https://offer.example/",
        schema_rows: [],
      },
    ],
    campaigns: [{ id: "1", name: "Campaign", state: "active" }],
  });
  await page.goto("/flows/1");
  const editor = page.getByTestId("fullpage-entity-editor");
  await editor.getByRole("button", { name: "Filters", exact: true }).click();
  await editor.getByTestId("add-bot-ua-pattern").click();
  await editor.getByTestId("bot-ua-pattern-0").fill("^ExampleBot");
  await editor.getByTestId("bot-ua-comment-0").fill("Reporting rule");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => fixture.saveRequests.length).toBe(1);
  const body = fixture.saveRequests[0].body as Record<string, unknown>;
  expect(JSON.parse(String(body.custom_bot_ua_patterns))).toEqual([
    { pattern: "^ExampleBot", enabled: true, comment: "Reporting rule" },
  ]);
  await page.reload();
  await editor.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(editor.getByTestId("bot-ua-pattern-0")).toHaveValue("^ExampleBot");
  await expect(editor.getByTestId("bot-ua-comment-0")).toHaveValue("Reporting rule");
});

test("#172 Monitoring creates complete settings and edits with the loaded task revision", async ({ page }) => {
  const { control } = await monitoringApi(page);
  await page.goto("/flows/1");
  await page.getByRole("button", { name: "Monitoring", exact: true }).click();
  await page.getByTestId("monitoring-add").click();
  await page.getByLabel("Target", { exact: true }).fill("https://probe.example/");
  await page.getByLabel("Condition", { exact: true }).selectOption("not_respond");
  await page.getByLabel("Action", { exact: true }).selectOption("replace_direct_url");
  await page.getByLabel("Action value", { exact: true }).fill("https://replacement.example/");
  await page.getByLabel("Alternative URLs", { exact: true }).fill("https://backup.example/");
  await page.getByLabel("Condition", { exact: true }).selectOption("av_detected");
  await page.getByLabel("Scan page", { exact: true }).check();
  await page.getByLabel("Condition", { exact: true }).selectOption("not_respond");
  await page.getByTestId("monitoring-save").click();
  await expect.poll(() => control.writes.length).toBe(1);
  expect(control.writes[0]).toMatchObject({
    condition_type: "not_respond",
    alternative_urls: "https://backup.example/",
    scan_page: 1,
  });
  expect(control.writes[0]).not.toHaveProperty("task_revision");
  await page.getByTestId("monitoring-edit-1").click();
  await expect(page.getByLabel("Alternative URLs", { exact: true })).toHaveValue("https://backup.example/");
  await page.getByLabel("Task state", { exact: true }).selectOption("paused");
  await page.getByTestId("monitoring-save").click();
  await expect.poll(() => control.writes.length).toBe(2);
  expect(control.writes[1]).toMatchObject({ task_revision: "task-next", state: "paused" });
});

test("#299 Monitoring counts paused tasks and changes totals only after successful mutations and refetch", async ({
  page,
}) => {
  const { fixture } = await monitoringApi(page);
  let tasks = [fixture, { ...fixture, id: 2, state: "paused" }];
  let reads = 0;
  let failCreate = true;
  let failDelete = true;
  await page.route("**/api/admin/flows/1/monitoring-tasks**", async (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      if (failCreate)
        return route.fulfill({ status: 503, json: { ok: false, error: "Task creation temporarily unavailable" } });
      const task = { ...fixture, ...request.postDataJSON(), id: 3 };
      tasks = [...tasks, task];
      return route.fulfill({ status: 201, json: { ok: true, task } });
    }
    if (request.method() === "DELETE") {
      if (failDelete)
        return route.fulfill({ status: 503, json: { ok: false, error: "Task deletion temporarily unavailable" } });
      tasks = tasks.filter((task) => task.id !== 3);
      return route.fulfill({ json: { ok: true } });
    }
    reads++;
    return route.fulfill({ json: { ok: true, tasks } });
  });
  await page.goto("/flows/1");
  const monitoring = page.getByRole("button", { name: "Monitoring", exact: true });
  await expect(monitoring).toHaveText("Monitoring (2)");
  await expect(monitoring).toHaveAccessibleDescription("2 monitoring tasks");
  await monitoring.click();
  await expect(page.getByTestId("monitoring-task-2")).toContainText("Paused");
  await page.getByTestId("monitoring-add").click();
  await page.getByLabel("Target", { exact: true }).fill("https://third.example/");
  await page.getByTestId("monitoring-save").click();
  await expect(page.getByTestId("flow-monitoring-panel").getByRole("alert")).toContainText(
    "Task creation temporarily unavailable",
  );
  await expect(monitoring).toHaveText("Monitoring (2)");
  await expect(monitoring).toHaveAccessibleDescription("2 monitoring tasks");
  expect(reads).toBe(1);
  failCreate = false;
  await page.getByTestId("monitoring-save").click();
  await expect.poll(() => reads).toBe(2);
  await expect(page.getByTestId("monitoring-task-3")).toBeVisible();
  await expect(monitoring).toHaveText("Monitoring (3)");
  await expect(monitoring).toHaveAccessibleDescription("3 monitoring tasks");
  await page.getByTestId("monitoring-delete-3").click();
  await expect(page.getByTestId("flow-monitoring-panel").getByRole("alert")).toContainText(
    "Task deletion temporarily unavailable",
  );
  await expect(monitoring).toHaveText("Monitoring (3)");
  expect(reads).toBe(2);
  failDelete = false;
  await page.getByTestId("monitoring-delete-3").click();
  await expect.poll(() => reads).toBe(3);
  await expect(page.getByTestId("monitoring-task-3")).toHaveCount(0);
  await expect(monitoring).toHaveText("Monitoring (2)");
  await expect(monitoring).toHaveAccessibleDescription("2 monitoring tasks");
});

test("#299 Monitoring task loading and errors expose unknown totals instead of zero and recover on retry", async ({
  page,
}) => {
  await monitoringApi(page);
  let release: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let fail = true;
  await page.route("**/api/admin/flows/1/monitoring-tasks", async (route) => {
    await pending;
    return route.fulfill(
      fail
        ? { status: 503, json: { ok: false, error: "Tasks temporarily unavailable" } }
        : { json: { ok: true, tasks: [] } },
    );
  });
  try {
    await page.goto("/flows/1");
    const monitoring = page.getByRole("button", { name: "Monitoring", exact: true });
    await expect(monitoring).toHaveText("Monitoring (…)");
    await expect(monitoring).toHaveAccessibleDescription("Monitoring task count loading");
    await monitoring.click();
    await expect(page.getByTestId("flow-monitoring-panel")).toContainText("Loading monitoring tasks");
    release!();
    await expect(monitoring).toHaveText("Monitoring (?)");
    await expect(monitoring).toHaveAccessibleDescription("Monitoring task count unavailable");
    await expect(page.getByTestId("flow-monitoring-panel").getByRole("alert")).toContainText(
      "Tasks temporarily unavailable",
    );
    fail = false;
    await page.getByRole("button", { name: "Retry tasks", exact: true }).click();
    await expect(monitoring).toHaveText("Monitoring (0)");
    await expect(monitoring).toHaveAccessibleDescription("0 monitoring tasks");
  } finally {
    release!();
  }
});

test("#299 malformed Monitoring task responses stay unavailable and recover without losing the editor", async ({
  page,
}) => {
  await monitoringApi(page);
  let payload: unknown = { tasks: "invalid" };
  await page.route("**/api/admin/flows/1/monitoring-tasks", (route) => route.fulfill({ json: payload }));
  for (const malformed of [{ tasks: "invalid" }, {}, { tasks: null }, { tasks: [null] }]) {
    payload = malformed;
    await page.goto("/flows/1");
    const monitoring = page.getByRole("button", { name: "Monitoring", exact: true });
    await expect(monitoring).toHaveText("Monitoring (?)");
    await monitoring.click();
    await expect(page.getByTestId("flow-monitoring-panel").getByRole("alert")).toContainText(
      "Invalid monitoring tasks response",
    );
    await expect(page.getByTestId("flow-monitoring-empty")).toHaveCount(0);
    payload = { tasks: [] };
    await page.getByRole("button", { name: "Retry tasks", exact: true }).click();
    await expect(monitoring).toHaveText("Monitoring (0)");
    await expect(page.getByTestId("flow-monitoring-empty")).toBeVisible();
  }
});

test("#172 Monitoring distinguishes matched conditions from unapplied actions and shows history", async ({ page }) => {
  const { control, fixture } = await monitoringApi(page);
  control.tasks = [fixture];
  await page.goto("/flows/1");
  await page.getByRole("button", { name: "Monitoring", exact: true }).click();
  await page.getByTestId("monitoring-run-1").click();
  // #1546：disable_flow 有副作用 → 先确认目标与动作。
  const runConfirm = page.getByRole("dialog", { name: "Run monitoring task now", exact: true });
  await expect(runConfirm).toContainText("Target: https://probe.example/");
  await expect(runConfirm).toContainText("Action: Disable flow");
  await runConfirm.getByTestId("confirm-accept").click();
  await expect(page.getByTestId("monitoring-run-feedback")).toContainText("unavailable");
  await expect(page.getByTestId("monitoring-run-feedback")).toContainText("av-provider-unavailable");
  const history = page.getByTestId("monitoring-history");
  await expect(history).toContainText("manual");
  await expect(history).toContainText("met");
  await expect(history).toContainText("unavailable");
});

test("#1546 Run now 有副作用动作先确认并展示目标/动作；取消零请求、确认后只执行一次", async ({ page }) => {
  const { control, fixture } = await monitoringApi(page);
  control.tasks = [{ ...fixture, action_type: "replace_direct_url", action_value: "https://replacement.example/" }];
  await page.goto("/flows/1");
  await page.getByRole("button", { name: "Monitoring", exact: true }).click();
  const runConfirm = page.getByRole("dialog", { name: "Run monitoring task now", exact: true });

  await page.getByTestId("monitoring-run-1").click();
  await expect(runConfirm).toBeVisible();
  await expect(runConfirm).toContainText("Target: https://probe.example/");
  await expect(runConfirm).toContainText("Action: Replace to");
  await expect(runConfirm).toContainText("change live traffic");

  // 取消：零写请求，不出现运行反馈。
  await runConfirm.getByTestId("confirm-cancel").click();
  await expect(runConfirm).toBeHidden();
  await expect.poll(() => control.ran).toBe(false);
  await expect(page.getByTestId("monitoring-run-feedback")).toHaveCount(0);

  // 确认：恰好一次运行请求并展示结果。
  await page.getByTestId("monitoring-run-1").click();
  await expect(runConfirm).toBeVisible();
  await runConfirm.getByTestId("confirm-accept").click();
  await expect.poll(() => control.ran).toBe(true);
  await expect(page.getByTestId("monitoring-run-feedback")).toBeVisible();
});

test("#172 Do nothing clears a previous action URL and records its check without changing the Flow", async ({
  page,
}) => {
  const { control, fixture } = await monitoringApi(page);
  control.tasks = [{ ...fixture, action_type: "webhook", action_value: "https://hook.example/" }];
  await page.route("**/api/admin/flows/1/monitoring-tasks/1/run", async (route) => {
    control.ran = true;
    return route.fulfill({
      json: {
        ok: true,
        run: {
          outcome: "met",
          cause: "always",
          actionApplied: false,
          actionState: "not_applied",
          actionReason: "configured-do-nothing",
        },
        task: control.tasks[0],
      },
    });
  });
  await page.route("**/api/admin/flows/1/monitoring-events?**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        total: control.ran ? 1 : 0,
        events: control.ran
          ? [
              {
                id: "noop-1",
                task_id: 1,
                source: "manual",
                started_at: "2026-11-10T01:00:00Z",
                completed_at: "2026-11-10T01:00:01Z",
                condition_outcome: "met",
                cause: "always",
                action_state: "not_applied",
                action_applied: 0,
                action_reason: "configured-do-nothing",
              },
            ]
          : [],
      },
    }),
  );
  await page.goto("/flows/1");
  await page.getByRole("button", { name: "Monitoring", exact: true }).click();
  await page.getByTestId("monitoring-edit-1").click();
  await expect(page.getByLabel("Action value", { exact: true })).toHaveValue("https://hook.example/");
  await page.getByLabel("Action", { exact: true }).selectOption("do_nothing");
  await expect(page.getByLabel("Action value", { exact: true })).toHaveCount(0);
  await page.getByTestId("monitoring-save").click();
  await expect.poll(() => control.writes.length).toBe(1);
  expect(control.writes[0]).toMatchObject({
    action_type: "do_nothing",
    action_value: null,
    task_revision: "task-current",
  });
  await page.getByTestId("monitoring-edit-1").click();
  await expect(page.getByLabel("Action", { exact: true })).toHaveValue("do_nothing");
  await expect(page.getByLabel("Action value", { exact: true })).toHaveCount(0);
  // #1546：do_nothing 是纯只读检查 → Run now 直接执行，不弹确认。
  await page.getByTestId("monitoring-run-1").click();
  await expect(page.getByRole("dialog", { name: "Run monitoring task now", exact: true })).toHaveCount(0);
  const feedback = page.getByTestId("monitoring-run-feedback");
  await expect(feedback).toContainText("Condition: met");
  await expect(feedback).toContainText("Action: not_applied");
  await expect(feedback).toContainText("configured-do-nothing");
  await expect(page.getByTestId("monitoring-history")).toContainText("configured-do-nothing");
  await expect(page.getByTestId("monitoring-flow-changed")).toHaveCount(0);
});

test("#172 Monitoring exposes rotator and antivirus capability without hiding provider requirements", async ({
  page,
}) => {
  await monitoringApi(page);
  await page.goto("/flows/1");
  await page.getByRole("button", { name: "Monitoring", exact: true }).click();
  await page.getByTestId("monitoring-add").click();
  await page.getByLabel("Condition", { exact: true }).selectOption("av_detected");
  await expect(page.getByTestId("monitoring-av-capability")).toContainText("provider");
  await page.getByLabel("Action", { exact: true }).selectOption("grab_from_page");
  await expect(page.getByLabel("Action value", { exact: true })).toBeVisible();
});

test("#172 Scan page applies only to antivirus and preserves other condition and rotator drafts", async ({ page }) => {
  await monitoringApi(page);
  await page.goto("/flows/1");
  await page.getByRole("button", { name: "Monitoring", exact: true }).click();
  await page.getByTestId("monitoring-add").click();
  const condition = page.getByLabel("Condition", { exact: true });
  const scan = page.getByLabel("Scan page", { exact: true });
  await expect(scan).toHaveCount(0);
  await condition.selectOption("contains");
  await page.getByLabel("Condition value", { exact: true }).fill("content marker");
  await page.getByLabel("Action", { exact: true }).selectOption("grab_from_page");
  await page.getByLabel("Action value", { exact: true }).fill("https://rotator.example/current");
  await expect(scan).toHaveCount(0);
  await condition.selectOption("av_detected");
  await scan.check();
  await expect(page.getByTestId("monitoring-av-capability")).toContainText("no antivirus scan is performed");
  await condition.selectOption("contains");
  await expect(scan).toHaveCount(0);
  await expect(page.getByLabel("Condition value", { exact: true })).toHaveValue("content marker");
  await expect(page.getByLabel("Action", { exact: true })).toHaveValue("grab_from_page");
  await expect(page.getByLabel("Action value", { exact: true })).toHaveValue("https://rotator.example/current");
  await condition.selectOption("av_detected");
  await expect(scan).toBeChecked();
});

test("#172 Monitoring history uses stable pages of twenty events", async ({ page }) => {
  await monitoringApi(page);
  const requests: string[] = [];
  await page.route("**/api/admin/flows/1/monitoring-events?**", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    requests.push(query.toString());
    const offset = Number(query.get("offset"));
    return route.fulfill({
      json: {
        ok: true,
        total: 21,
        limit: 20,
        offset,
        events: Array.from({ length: offset ? 1 : 20 }, (_, index) => ({
          id: `event-${offset + index + 1}`,
          task_id: offset + index + 1,
          source: "cron",
          started_at: "2026-11-10T01:00:00Z",
          completed_at: "2026-11-10T01:00:01Z",
          condition_outcome: "not_met",
          cause: "healthy",
          action_state: "not_applied",
          action_applied: 0,
        })),
      },
    });
  });
  await page.goto("/flows/1");
  await page.getByRole("button", { name: "Monitoring", exact: true }).click();
  const history = page.getByTestId("monitoring-history");
  const taskRow = (id: number) =>
    history.getByRole("row").filter({ has: page.getByRole("cell", { name: `#${id} · cron`, exact: true }) });
  await expect(taskRow(1)).toBeVisible();
  await expect(taskRow(20)).toBeVisible();
  await expect(history.locator("tbody tr")).toHaveCount(20);
  await expect(history.getByRole("button", { name: "Previous history page" })).toBeDisabled();
  await history.getByRole("button", { name: "Next history page" }).click();
  await expect(taskRow(21)).toBeVisible();
  await expect(taskRow(1)).toHaveCount(0);
  await expect(history.locator("tbody tr")).toHaveCount(1);
  await expect(history.getByRole("button", { name: "Next history page" })).toBeDisabled();
  await history.getByRole("button", { name: "Previous history page" }).click();
  await expect(taskRow(1)).toBeVisible();
  await expect(history.locator("tbody tr")).toHaveCount(20);
  expect(requests).toContain("limit=20&offset=0");
  expect(requests).toContain("limit=20&offset=20");
});

test("#172 Monitoring history reports loading and errors and can retry", async ({ page }) => {
  await monitoringApi(page);
  let release: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let fail = true;
  await page.route("**/api/admin/flows/1/monitoring-events?**", async (route) => {
    await pending;
    return route.fulfill(
      fail
        ? { status: 503, json: { ok: false, error: "History temporarily unavailable" } }
        : { json: { ok: true, total: 0, events: [] } },
    );
  });
  await page.goto("/flows/1");
  await page.getByRole("button", { name: "Monitoring", exact: true }).click();
  const history = page.getByTestId("monitoring-history");
  await expect(history).toContainText("Loading monitoring history");
  release!();
  await expect(history.getByRole("alert")).toContainText("History temporarily unavailable");
  fail = false;
  await history.getByRole("button", { name: "Retry history" }).click();
  await expect(history).toContainText("No monitoring runs yet.");
});

test("#172 Monitoring reports pending actions and incomplete history recording", async ({ page }) => {
  const { control, fixture } = await monitoringApi(page);
  control.tasks = [fixture];
  await page.route("**/api/admin/flows/1/monitoring-tasks/1/run", (route) =>
    route.fulfill({
      json: {
        ok: true,
        run: {
          outcome: "met",
          cause: "always",
          actionApplied: true,
          actionState: "applied",
          actionReason: "cache-publication-pending",
          recordingState: "unavailable",
        },
        task: fixture,
      },
    }),
  );
  await page.goto("/flows/1");
  await page.getByRole("button", { name: "Monitoring", exact: true }).click();
  await page.getByTestId("monitoring-run-1").click();
  await page
    .getByRole("dialog", { name: "Run monitoring task now", exact: true })
    .getByTestId("confirm-accept")
    .click();
  const feedback = page.getByTestId("monitoring-run-feedback");
  await expect(feedback).toContainText("Condition: met");
  await expect(feedback).toContainText("Action: applied");
  await expect(feedback).toContainText("cache-publication-pending");
  await expect(feedback).toContainText("History recording is unavailable");
});

test("#172 Monitoring actions keep unsaved Flow drafts until an explicit reload", async ({ page }) => {
  const { control, fixture } = await monitoringApi(page);
  control.tasks = [fixture];
  let reads = 0;
  await page.route("**/api/admin/flows/1", (route) => {
    reads++;
    return route.fulfill({
      json: {
        ok: true,
        row: {
          id: "1",
          name: reads > 1 ? "Latest server Flow" : "Monitoring fixture",
          campaign_id: "1",
          state: "active",
          monitoring: 1,
          direct_url: "https://old.example/",
          landing_offer_mode: "paired",
          schema_revision: "schema-current",
          runtime_revision: reads > 1 ? "edit-next" : "edit-current",
          schema_rows: [],
          landing_pool: [],
          offer_pool: [],
        },
      },
    });
  });
  await page.route("**/api/admin/flows/1/monitoring-tasks/1/run", (route) =>
    route.fulfill({
      json: {
        ok: true,
        run: { outcome: "met", cause: "always", actionApplied: true, actionState: "applied" },
        task: fixture,
      },
    }),
  );
  await page.goto("/flows/1");
  await page.getByLabel("Flow name", { exact: true }).fill("My unsaved Flow draft");
  await page.getByRole("button", { name: "Monitoring", exact: true }).click();
  await page.getByTestId("monitoring-run-1").click();
  await page
    .getByRole("dialog", { name: "Run monitoring task now", exact: true })
    .getByTestId("confirm-accept")
    .click();
  await expect(page.getByTestId("monitoring-flow-changed")).toContainText("draft");
  await expect.poll(() => reads).toBeGreaterThan(1);
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Main", exact: true }).click();
  await expect(page.getByLabel("Flow name", { exact: true })).toHaveValue("My unsaved Flow draft");
  await page.getByRole("button", { name: "Monitoring", exact: true }).click();
  await page.getByRole("button", { name: "Reload latest Flow", exact: true }).click();
  await page.getByRole("button", { name: "Main", exact: true }).click();
  await expect(page.getByLabel("Flow name", { exact: true })).toHaveValue("Latest server Flow");
});
