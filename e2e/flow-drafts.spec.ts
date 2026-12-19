import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { mockSettingsApi, pickRelation } from "./helpers";

// UI contract fixtures only; real D1/CAS behavior is covered by backend integration tests.
// #1540/F-TEST-01：编辑保存后停留当前整页编辑器（#1148 E3），且当前 Tab 在 ?tab= 中——URL 断言随之更新。
type Row = Record<string, unknown>;
async function draftApi(page: Page, independent = false) {
  const store: Record<string, Row[]> = {
    campaigns: [{ id: "c1", name: "Draft campaign", state: "inactive" }],
    flows: [
      {
        id: "f1",
        name: "Schema draft",
        campaign_id: "c1",
        state: "inactive",
        schema_revision: "current-revision",
        // 真实 GET /flows/:id 带 campaign_count；缺失会让编辑器弹出「无法确认共享影响」确认框，
        // 后续 Save 只关弹窗不发 PUT（#1540 F-FORM-01 复核时发现并补齐 fixture）。
        campaign_count: 1,
        landing_offer_mode: independent ? "independent" : "paired",
        schema_rows: independent ? [] : [{ landing_id: "l1", offer_id: "o1", weight: 100, position: 0 }],
        landing_pool: independent ? [{ landing_id: "l1", weight: 35, position: 1 }] : [],
        offer_pool: independent ? [{ offer_id: "o1", weight: 65, position: 0 }] : [],
      },
    ],
    offers: [
      { id: "o1", name: "Offer one", status: "active" },
      { id: "o2", name: "Offer two", status: "active" },
    ],
    landings: [{ id: "l1", name: "Landing one", status: "active" }],
    groups: [],
    sources: [],
    networks: [],
    domains: [],
  };
  const writes: Row[] = [];
  const control: { conflict: boolean; postGate?: Promise<void>; postStarted?: () => void } = { conflict: false };
  await mockSettingsApi(page);
  await page.route("**/api/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/admin/notifications")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
      });
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = (status: number, body: unknown) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/admin/auth/me")
      return json(200, { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 });
    if (path.includes("monitoring-tasks")) return json(200, { ok: true, tasks: [] });
    const match =
      /^\/api\/admin\/(campaigns|flows|offers|landings|groups|sources|networks|domains)(?:\/([^/]+))?$/.exec(path);
    if (!match) return json(200, { ok: true, rows: [], templates: {}, logo: null, favicon: null });
    const [, entity, id] = match;
    if (req.method() === "POST") {
      const body = req.postDataJSON() as Row;
      writes.push(body);
      control.postStarted?.();
      if (control.postGate) await control.postGate;
      const row = { ...body, id: "2", schema_rows: body.rows, schema_revision: "created-revision" };
      store[entity].push(row);
      return json(201, { ok: true, row, monitoring_tasks: [] });
    }
    const row = store[entity].find((entry) => entry.id === id);
    if (req.method() === "PUT") {
      const body = req.postDataJSON() as Row;
      writes.push(body);
      if (control.conflict)
        return json(409, { ok: false, error: "schema_revision conflict: reload the latest Flow before saving" });
      Object.assign(row!, body, { schema_rows: body.rows, schema_revision: "next-revision" });
      return json(200, { ok: true, row });
    }
    return id
      ? json(200, { ok: true, row })
      : json(200, { ok: true, rows: store[entity], total: store[entity].length, offset: 0, limit: 200 });
  });
  return { store, writes, control };
}
async function independentEditor(page: Page) {
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await page.getByLabel("Landing and Offer allocation").selectOption("independent");
}
async function addPools(scope: Page | ReturnType<Page["getByRole"]>) {
  await scope.getByRole("button", { name: "Add Landing to pool", exact: true }).click();
  await pickRelation(scope, "Landing pool 1 target", "Landing one");
  await scope.getByLabel("Landing pool 1 weight").fill("35");
  await scope.getByRole("button", { name: "Add Offer to pool", exact: true }).click();
  await pickRelation(scope, "Offer pool 1 target", "Offer two");
  await scope.getByLabel("Offer pool 1 weight").fill("65");
}

test("#242 standalone independent draft saves and reopens both pools with CAS", async ({ page }) => {
  const { writes } = await draftApi(page);
  await page.goto("/flows/f1");
  await independentEditor(page);
  await expect(page.getByText("Landing pages require local HTML with an explicit", { exact: false })).toBeVisible();
  await expect(page.getByLabel("Offer selection").locator('option[value="after_click"]')).not.toHaveAttribute(
    "disabled",
  );
  await addPools(page);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/flows\/f1(\?[^/]*)?$/);
  expect(writes[0]).toMatchObject({
    state: "inactive",
    landing_offer_mode: "independent",
    schema_revision: "current-revision",
    rows: [],
    offer_id: null,
    landing_id: null,
    direct_url: null,
    action_type: null,
    landing_pool: [{ landing_id: "l1", weight: 35, position: 0 }],
    offer_pool: [{ offer_id: "o2", weight: 65, position: 0 }],
  });
  await page.goto("/flows/f1");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await expect(page.getByLabel("Landing and Offer allocation")).toHaveValue("independent");
  await expect(page.getByLabel("Landing pool 1 weight")).toHaveValue("35");
  await expect(page.getByLabel("Offer pool 1 target")).toHaveValue("Offer two");
  await page.getByRole("button", { name: "Main", exact: true }).click();
  await expect(page.getByLabel("Status", { exact: true }).locator('option[value="active"]')).not.toHaveAttribute(
    "disabled",
  );
});

test("independent After Click and active state save and reopen in the shared editor", async ({ page }) => {
  const { writes } = await draftApi(page, true);
  await page.goto("/flows/f1");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await page.getByLabel("Offer selection").selectOption("after_click");
  await page.getByRole("button", { name: "Main", exact: true }).click();
  await page.getByLabel("Status", { exact: true }).selectOption("active");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/flows\/f1(\?[^/]*)?$/);
  expect(writes[0]).toMatchObject({
    state: "active",
    offer_selection: "after_click",
    landing_offer_mode: "independent",
  });
  await page.goto("/flows/f1");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await expect(page.getByLabel("Offer selection")).toHaveValue("after_click");
});

test("#242 Campaign inline draft shares the pool editor, cancel never writes and Apply remains inactive", async ({
  page,
}) => {
  const { writes } = await draftApi(page);
  await page.goto("/campaigns/c1");
  const createDialog = page
    .getByRole("dialog")
    .filter({ has: page.getByRole("heading", { name: "Create Flow", exact: true }) });
  await page.getByRole("button", { name: "Create Flow", exact: true }).click();
  await createDialog.getByLabel("Flow name", { exact: true }).fill("Cancelled draft");
  await createDialog.getByRole("button", { name: "Schema", exact: true }).click();
  await createDialog.getByLabel("Landing and Offer allocation").selectOption("independent");
  await addPools(createDialog);
  await createDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  // #1540/F-MODAL-03：脏草稿关闭先确认；确认放弃后不落任何写请求。
  const discard = page.getByRole("dialog", { name: "放弃 Flow 草稿？", exact: true });
  await expect(discard).toBeVisible();
  await discard.getByTestId("confirm-accept").click();
  await expect(createDialog).toBeHidden();
  expect(writes).toHaveLength(0);
  await page.getByRole("button", { name: "Create Flow", exact: true }).click();
  await createDialog.getByLabel("Flow name", { exact: true }).fill("Inline independent");
  await createDialog.getByRole("button", { name: "Schema", exact: true }).click();
  await expect(createDialog.getByLabel("Landing and Offer allocation")).toHaveValue("paired");
  await createDialog.getByLabel("Landing and Offer allocation").selectOption("independent");
  await addPools(createDialog);
  await createDialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(createDialog).toBeHidden();
  expect(writes[0]).toMatchObject({
    campaign_id: "c1",
    state: "inactive",
    landing_offer_mode: "independent",
    rows: [],
    landing_pool: [{ landing_id: "l1", weight: 35, position: 0 }],
    offer_pool: [{ offer_id: "o2", weight: 65, position: 0 }],
  });
  expect(writes[0]).not.toHaveProperty("schema_revision");
  await page.goto("/flows/2");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await expect(page.getByLabel("Landing pool 1 weight")).toHaveValue("35");
  await expect(page.getByLabel("Offer pool 1 weight")).toHaveValue("65");
});

test.describe("#1540 F-MODAL-03 Create Flow 草稿关闭保护", () => {
  const createDialogOf = (page: Page) =>
    page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Create Flow", exact: true }) });
  const discardDialogOf = (page: Page) => page.getByRole("dialog", { name: "放弃 Flow 草稿？", exact: true });

  test("干净打开：Esc / X / Cancel / 遮罩直接关闭，不弹确认", async ({ page }) => {
    const { writes } = await draftApi(page);
    await page.goto("/campaigns/c1");
    const createDialog = createDialogOf(page);
    const open = async () => {
      await page.getByRole("button", { name: "Create Flow", exact: true }).click();
      await expect(createDialog).toBeVisible();
    };

    await open();
    await page.keyboard.press("Escape");
    await expect(createDialog).toBeHidden();

    await open();
    await createDialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(createDialog).toBeHidden();

    await open();
    await createDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(createDialog).toBeHidden();

    await open();
    await page.getByTestId("create-flow-overlay").click({ position: { x: 4, y: 4 } });
    await expect(createDialog).toBeHidden();

    await expect(discardDialogOf(page)).toHaveCount(0);
    expect(writes).toHaveLength(0);
  });

  test("脏草稿 Esc 弹确认：取消保留草稿；确认放弃关闭且零写请求", async ({ page }) => {
    const { writes } = await draftApi(page);
    await page.goto("/campaigns/c1");
    const createDialog = createDialogOf(page);
    const discard = discardDialogOf(page);
    await page.getByRole("button", { name: "Create Flow", exact: true }).click();
    await createDialog.getByLabel("Flow name", { exact: true }).fill("Draft Flow");
    await page.keyboard.press("Escape");
    await expect(discard).toBeVisible();
    await discard.getByTestId("confirm-cancel").click();
    await expect(discard).toBeHidden();
    await expect(createDialog).toBeVisible();
    await expect(createDialog.getByLabel("Flow name", { exact: true })).toHaveValue("Draft Flow");
    // 再次 Esc → 确认放弃 → 模态关闭；未 Apply，零写请求。
    await page.keyboard.press("Escape");
    await expect(discard).toBeVisible();
    await discard.getByTestId("confirm-accept").click();
    await expect(discard).toBeHidden();
    await expect(createDialog).toBeHidden();
    expect(writes).toHaveLength(0);
  });

  test("脏草稿 X / Cancel / 遮罩均走确认（取消保留草稿，确认放弃关闭）", async ({ page }) => {
    const { writes } = await draftApi(page);
    await page.goto("/campaigns/c1");
    const createDialog = createDialogOf(page);
    const discard = discardDialogOf(page);

    // X：取消确认后草稿仍在；Cancel：确认放弃后关闭。
    await page.getByRole("button", { name: "Create Flow", exact: true }).click();
    await createDialog.getByLabel("Flow name", { exact: true }).fill("Draft X");
    await createDialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(discard).toBeVisible();
    await discard.getByTestId("confirm-cancel").click();
    await expect(createDialog.getByLabel("Flow name", { exact: true })).toHaveValue("Draft X");
    await createDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(discard).toBeVisible();
    await discard.getByTestId("confirm-accept").click();
    await expect(createDialog).toBeHidden();

    // 遮罩：取消确认后保留草稿；Esc 确认放弃关闭。
    await page.getByRole("button", { name: "Create Flow", exact: true }).click();
    await createDialog.getByLabel("Flow name", { exact: true }).fill("Draft overlay");
    await page.getByTestId("create-flow-overlay").click({ position: { x: 4, y: 4 } });
    await expect(discard).toBeVisible();
    await discard.getByTestId("confirm-cancel").click();
    await expect(createDialog.getByLabel("Flow name", { exact: true })).toHaveValue("Draft overlay");
    await page.keyboard.press("Escape");
    await expect(discard).toBeVisible();
    await discard.getByTestId("confirm-accept").click();
    await expect(createDialog).toBeHidden();
    expect(writes).toHaveLength(0);
  });

  test("创建请求进行中（pending/locked）：Esc/遮罩不关闭，X/Cancel 禁用；完成后自动关闭", async ({ page }) => {
    const { writes, control } = await draftApi(page);
    let release!: () => void;
    control.postGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      control.postStarted = resolve;
    });
    await page.goto("/campaigns/c1");
    const createDialog = createDialogOf(page);
    const discard = discardDialogOf(page);
    await page.getByRole("button", { name: "Create Flow", exact: true }).click();
    await createDialog.getByLabel("Flow name", { exact: true }).fill("Pending draft");
    await createDialog.getByRole("button", { name: "Apply", exact: true }).click();
    await started;
    await expect(createDialog.getByRole("button", { name: "Close", exact: true })).toBeDisabled();
    await expect(createDialog.getByRole("button", { name: "Cancel", exact: true })).toBeDisabled();
    // 请求进行中任何关闭入口都不得关闭或弹放弃确认。
    await page.keyboard.press("Escape");
    await expect(createDialog).toBeVisible();
    await page.getByTestId("create-flow-overlay").click({ position: { x: 4, y: 4 } });
    await expect(createDialog).toBeVisible();
    await expect(discard).toHaveCount(0);
    expect(writes).toHaveLength(1);
    release();
    await expect(createDialog).toBeHidden();
    await expect.poll(() => writes.length).toBe(1);
  });
});

test("#242 stale revision feedback retains unsaved pool changes", async ({ page }) => {
  const { writes, control } = await draftApi(page, true);
  control.conflict = true;
  await page.goto("/flows/f1");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await page.getByLabel("Landing pool 1 weight").fill("17");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("schema_revision");
  await expect(page.getByLabel("Landing pool 1 weight")).toHaveValue("17");
  expect(writes).toHaveLength(1);
  expect(writes[0].schema_revision).toBe("current-revision");
  await expect(page).toHaveURL(/\/flows\/f1(\?[^/]*)?$/);
});

test("#242 incomplete schema blocks saving and explicit reload recovers complete pools", async ({ page }) => {
  const { store, writes } = await draftApi(page, true);
  let incomplete = true;
  await page.route("**/api/admin/flows/f1", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, row: { ...store.flows[0], ...(incomplete ? { offer_pool: undefined } : {}) } }),
    }),
  );
  await page.goto("/flows/f1");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  expect(writes).toHaveLength(0);
  incomplete = false;
  await expect(page.getByRole("button", { name: "Reload Flow schema", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Reload Flow schema", exact: true }).click();
  await expect(page.getByLabel("Offer pool 1 target")).toHaveValue("Offer one");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Reload Flow schema", exact: true })).toHaveCount(0);
});

test("#242 v2 import/export keeps both pools and destination CAS without source identity", async ({ page }) => {
  const { writes } = await draftApi(page);
  await page.goto("/flows/f1");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await page.getByLabel("Import flow JSON").setInputFiles({
    name: "flow.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        version: 2,
        entity: "flows",
        flow: {
          id: "source",
          schema_revision: "source-revision",
          name: "Imported draft",
          state: "inactive",
          landing_offer_mode: "independent",
          schema_rows: [],
          landing_pool: [{ id: "child", flow_id: "source", landing_id: "l1", weight: 23, position: 0 }],
          offer_pool: [{ offer_id: "o2", weight: 77, position: 1 }],
        },
      }),
    ),
  });
  await expect(page.getByLabel("Landing pool 1 weight")).toHaveValue("23");
  const download = page.waitForEvent("download");
  await page.getByLabel("Export flow JSON").click();
  const downloaded = await download;
  const output = JSON.parse(await readFile((await downloaded.path())!, "utf8"));
  expect(output.version).toBe(2);
  expect(output.flow.landing_pool).toEqual([{ landing_id: "l1", weight: 23, position: 0 }]);
  expect(output.flow.offer_pool).toEqual([{ offer_id: "o2", weight: 77, position: 1 }]);
  expect(output.flow).not.toHaveProperty("id");
  expect(output.flow).not.toHaveProperty("schema_revision");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/flows\/f1(\?[^/]*)?$/);
  expect(writes[0].schema_revision).toBe("current-revision");
  expect(writes[0]).not.toHaveProperty("id");
});

test("#242 v1 import keeps paired correlation and explicitly clears independent pools", async ({ page }) => {
  const { writes } = await draftApi(page, true);
  await page.goto("/flows/f1");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await page.getByLabel("Import flow JSON").setInputFiles({
    name: "legacy.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        version: 1,
        entity: "flows",
        flow: {
          name: "Paired legacy",
          schema_rows: [{ landing_id: "l1", offer_id: "o1", weight: 100, position: 0 }],
        },
      }),
    ),
  });
  await expect(page.getByLabel("Landing and Offer allocation")).toHaveValue("paired");
  await expect(page.getByLabel("Row 1 landing")).toHaveValue("Landing one");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/flows\/f1(\?[^/]*)?$/);
  expect(writes[0]).toMatchObject({
    landing_offer_mode: "paired",
    schema_revision: "current-revision",
    landing_pool: [],
    offer_pool: [],
    rows: [{ landing_id: "l1", offer_id: "o1", weight: 100, position: 0 }],
  });
});

test("#242 choosing Direct URL explicitly clears both independent pools", async ({ page }) => {
  const { writes } = await draftApi(page, true);
  await page.goto("/flows/f1");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await page.getByRole("radio", { name: "Direct URL", exact: true }).check();
  await page.getByTestId("flow-direct-url").fill("https://safe.example/path");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/flows\/f1(\?[^/]*)?$/);
  expect(writes[0]).toMatchObject({
    landing_offer_mode: "paired",
    landing_pool: [],
    offer_pool: [],
    rows: [],
    direct_url: "https://safe.example/path",
    action_type: null,
    offer_id: null,
    landing_id: null,
    schema_revision: "current-revision",
  });
});
