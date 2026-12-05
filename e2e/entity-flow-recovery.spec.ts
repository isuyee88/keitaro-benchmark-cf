import { expect, test, type Locator, type Page, type Route } from "@playwright/test";

import { mockBrandingApi, mockSettingsApi, pickRelation } from "./helpers";

// #612（C05）：standalone Flow 创建/恢复的离开保护回归——
// 恢复生成的随机 UI key 不得参与脏签名：创建成功后退出、reload 后 Retry 成功后都不得误弹确认；
// 真实后续编辑（返回列表后编辑）仍受未保存保护。一次对象 / 原 UUID 幂等保持（第二次 POST 与首次同体）。

type Row = Record<string, unknown>;
const DESTINATION = "https://example.org/flow-recovery-destination";
const PROBE = "https://example.org/flow-recovery-probe";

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
  const campaign = { id: "1", name: "Recovery draft campaign", state: "inactive", archived_at: null };
  const control = {
    creates: [] as Row[],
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
    if (/\/monitoring-(tasks|events)(?:\/|$)/.test(path)) {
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
      const response = creationReply(body, 10);
      control.flows = [...control.flows, response.row];
      return json(response, 201);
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

async function openCreation(page: Page): Promise<Locator> {
  await page.goto("/flows/new");
  const editor = page.getByRole("dialog", { name: "Create Flow", exact: true });
  await expect(editor).toBeVisible();
  await editor.getByLabel("Flow name", { exact: true }).fill("Recovered Flow");
  await editor.getByLabel("Status", { exact: true }).selectOption("inactive");
  await pickRelation(editor, "Campaign", "Recovery draft campaign");
  await editor.getByRole("button", { name: "Schema", exact: true }).click();
  await editor.getByRole("radio", { name: "Direct URL", exact: true }).check();
  await editor.getByRole("textbox", { name: "Direct URL", exact: true }).fill(DESTINATION);
  // 携 Monitoring 任务（恢复载荷含 monitoring_tasks → 恢复生成随机 UI key 的场景）。
  const tab = editor.getByRole("button", { name: "Monitoring", exact: true });
  await tab.click();
  await editor.getByRole("checkbox", { name: "Monitoring", exact: true }).check();
  await editor.getByRole("button", { name: "Add task", exact: true }).click();
  const card = editor.getByTestId("monitoring-draft-0");
  await expect(card).toBeVisible();
  await card.getByLabel("Target type", { exact: true }).selectOption("url");
  await card.getByLabel("Target", { exact: true }).fill(PROBE);
  await card.getByLabel("Condition", { exact: true }).selectOption("always");
  await card.getByLabel("Action", { exact: true }).selectOption("do_nothing");
  await card.getByLabel("Interval minutes", { exact: true }).fill("7");
  await card.getByLabel("Task state", { exact: true }).selectOption("paused");
  return editor;
}

test.describe("#612 Flow 创建/恢复离开保护（随机 UI key 不参与脏签名）", () => {
  test("携 Monitoring 创建成功：退出无 confirm；返回后真实编辑仍受保护", async ({ page }) => {
    const control = await creationApi(page);
    const editor = await openCreation(page);
    // 单一 dialog handler 覆盖整条用例：创建成功阶段断言 0 次，改名 Esc 阶段恰 1 次；避免双 handler 重复 dismiss。
    const dialogs: string[] = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.message());
      void dialog.dismiss();
    });
    await editor.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Create Flow", exact: true })).toBeHidden();
    await expect(page).toHaveURL(/\/flows$/);
    expect(dialogs).toEqual([]); // 成功后不得误弹「放弃未保存」
    expect(control.creates).toHaveLength(1);
    expect(control.unexpected).toEqual([]);
    // 真实后续编辑仍保护：重开该 Flow 编辑并修改，Esc 恰一次确认并拒绝离开。
    await page.goto("/flows/10");
    const edit = page.getByRole("dialog", { name: "Flow #10", exact: true });
    await expect(edit).toBeVisible();
    await edit.getByLabel("Flow name", { exact: true }).fill("Edited after create");
    await page.keyboard.press("Escape");
    await expect.poll(() => dialogs.length).toBe(1);
    await expect(page).toHaveURL(/\/flows\/10$/); // dismiss 保持编辑
    await expect(edit.getByLabel("Flow name", { exact: true })).toHaveValue("Edited after create");
  });

  test("reload 后 Retry 原创建：成功后无 confirm，第二次 POST 与首次同体（原 UUID 幂等）", async ({ page }) => {
    const control = await creationApi(page);
    const editor = await openCreation(page);
    control.create = async (route, body) => {
      if (control.creates.length === 1) return route.abort("failed");
      await route.fulfill({ status: 201, json: creationReply(body, 10) });
    };
    await editor.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(editor.getByRole("button", { name: "Retry original creation", exact: true })).toBeEnabled();
    expect(control.creates).toHaveLength(1);
    const original = control.creates[0];
    await page.reload();
    const restored = page.getByRole("dialog", { name: "Create Flow", exact: true });
    await expect(restored.getByTestId("flow-creation-recovery")).toContainText("not confirmed");
    const seen: string[] = [];
    page.on("dialog", (dialog) => {
      seen.push(dialog.message());
      void dialog.dismiss();
    });
    await restored.getByRole("button", { name: "Retry original creation", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Create Flow", exact: true })).toBeHidden();
    await expect(page).toHaveURL(/\/flows$/);
    expect(seen).toEqual([]); // retry 成功后不得误弹
    expect(control.creates).toHaveLength(2);
    expect(control.creates[1]).toEqual(original); // 原 UUID / 同载荷幂等
  });
});

// ordinal12 P2（同 ordinal11 探针）：保存期间完成的异步 Schema 导入不得被当成已保存。
// 提交的 payload 是权重 23，HTTP 201 返回前放行 File.text 使界面变 77；
// 成功回调若用响应时 flowPayloadNowRef 作 clean，会静默丢掉 77（confirm 0 + 跳走）。
// 正确语义：已提交的 23 可 clean，之后导入的 77 仍 dirty → 离开确认 1 次并停留。
test("late schema import keeps routing draft dirty after standalone Flow creation", async ({ page }) => {
  await page.addInitScript(() => {
    const original = File.prototype.text;
    const gates = window as typeof window & { releaseLateSchemaFile?: () => void };
    File.prototype.text = async function () {
      if (this.name === "delayed-late-schema.json") {
        await new Promise<void>((resolve) => {
          gates.releaseLateSchemaFile = resolve;
        });
      }
      return original.call(this);
    };
  });
  const control = await creationApi(page);
  const editor = await openCreation(page);
  const schema = editor.getByRole("button", { name: "Schema", exact: true });
  const apply = editor.getByRole("button", { name: "Apply", exact: true });
  const importSchema = (filename: string, weight: number) => importSchemaFile(editor, filename, weight);
  await schema.click();
  await importSchema("initial-late-schema.json", 23);
  await expect(editor.getByLabel("Offer pool 1 weight")).toHaveValue("23");
  let initialReply!: () => void;
  const initialGate = new Promise<void>((resolve) => {
    initialReply = resolve;
  });
  let finishCreation!: () => void;
  const createGate = new Promise<void>((resolve) => {
    finishCreation = resolve;
  });
  control.create = async (route, body) => {
    if (control.creates.length === 1) {
      await initialGate;
      // 只作 fixture：让表单回到可编辑态（真实实体校验是 400+issues，不改业务合同）。
      return route.fulfill({ status: 422, json: { ok: false, error: "Fixture normalizes the saved draft" } });
    }
    await createGate;
    return route.fulfill({ status: 201, json: creationReply(body) });
  };
  await apply.click();
  await expect.poll(() => control.creates.length).toBe(1);
  await expect(apply).toBeDisabled();
  initialReply();
  await expect(apply).toBeEnabled();
  await importSchema("delayed-late-schema.json", 77);
  const releaseKey = "releaseLateSchemaFile";
  await expect.poll(() => page.evaluate((name) => typeof Reflect.get(window, name), releaseKey)).toBe("function");
  await apply.click();
  await expect.poll(() => control.creates.length).toBe(2);
  expect(control.creates[1].offer_pool).toEqual([{ offer_id: "offer-1", weight: 23, position: 0 }]);
  await expect(apply).toBeDisabled();
  await page.evaluate((name) => Reflect.get(window, name)(), releaseKey);
  await expect(editor.getByLabel("Offer pool 1 weight")).toHaveValue("77");
  const confirms: string[] = [];
  page.on("dialog", (dialog) => {
    confirms.push(dialog.message());
    void dialog.dismiss();
  });
  finishCreation();
  await expect
    .poll(
      () => ({ count: confirms.length, path: new URL(page.url()).pathname }),
      "Confirming the 201 must protect the weight-77 draft imported after request weight 23",
    )
    .toEqual({ count: 1, path: "/flows/new" });
  // dismiss 后仍停留且 77 草稿保留（已提交的 23 已 clean）。
  await expect(editor.getByLabel("Offer pool 1 weight")).toHaveValue("77");
  expect(control.creates).toHaveLength(2);
});

function importSchemaFile(editor: Locator, filename: string, weight: number) {
  return editor.getByLabel("Import flow JSON").setInputFiles({
    name: filename,
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        version: 2,
        entity: "flows",
        flow: {
          landing_offer_mode: "independent",
          direct_url: "",
          schema_rows: [],
          landing_pool: [],
          offer_pool: [{ offer_id: "offer-1", weight, position: 0 }],
        },
      }),
    ),
  });
}
