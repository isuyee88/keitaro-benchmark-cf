import { expect, test, type Page } from "@playwright/test";

import { mockSettingsApi, type SettingsMockState } from "./helpers";

// M6.4：Settings / Maintenance / Users / Integrations 主路径。
// 设置接口用有状态桩（GET 全量 + PUT 单页），断言真实发往 /api/admin/settings/:key 的载荷。

// #474/#480/#500：本 spec 以英文文案/标签断言；统一固定 en-US（zh 双语断言见各用例内显式切换）。
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
});

async function open(page: Page, path: string, overrides: Record<string, unknown> = {}): Promise<SettingsMockState> {
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  const state = await mockSettingsApi(page, overrides);
  await page.goto(path);
  return state;
}

async function save(page: Page) {
  const button = page.getByTestId("settings-save");
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
}

test("Main：默认值、脏检查与 PUT 载荷", async ({ page }) => {
  const state = await open(page, "/settings/main");
  await expect(page.getByRole("heading", { name: "Main settings", exact: true })).toBeVisible();
  await expect(page.getByTestId("settings-save")).toBeDisabled();
  await expect(page.getByLabel("URL path for landings")).toHaveValue("lander");
  await expect(page.getByLabel("Currency")).toHaveValue("USD");

  await page.getByLabel("Currency").selectOption("EUR");
  await page.getByLabel("Enable campaign autosave").check();
  await save(page);

  expect(state.saves).toHaveLength(1);
  expect(state.saves[0].key).toBe("main");
  expect(state.saves[0].value).toMatchObject({ currency: "EUR", autosave: true, landingPath: "lander" });
});

test("#499 Main：保存 → 刷新/重开与 API 读回一致（round-trip）", async ({ page }) => {
  const state = await open(page, "/settings/main");
  await expect(page.getByTestId("settings-save")).toBeDisabled();
  await page.getByLabel("Currency").selectOption("JPY");
  await page.getByLabel("S2S postback timeout").fill("30");
  await save(page);
  expect(state.saves).toHaveLength(1);

  // 刷新：mock 有状态（PUT 已并入 GET 数据源），表单重开即读回已保存值。
  await page.reload();
  await expect(page.getByLabel("Currency")).toHaveValue("JPY");
  await expect(page.getByLabel("S2S postback timeout")).toHaveValue("30");
  expect(state.data.settings.main.currency).toBe("JPY");
  expect(state.data.settings.main.s2sTimeoutSeconds).toBe(30);

  // 重开（离开再回来）：仍是保存后的值；无新 PUT。
  await page.goto("/settings/system");
  await expect(page.getByLabel("Archive retention")).toBeVisible();
  await page.goto("/settings/main");
  await expect(page.getByLabel("Currency")).toHaveValue("JPY");
  await expect(page.getByLabel("S2S postback timeout")).toHaveValue("30");
  expect(state.saves).toHaveLength(1);
});

test("#1546 设置表单未保存离开保护：切换子页确认、取消保留草稿、保存后静默", async ({ page }) => {
  const state = await open(page, "/settings/main");
  const sidebar = page.getByTestId("app-sidebar");
  // 当前所在分组会自动展开；仅在收起时点击展开，避免把已展开的设置组误收起。
  const ensureSettingsNavOpen = async () => {
    const toggle = sidebar.getByTestId("app-nav-settings");
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  };
  await ensureSettingsNavOpen();
  const mainLink = sidebar.getByRole("link", { name: "Main", exact: true });
  const botsLink = sidebar.getByRole("link", { name: "Bot lists", exact: true });
  const leaveDialog = page.getByRole("dialog", { name: "Unsaved changes", exact: true });
  // 真实 beforeunload 监听：dirty 时阻止刷新/关标签（dispatch 一个可取消事件验证 defaultPrevented）。
  const beforeUnloadPrevented = () =>
    page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });

  await page.getByLabel("Currency").selectOption("EUR");
  await expect(page.getByTestId("settings-save")).toBeEnabled();
  expect(await beforeUnloadPrevented()).toBe(true);

  // 切换设置子页被拦截：取消 → 留在本页、草稿保留、零 PUT。
  await botsLink.click();
  await expect(leaveDialog).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/main$/);
  await leaveDialog.getByTestId("confirm-cancel").click();
  await expect(leaveDialog).toBeHidden();
  await expect(page).toHaveURL(/\/settings\/main$/);
  await expect(page.getByLabel("Currency")).toHaveValue("EUR");
  expect(state.saves).toHaveLength(0);

  // 再次切换 → 放弃并离开。
  await botsLink.click();
  await expect(leaveDialog).toBeVisible();
  await leaveDialog.getByTestId("confirm-accept").click();
  await expect(page).toHaveURL(/\/settings\/bots$/);
  await expect(page.getByRole("heading", { name: "Bot lists", exact: true })).toBeVisible();

  // 保存成功（dirty → false）后不再提示，beforeunload 也静默。
  await mainLink.click();
  await expect(page).toHaveURL(/\/settings\/main$/);
  await page.getByLabel("Currency").selectOption("GBP");
  await save(page);
  expect(await beforeUnloadPrevented()).toBe(false);
  await botsLink.click();
  await expect(page).toHaveURL(/\/settings\/bots$/);
  await expect(leaveDialog).toHaveCount(0);
});

test("Main：Global aliases 展开 17 槽并可保存", async ({ page }) => {
  const state = await open(page, "/settings/main");
  await page.getByRole("button", { name: /Global aliases for parameters/ }).click();

  const aliasInputs = page.locator('input[id^="alias-"]');
  await expect(aliasInputs).toHaveCount(17);
  await expect(page.getByLabel("keyword", { exact: true })).toHaveValue("keyword, utm_term, utm_kwd");

  await page.getByLabel("sub_id_1", { exact: true }).fill("aff_sub");
  await page.getByLabel("sub_id_10", { exact: true }).fill("aff_sub10");
  await save(page);

  const saved = state.saves.at(-1);
  expect(saved?.key).toBe("main");
  expect((saved?.value as any).aliases).toMatchObject({ sub_id_1: "aff_sub", sub_id_10: "aff_sub10" });
});

test("Bot lists / System / Privacy 保存到各自键", async ({ page }) => {
  const state = await open(page, "/settings/bots");
  await page.getByLabel("Enable datacenter ASN list").check();
  await page.getByLabel("Additional datacenter ASNs", { exact: true }).fill("16509\n15169");
  await page.getByLabel("Connect additional Bot IP list").fill("10.0.0.0/8");
  // #14：单条新增与逐条移除（文本域仍可批量编辑）。
  await page.getByLabel("New Bot IP", { exact: true }).fill("1.2.3.4");
  await page.getByRole("button", { name: "Add Bot IP", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Connect additional Bot IP list", exact: true })).toHaveValue(
    "10.0.0.0/8\n1.2.3.4",
  );
  await page.getByRole("button", { name: "Remove Bot IP 1.2.3.4", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Connect additional Bot IP list", exact: true })).toHaveValue(
    "10.0.0.0/8",
  );
  await save(page);
  expect(state.saves.at(-1)?.key).toBe("bots");
  expect(state.saves.at(-1)?.value).toMatchObject({
    enableDatacenterAsnList: true,
    customAsnList: "16509\n15169",
    extraIpList: "10.0.0.0/8",
  });

  await page.goto("/settings/system");
  await page.getByLabel("Table", { exact: true }).check();
  await page.getByLabel("Archive retention").fill("30");
  await save(page);
  expect(state.saves.at(-1)?.key).toBe("system");
  expect(state.saves.at(-1)?.value).toMatchObject({ reportDisplay: "table", archiveRetentionDays: 30 });

  await page.goto("/settings/privacy");
  await page.getByLabel("Allow collecting data").uncheck({ force: true });
  await save(page);
  expect(state.saves.at(-1)?.key).toBe("privacy");
  expect(state.saves.at(-1)?.value).toEqual({ allowCollectingData: false });
});

test("Custom metrics：Add new 后即时 PUT 并渲染行", async ({ page }) => {
  const state = await open(page, "/settings/custom-metrics");
  await expect(page.getByTestId("custom-metrics-table")).toContainText("No data");
  // 表格页占满内容区（参考约 1008px），不得被 588px 表单列限宽。
  expect((await page.getByTestId("custom-metrics-table").boundingBox())!.width).toBeGreaterThan(900);

  await page.getByTestId("custom-metric-add").click();
  const dialog = page.getByRole("dialog", { name: "Custom metric" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Name", { exact: true }).fill("EPC");
  await dialog.getByLabel("Formula", { exact: true }).fill("revenue / clicks");
  await dialog.getByLabel("Format", { exact: true }).selectOption("money");
  await dialog.getByLabel("Decimals", { exact: true }).fill("3");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();

  await expect(dialog).toBeHidden();
  const table = page.getByTestId("custom-metrics-table");
  await expect(table).toContainText("EPC");
  await expect(table).toContainText("money");

  const saved = state.saves.at(-1);
  expect(saved?.key).toBe("custom_metrics");
  expect((saved?.value as any).items).toHaveLength(1);
  expect((saved?.value as any).items[0]).toMatchObject({
    name: "EPC",
    formula: "revenue / clicks",
    format: "money",
    decimals: 3,
  });
});

test("#14 自定义指标：非法公式在本地拦下，Save 禁用且不发 PUT", async ({ page }) => {
  const state = await open(page, "/settings/custom-metrics");
  const before = state.saves.length;

  await page.getByTestId("custom-metric-add").click();
  const dialog = page.getByRole("dialog", { name: "Custom metric" });
  await dialog.getByLabel("Name", { exact: true }).fill("Bad");
  await dialog.getByLabel("Formula", { exact: true }).fill("clicks; DROP TABLE offers");

  // 与服务端 PUT 校验同源（shared/custom-metrics.ts）：本地即报错、Save 不可点。
  await expect(dialog.getByRole("alert")).toContainText("不支持的字符");
  await expect(dialog.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  expect(state.saves.length).toBe(before);

  // 改成合法公式后错误消失、Save 恢复可用。
  await dialog.getByLabel("Formula", { exact: true }).fill("profit / revenue");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
});

test("Geo DBs：表格占满内容区并展示 Cloudflare 边缘地理能力", async ({ page }) => {
  await open(page, "/settings/geo-dbs");
  const table = page.getByTestId("geo-dbs-table");
  await expect(table).toContainText("Cloudflare request.cf");
  expect((await table.boundingBox())!.width).toBeGreaterThan(900);
});

test("Conversion types：Add new 后即时 PUT 并保留默认类型", async ({ page }) => {
  const state = await open(page, "/settings/conversion-types");
  await expect(page.getByTestId("conversion-types-table")).toContainText("Sale");
  expect((await page.getByTestId("conversion-types-table").boundingBox())!.width).toBeGreaterThan(900);
  // #480：Next statuses 列可见（可查看有向后继流转）。
  await expect(page.getByRole("columnheader", { name: "Next statuses", exact: true })).toBeVisible();

  await page.getByTestId("conversion-type-add").click();
  const dialog = page.getByRole("dialog", { name: "Conversion type" });
  await dialog.getByLabel("Name", { exact: true }).fill("Signup");
  await dialog.getByLabel("Parameter values", { exact: true }).fill("signup, reg");
  await dialog.getByLabel("Send postback to traffic source").check();
  await dialog.getByLabel("Offer capacity", { exact: true }).selectOption("increase");
  // #480：勾选后继流转（sale），保存载荷应包含 nextStatuses。
  await dialog.getByTestId("next-status-sale").check();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();

  await expect(dialog).toBeHidden();
  const table = page.getByTestId("conversion-types-table");
  await expect(table).toContainText("Signup");
  await expect(table).toContainText("signup");
  await expect(table).toContainText("Send");
  // Next statuses 列在 Signup 行展示后继类型名（Sale）。
  await expect(table.getByRole("row").filter({ hasText: "Signup" })).toContainText("Sale");

  const saved = state.saves.at(-1);
  expect(saved?.key).toBe("conversion_types");
  const items = (saved?.value as any).items;
  expect(items).toHaveLength(2);
  expect(items[1]).toMatchObject({
    name: "Signup",
    values: ["signup", "reg"],
    sendPostback: true,
    offerCapacity: "increase",
    nextStatuses: ["sale"],
  });
});

// 模板库不再有独立页面：Source「From template」/ Network「Template」就地搜索选择，
// 交互契约由 e2e/object-fields.spec.ts 覆盖；/settings/templates 退回主设置页。
test("Templates 独立页已下线：/settings/templates 重定向到 Main", async ({ page }) => {
  await open(page, "/settings/templates");
  await expect(page).toHaveURL(/\/settings\/main$/);
  await expect(page.getByRole("heading", { name: "Main settings", exact: true })).toBeVisible();
});

test("#137 Postback URL：真实地址、key、别名与保存", async ({ page }) => {
  const state = await open(page, "/settings/main");
  const sidebar = page.getByTestId("app-sidebar");
  await sidebar.getByTestId("app-nav-settings").click();
  await sidebar.getByTestId("app-nav-action-postback").click();

  const dialog = page.getByRole("dialog", { name: "Postback URL" });
  await expect(dialog).toBeVisible();
  // CI-4（#77）：Postback URL 跟随访问 origin（本地 vite preview 与 CF Preview 均然），不写死 localhost。
  await expect(dialog.locator("#postback-url")).toHaveValue(
    new RegExp(
      `^${page
        .url()
        .slice(0, page.url().indexOf("/settings"))
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/api/postback$`,
    ),
  );
  await expect(dialog).toContainText("e2e-postback-key");
  await expect(dialog).toContainText("x-postback-key");

  await dialog.getByLabel("Add subid alias").fill("click_id");
  await dialog.getByLabel("Add subid alias").press("Enter");
  await dialog.getByLabel("Add date alias").fill("event_time");
  await dialog.getByLabel("Add date alias").press("Enter");
  await expect(dialog).toContainText("click_id");
  await dialog.getByTestId("postback-save").click();

  await expect(dialog).toBeHidden();
  const saved = state.saves.at(-1);
  expect(saved?.key).toBe("postback");
  expect((saved?.value as any).aliases.subid).toContain("click_id");
  expect((saved?.value as any).aliases.date).toContain("event_time");
});

test("Status：展示真实运行时计数与组件表", async ({ page }) => {
  await open(page, "/settings/main");
  const sidebar = page.getByTestId("app-sidebar");
  await sidebar.getByTestId("app-nav-maintenance").click();
  await sidebar.getByTestId("app-nav-action-status").click();

  const dialog = page.getByRole("dialog", { name: "Status" });
  const panel = dialog.getByTestId("status-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("Tracker version");
  await expect(panel).toContainText("1.5.0");
  await expect(panel).toContainText("Clicks (rolled)");
  await expect(panel).toContainText("Components");
  await expect(panel).toContainText("D1");
  await expect(panel).toContainText("OK");
});

test("Geo profiles：Create 后即时 PUT 并渲染", async ({ page }) => {
  const state = await open(page, "/maintenance/geo-profiles");
  await expect(page.getByTestId("geo-profiles-table")).toContainText("USA and Canada");

  await page.getByTestId("geo-profile-create").click();
  const dialog = page.getByRole("dialog", { name: "Geo profile" });
  await dialog.getByLabel("Name", { exact: true }).fill("DACH");
  for (const code of ["DE", "AT", "CH"]) {
    await dialog.getByLabel("Countries", { exact: true }).selectOption(code);
  }
  await dialog.getByRole("button", { name: "Save", exact: true }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("geo-profiles-table")).toContainText("DACH");
  const saved = state.saves.at(-1);
  expect(saved?.key).toBe("geo_profiles");
  expect((saved?.value as any).items.at(-1)).toMatchObject({
    name: "DACH",
    countries: ["DE", "AT", "CH"],
  });
});

test("Users shows administrator access and limits member actions", async ({ page }) => {
  await page.route("**/api/admin/users", (route) =>
    route.fulfill({
      json: { ok: true, users: [{ id: 1, username: "admin", role: "administrator", permissions: {} }] },
    }),
  );
  await open(page, "/users");
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "member", role: "member", iat: 1, exp: 9999999999 }),
    }),
  );
  await page.reload();
  const table = page.getByTestId("users-table");
  await expect(table.getByRole("row", { name: /admin Administrator .* All objects/ })).toBeVisible();
  await expect(page.getByTestId("user-create")).toHaveCount(0);
  await expect(table.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
});

test("Users：/auth/me 失败显示错误与重试，不永久 Loading", async ({ page }) => {
  let meAttempts = 0;
  await page.route("**/api/admin/users", (route) =>
    route.fulfill({
      json: { ok: true, users: [{ id: 1, username: "admin", role: "administrator", permissions: {} }] },
    }),
  );
  await mockSettingsApi(page);
  await page.route("**/api/admin/auth/me**", (r) => {
    meAttempts += 1;
    const status = meAttempts === 1 ? 500 : 200;
    const body =
      meAttempts === 1
        ? { ok: false, status: 500, error: "me unavailable" }
        : { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 };
    return r.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto("/users");
  await expect(page.getByRole("heading", { name: "Users", exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("Failed to load your session");
  await expect(page.getByTestId("users-session-retry")).toBeVisible();
  await page.getByTestId("users-session-retry").click();
  await expect(page.getByTestId("users-table")).toBeVisible();
});

test("Users：列表加载失败可重试", async ({ page }) => {
  let attempts = 0;
  await page.route("**/api/admin/users", (route) => {
    attempts += 1;
    if (attempts === 1)
      return route.fulfill({ status: 500, json: { ok: false, status: 500, error: "users unavailable" } });
    return route.fulfill({
      json: { ok: true, users: [{ id: 1, username: "admin", role: "administrator", permissions: {} }] },
    });
  });
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  await mockSettingsApi(page);
  await page.goto("/users");
  await expect(page.getByRole("alert")).toContainText("Load failed: users unavailable");
  await page.getByTestId("users-retry").click();
  await expect(page.getByTestId("users-table")).toBeVisible();
});

test("Users 编辑：Role Select、语言只读说明、密码显隐、write 联动 read", async ({ page }) => {
  await page.route("**/api/admin/users", (route) =>
    route.fulfill({
      json: {
        ok: true,
        users: [{ id: 1, username: "member1", role: "member", permissions: { offers: ["read"] } }],
      },
    }),
  );
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  await mockSettingsApi(page);
  await page.goto("/users");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.getByTestId("user-editor");

  const role = editor.getByTestId("user-role");
  await expect(role).toHaveValue("member");
  expect(await role.evaluate((element) => element.tagName)).toBe("SELECT");

  await expect(editor.getByLabel("Language")).toBeDisabled();
  await expect(editor.getByTestId("user-language-hint")).toContainText("Read-only");

  const password = editor.getByTestId("user-password");
  await expect(password).toHaveAttribute("type", "password");
  await editor.getByTestId("user-password-toggle").click();
  await expect(editor.getByTestId("user-password-toggle")).toHaveAttribute("aria-pressed", "true");
  await expect(password).toHaveAttribute("type", "text");
  await editor.getByTestId("user-password-toggle").click();
  await expect(password).toHaveAttribute("type", "password");

  // write 隐含 read：勾 write 自动勾 read；取消 write 保留 read；取消 read 一并清 write。
  await editor.getByLabel("offers write").check();
  await expect(editor.getByLabel("offers read")).toBeChecked();
  await editor.getByLabel("offers write").uncheck();
  await expect(editor.getByLabel("offers read")).toBeChecked();
  await editor.getByLabel("offers read").uncheck();
  await expect(editor.getByLabel("offers read")).not.toBeChecked();
  await expect(editor.getByLabel("offers write")).not.toBeChecked();
});

test("Users 编辑：未保存关闭需确认，可选择继续编辑", async ({ page }) => {
  await page.route("**/api/admin/users", (route) =>
    route.fulfill({
      json: { ok: true, users: [{ id: 1, username: "member1", role: "member", permissions: {} }] },
    }),
  );
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  await mockSettingsApi(page);
  await page.goto("/users");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.getByTestId("user-editor");
  await editor.getByTestId("user-username").fill("member2");

  // #1545：编辑器操作区移入 Modal footer（常驻滚动体外），按钮仍在弹窗内、文案/testid 不变。
  await page.getByTestId("modal-footer").getByRole("button", { name: "Cancel", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Keep editing" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(editor).toBeVisible();

  await page.getByTestId("modal-footer").getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByTestId("users-table")).toContainText("member1");
});

test("Integrations：6 张卡片、每张可进详情，未实现能力如实说明", async ({ page }) => {
  await open(page, "/integrations");
  const cards = page.locator('[data-testid^="integration-"]:not([data-testid$="-details"])');
  await expect(cards).toHaveCount(6);
  await expect(page.getByTestId("integration-google-ads")).toContainText("Google Ads");
  await expect(page.getByTestId("integration-facebook-cost")).toContainText("Facebook");

  // 6 张卡片都有详情入口：静态卡片整卡是链接，CAPI 卡片在卡内有 Details 链接。
  await expect(page.locator('a[data-testid^="integration-"]')).toHaveCount(6);
  await page.getByTestId("integration-facebook-cost").click();
  await expect(page).toHaveURL(/\/integrations\/facebook-cost$/);
  await expect(page.getByRole("heading", { name: "How to integrate with Facebook?", exact: true })).toBeVisible();
  await expect(page.getByTestId("integration-detail-not-implemented")).toContainText("Not implemented yet");
  // 不再展示禁用假控件（Add account / Search / 空账户表）。
  await expect(page.getByRole("button", { name: "Add account" })).toHaveCount(0);
  await expect(page.getByLabel("Search account")).toHaveCount(0);
  await expect(page.getByText("No accounts connected.")).toHaveCount(0);

  await page.getByRole("link", { name: "← All integrations" }).click();
  await expect(page.getByRole("heading", { name: "Integrations", exact: true })).toBeVisible();

  // CAPI 卡片详情入口与静态卡片一致，并给出回到配置卡片的入口。
  await page.getByTestId("integration-google-ads-details").click();
  await expect(page).toHaveURL(/\/integrations\/google-ads$/);
  await expect(page.getByRole("heading", { name: "How to integrate with Google Ads?", exact: true })).toBeVisible();
  await expect(page.getByTestId("integration-detail-capi")).toContainText("configured inline");
  await expect(page.getByRole("link", { name: "Open integration settings" })).toHaveAttribute("href", "/integrations");
});

test("Integrations CAPI：草稿不驱动徽标/Test/Dispatch，保存后才生效", async ({ page }) => {
  const config: Record<string, Record<string, unknown>> = {
    facebook: { enabled: false, sourceId: "", eventName: "Purchase", testEventCode: "" },
    tiktok: { enabled: false, sourceId: "", eventName: "Purchase", testEventCode: "" },
    google: { enabled: false, sourceId: "", eventName: "purchase", testEventCode: "" },
  };
  const tokens = { facebook: true, tiktok: false, google: false };
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  await mockSettingsApi(page);
  await page.route("**/api/admin/integrations/capi**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && !url.pathname.endsWith("/test") && !url.pathname.endsWith("/dispatch")) {
      return route.fulfill({ json: { ok: true, config, tokens, logs: [] } });
    }
    if (request.method() === "PUT") {
      const body = request.postDataJSON() as { platform: string } & Record<string, unknown>;
      config[body.platform] = {
        enabled: body.enabled,
        sourceId: body.sourceId,
        eventName: body.eventName,
        testEventCode: body.testEventCode,
      };
      return route.fulfill({ json: { ok: true, config, tokens } });
    }
    if (url.pathname.endsWith("/test")) {
      return route.fulfill({ json: { ok: true, status: 200, eventId: "test-1" } });
    }
    return route.fulfill({
      json: { ok: true, summaries: [{ platform: "facebook", conversions: 1, delivered: true }] },
    });
  });

  await page.goto("/integrations");
  await expect(page.getByTestId("capi-status-facebook")).toHaveText("Disabled");
  await expect(page.getByTestId("capi-facebook-test")).toBeDisabled();
  await expect(page.getByTestId("capi-facebook-dispatch")).toBeDisabled();

  await page.getByTestId("capi-facebook-source").fill("pixel-42");
  await page.getByTestId("integration-facebook-conversion").getByLabel("Enable conversion events").check();
  // 草稿：徽标不变、未保存标记出现、Test/Dispatch 保持禁用。
  await expect(page.getByTestId("capi-status-facebook")).toHaveText("Disabled");
  await expect(page.getByTestId("capi-dirty-facebook")).toBeVisible();
  await expect(page.getByTestId("capi-unsaved-facebook")).toContainText("save before testing");
  await expect(page.getByTestId("capi-facebook-test")).toBeDisabled();
  await expect(page.getByTestId("capi-facebook-dispatch")).toBeDisabled();

  await page.getByTestId("capi-facebook-save").click();
  await expect(page.getByTestId("capi-status-facebook")).toHaveText("Enabled");
  await expect(page.getByTestId("capi-dirty-facebook")).toHaveCount(0);
  await expect(page.getByTestId("capi-facebook-test")).toBeEnabled();
  await expect(page.getByTestId("capi-facebook-dispatch")).toBeEnabled();
});

test("Integrations：状态加载失败显示 Retry，重试后恢复可用", async ({ page }) => {
  let attempts = 0;
  const config = {
    facebook: { enabled: false, sourceId: "", eventName: "Purchase", testEventCode: "" },
    tiktok: { enabled: false, sourceId: "", eventName: "Purchase", testEventCode: "" },
    google: { enabled: false, sourceId: "", eventName: "purchase", testEventCode: "" },
  };
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  await mockSettingsApi(page);
  await page.route("**/api/admin/integrations/capi**", (route) => {
    attempts += 1;
    if (attempts === 1)
      return route.fulfill({ status: 500, json: { ok: false, status: 500, error: "status unavailable" } });
    return route.fulfill({
      json: { ok: true, config, tokens: { facebook: false, tiktok: false, google: false }, logs: [] },
    });
  });

  await page.goto("/integrations");
  await expect(page.getByRole("alert")).toContainText("Failed to load integration status");
  await expect(page.getByTestId("capi-facebook-source")).toBeDisabled();
  await expect(page.getByTestId("integrations-retry")).toBeVisible();
  await page.getByTestId("integrations-retry").click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByTestId("capi-facebook-source")).toBeEnabled();
});

test("Logs：System 渲染 rollup，S2S/SSL 如实标注", async ({ page }) => {
  await page.route("**/api/admin/logs/s2s**", (r) =>
    r.fulfill({
      json: {
        ok: true,
        rows: [],
        nextCursor: null,
        summary: { total: 0, waiting: 0, retry_pending: 0, in_flight: 0, delivered: 0, failed: 0 },
      },
    }),
  );
  await open(page, "/maintenance/logs");
  await expect(page.getByTestId("logs-table")).toContainText("rollup");
  await expect(page.getByTestId("logs-table")).toContainText("20 rows");
  // #14：时间按明细表口径格式化（YYYY-MM-DD HH:mm:ss），不直接暴露 ISO 串。
  await expect(page.getByTestId("logs-table")).toContainText("2026-11-04 00:07:00");
  await expect(page.getByTestId("logs-table")).not.toContainText("2026-11-04T00:07:00.000Z");

  await page.getByRole("tab", { name: "S2S postbacks", exact: true }).click();
  await expect(page.getByTestId("s2s-table")).toContainText("No delivery tasks match these filters.");
  await expect(page.getByTestId("s2s-summary-total")).toHaveText(/Tasks\s*0/);
  await expect(page.getByTestId("logs-summary-unposted")).toHaveCount(0);

  await page.getByRole("tab", { name: "SSL", exact: true }).click();
  // #1547：SSL 明确说明未开放，不伪造当前时间 OK 行、不渲染日志表。
  const sslNotice = page.getByTestId("ssl-unavailable");
  await expect(sslNotice).toContainText("not available in this deployment");
  await expect(sslNotice).toContainText("TLS certificate");
  await expect(page.getByTestId("logs-table")).toHaveCount(0);
  // #61：非 postbacks tab 不渲染四卡。
  await expect(page.getByTestId("logs-summary")).toHaveCount(0);
});

test("#272 Received postbacks uses Approved/Rejected conversion states with no invented Unposted total", async ({
  page,
}) => {
  // 入站回传明细桩：3 approved + 1 rejected；包含一条 "2026" 关键词命中的行。
  // #528：检索已下沉服务端——桩必须按 filters 过滤，四卡才会随检索联动。
  await page.route("**/api/admin/conversions**", (r) => {
    const url = new URL(r.request().url());
    // #528+：日志检索已下沉服务端——维护页发送 q=<id>（idSearch），桩必须按 q 过滤，四卡才会随检索联动。
    const q = url.searchParams.get("q");
    const rules = JSON.parse(url.searchParams.get("filters") ?? "[]") as Array<{
      field: string;
      operator: string;
      values: string[];
    }>;
    const hit = rules.find((rule) => rule.field === "conversionId" && rule.operator === "CONTAINS")?.values[0] ?? q;
    const payload = {
      ok: true,
      since: "2026-10-29T00:00:00.000Z",
      limit: 100,
      rows: [
        {
          id: 1,
          conversionId: "c1",
          clickId: "k1",
          status: "approved",
          conversionType: "sale",
          statusRaw: "sale",
          revenue: 10,
          payout: 8,
          cost: 0,
          currency: "USD",
          isUnique: true,
          createdAt: "2026-11-04T01:00:00.000Z",
          attributed: true,
          campaignId: "camp-1",
          offerId: "o1",
          flowId: null,
          landingId: null,
          sourceId: null,
        },
        {
          id: 2,
          conversionId: "c2",
          clickId: "k2",
          status: "approved",
          conversionType: "lead",
          statusRaw: "lead",
          revenue: 0,
          payout: 0,
          cost: 0,
          currency: "USD",
          isUnique: true,
          createdAt: "2026-11-04T02:00:00.000Z",
          attributed: true,
          campaignId: "camp-1",
          offerId: "o1",
          flowId: null,
          landingId: null,
          sourceId: null,
        },
        {
          id: 3,
          conversionId: "c3",
          clickId: "k3",
          status: "approved",
          conversionType: "sale",
          statusRaw: "sale",
          revenue: 5,
          payout: 4,
          cost: 0,
          currency: "USD",
          isUnique: true,
          createdAt: "2026-11-04T03:00:00.000Z",
          attributed: true,
          campaignId: "camp-1",
          offerId: "o1",
          flowId: null,
          landingId: null,
          sourceId: null,
        },
        {
          id: 4,
          conversionId: "c4",
          clickId: "k4",
          status: "rejected",
          conversionType: "trash",
          statusRaw: "trash",
          revenue: 0,
          payout: 0,
          cost: 0,
          currency: "USD",
          isUnique: true,
          createdAt: "2026-11-04T04:00:00.000Z",
          attributed: true,
          campaignId: "camp-1",
          offerId: "o1",
          flowId: null,
          landingId: null,
          sourceId: null,
        },
      ],
      next_before: null,
    };
    return r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        hit ? { ...payload, rows: payload.rows.filter((row) => row.conversionId.includes(hit)) } : payload,
      ),
    });
  });
  await open(page, "/maintenance/logs");
  await page.getByRole("tab", { name: "Received postbacks", exact: true }).click();

  const card = (key: string) => page.getByTestId(`logs-summary-${key}`);
  await expect(card("total")).toHaveText(/Total\s*4/);
  await expect(card("approved")).toHaveText(/Approved\s*3/);
  await expect(card("rejected")).toHaveText(/Rejected\s*1/);
  // Unposted：入站无出站回传字段（F7），如实为 0 而非 NaN/—。
  await expect(card("unposted")).toHaveCount(0);

  // 与 tab 内表格同源：搜索过滤后四卡联动。
  await page.getByLabel("Log search").fill("c4");
  await expect(card("total")).toHaveText(/Total\s*1/);
  await expect(card("approved")).toHaveText(/Approved\s*0/);
  await expect(card("rejected")).toHaveText(/Rejected\s*1/);
  await expect(page.getByTestId("logs-table")).toContainText("c4");
});

test("#14 Logs Clean log：System 二次确认后删除，其余日志无清理入口", async ({ page }) => {
  await open(page, "/maintenance/logs");
  // 切到 Received postbacks / Traffic log 会真实打明细端点；返回空页，避免 preview 的 401
  // 触发 apiFetch 清 token → 跳登录页。Received 读取 D1 转化历史；Traffic 读取 AE。
  for (const path of ["**/api/admin/clicks**", "**/api/admin/conversions**"]) {
    await page.route(path, (r) =>
      r.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, since: "2026-10-29T00:00:00.000Z", limit: 100, rows: [], next_before: null }),
      }),
    );
  }
  const cleanRequests: Array<{ scope: string; before: string }> = [];
  await page.route("**/api/admin/logs/clean", async (route) => {
    cleanRequests.push(JSON.parse(route.request().postData() ?? "{}"));
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, scope: "system", deleted: 2, before: "2026-10-29T00:00:00.000Z" }),
    });
  });

  // System：可点 → 弹层 → 二次确认后才发请求。
  const clean = page.getByRole("button", { name: "Clean log", exact: true });
  await expect(clean).toBeEnabled();
  await clean.click();
  const dialog = page.getByRole("dialog", { name: "Clean log" });
  await expect(dialog).toBeVisible();
  expect(cleanRequests).toHaveLength(0);
  await dialog.getByLabel("Delete entries before").fill("2026-10-29");
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();

  await expect(page.getByTestId("clean-result")).toContainText("Deleted 2 row(s)");
  expect(cleanRequests).toEqual([{ scope: "system", before: "2026-10-29T00:00:00.000Z" }]);

  // 两类历史均无清理入口，说明必须分别符合实际存储与 API 边界。
  for (const [tab, title] of [
    ["Received postbacks", "Received conversion history has no clean API"],
    ["Traffic log", "Traffic log is stored in Analytics Engine and cannot be deleted; it expires by retention only"],
  ]) {
    await page.getByRole("tab", { name: tab, exact: true }).click();
    await expect(page.getByRole("button", { name: "Clean log", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Clean log", exact: true })).toHaveAttribute("title", title);
  }
});

test("Archive：归档列表 → 恢复 → 永久删除 → Delete all（F7 #7）", async ({ page }) => {
  const entities = ["offers", "campaigns", "flows", "landings", "sources", "networks", "domains", "groups"];
  const row = (id: string, name: string) => ({
    id,
    name,
    archived_at: "2026-11-01T10:00:00.000Z",
    created_at: "2026-10-01T10:00:00.000Z",
    updated_at: "2026-11-01T10:00:00.000Z",
  });
  const store: Record<string, any[]> = {
    campaigns: [row("c-1", "Archived Campaign")],
    offers: [row("o-1", "Archived Offer 1"), row("o-2", "Archived Offer 2")],
    groups: [row("g-1", "Archived Group")],
  };
  const counts = () => Object.fromEntries(entities.map((e) => [e, store[e]?.length ?? 0]));
  let archiveGets = 0;

  await page.route("**/api/admin/archive**", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const seg = url.pathname.split("/").filter(Boolean); // api/admin/archive[/entity/id[/restore]]
    const method = req.method();
    const json = (body: unknown) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

    if (seg.length === 3 && method === "GET") {
      archiveGets += 1;
      const entity = url.searchParams.get("entity") ?? "offers";
      return json({ ok: true, entity, retentionDays: 60, purged: 0, counts: counts(), rows: store[entity] ?? [] });
    }
    if (seg.length === 6 && seg[5] === "restore" && method === "POST") {
      const [entity, id] = [seg[3], seg[4]];
      const restored = (store[entity] ?? []).find((r) => r.id === id) ?? null;
      store[entity] = (store[entity] ?? []).filter((r) => r.id !== id);
      return json({ ok: true, restored: true, row: restored });
    }
    if (seg.length === 5 && method === "DELETE") {
      const [entity, id] = [seg[3], seg[4]];
      store[entity] = (store[entity] ?? []).filter((r) => r.id !== id);
      return json({ ok: true, purged: true });
    }
    if (seg.length === 3 && method === "DELETE") {
      const purged = counts();
      for (const e of entities) store[e] = [];
      return json({ ok: true, purged });
    }
    return route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({ error: "bad request" }),
    });
  });

  page.on("dialog", (d) => d.accept());
  await open(page, "/maintenance/archive");
  await expect(page.getByTestId("archive-retention")).toContainText("60 day");
  await expect(page.getByTestId("archive-row-c-1")).toContainText("Archived Campaign");

  // 恢复后从归档消失
  await page.getByTestId("archive-restore-c-1").click();
  await expect(page.getByTestId("archive-row-c-1")).toHaveCount(0);
  await expect(page.getByTestId("archive-empty")).toBeVisible();

  // Offers：2 行 → 永久删除 1 行 → Delete all 清空
  await page.getByTestId("archive-tab-offers").click();
  await expect(page.getByTestId("archive-row-o-1")).toBeVisible();
  await expect(page.getByTestId("archive-row-o-2")).toBeVisible();
  await page.getByTestId("archive-purge-o-1").click();
  await page.getByTestId("confirm-accept").click();
  await expect(page.getByTestId("archive-row-o-1")).toHaveCount(0);
  await expect(page.getByTestId("archive-row-o-2")).toBeVisible();

  // Groups are archived by the backend and must remain reachable for recovery.
  await page.getByTestId("archive-tab-groups").click();
  await expect(page.getByTestId("archive-row-g-1")).toContainText("Archived Group");
  await page.getByTestId("archive-restore-g-1").click();
  await expect(page.getByTestId("archive-row-g-1")).toHaveCount(0);
  await expect(page.getByTestId("archive-empty")).toBeVisible();

  await page.getByTestId("archive-tab-offers").click();
  await page.getByTestId("archive-delete-all").click();
  await page.getByTestId("confirm-accept").click();
  await expect(page.getByTestId("archive-empty")).toBeVisible();
  await expect(page.getByTestId("archive-delete-all")).toBeDisabled();

  // Users 无归档能力：只显示说明，不发起多余归档请求，也不沿用其他 tab 的 counts/retention。
  const getsBeforeUsers = archiveGets;
  await page.getByTestId("archive-tab-users").click();
  await expect(page.getByText(/Users cannot be archived/)).toBeVisible();
  await expect(page.getByTestId("archive-delete-all")).toBeHidden();
  await expect(page.getByTestId("archive-retention")).toHaveCount(0);
  await expect(page.getByTestId("archive-tab-campaigns")).not.toContainText("(");
  // networkidle（500ms 无请求）替代任意 sleep：若 Users tab 误发归档请求会被计数捕获。
  await page.waitForLoadState("networkidle");
  expect(archiveGets).toBe(getsBeforeUsers);
});

test("Branding：接口失败回退默认品牌，不阻断壳层（F7 #6）", async ({ page }) => {
  await page.route("**/api/admin/branding", (r) =>
    r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "boom" }) }),
  );
  await page.route("**/api/branding", (r) =>
    r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "boom" }) }),
  );
  await open(page, "/settings/branding");
  // 公开元数据失败 → 壳层仍用默认文本品牌；admin 失败 → 页面给错误而不是白屏。
  await expect(page.getByRole("link", { name: "Traffic Console" }).first()).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("boom");
});

test("未知 settings 段回落到 Main", async ({ page }) => {
  await open(page, "/settings/nope");
  await expect(page).toHaveURL(/\/settings\/main$/);
  await expect(page.getByRole("heading", { name: "Main settings", exact: true })).toBeVisible();
});

test("#437 Settings：HTTP 200 malformed response shows error and Retry recovers", async ({ page }) => {
  let settingsGets = 0;
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  const state = await mockSettingsApi(page);
  const valid = {
    ...state.data,
    settings: { ...state.data.settings, main: { ...state.data.settings.main, reportTimezone: "UTC" } },
  };
  await page.route("**/api/admin/settings**", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    settingsGets += 1;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(settingsGets === 1 ? { ok: true } : valid),
    });
  });
  await page.goto("/settings/main");
  await page.getByRole("heading", { name: "Settings", exact: true }).waitFor();
  await expect(page.getByRole("alert")).toContainText("响应格式无效");
  expect(settingsGets).toBe(1); // Schema failures are not transient and must not auto-retry.
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Main settings", exact: true })).toBeVisible();
  expect(settingsGets).toBe(2);
});

test("#437 Settings：transient server failure automatically recovers", async ({ page }) => {
  let settingsGets = 0;
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  const settingsFixture = await mockSettingsApi(page);
  await page.route("**/api/admin/settings**", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    settingsGets += 1;
    if (settingsGets === 1) {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, error: "temporary" }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ...settingsFixture.data,
        settings: {
          ...settingsFixture.data.settings,
          main: { ...settingsFixture.data.settings.main, reportTimezone: "UTC" },
        },
      }),
    });
  });
  await page.goto("/settings/main");
  await expect(page.getByRole("heading", { name: "Main settings", exact: true })).toBeVisible();
  expect(settingsGets).toBe(2);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("#43：白名单外币种显示一致（不回落 USD），切回白名单后走下拉", async ({ page }) => {
  const state = await open(page, "/settings/main", { main: { currency: "CHF" } });
  // 白名单外币种：下拉回落 Other…，手动输入框出现且显示真实存储值 CHF（非 USD）。
  await expect(page.getByLabel("Currency", { exact: true })).toHaveValue("OTHER");
  const custom = page.getByLabel("Custom currency (ISO-4217)");
  await expect(custom).toBeVisible();
  await expect(custom).toHaveValue("CHF");

  // 手动改成白名单外另一合法币种并保存，载荷用真实值。
  await custom.fill("SEK");
  await page.getByLabel("Enable campaign autosave").check();
  await save(page);
  expect(state.saves[0].value).toMatchObject({ currency: "SEK" });

  // 白名单内币种：手动输入消失，直接下拉选择。
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await expect(page.getByLabel("Custom currency (ISO-4217)")).toHaveCount(0);
  await save(page);
  expect(state.saves.at(-1)?.value).toMatchObject({ currency: "EUR" });
});

test("Branding：上传即时预览、非法文件提示、清除后回退（F7 #6）", async ({ page }) => {
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );

  const assets: Record<string, any> = { logo: null, favicon: null };
  const limits = {
    maxBytes: 524288,
    types: { logo: ["image/png", "image/svg+xml"], favicon: ["image/png", "image/svg+xml", "image/x-icon"] },
    urls: { logo: "/api/branding/logo", favicon: "/api/branding/favicon" },
  };
  // Playwright 运行在 Node；仓库未装 @types/node，经 globalThis 取 Buffer 避免类型引用。
  const BufferCtor = (globalThis as any).Buffer;
  const png = BufferCtor.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );

  await page.route("**/api/admin/branding", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, assets, limits }),
    }),
  );
  await page.route("**/api/admin/branding/*", async (route) => {
    const kind = new URL(route.request().url()).pathname.split("/").pop()!;
    if (route.request().method() === "DELETE") {
      assets[kind] = null;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, deleted: true }),
      });
    }
    const body = route.request().postDataBuffer() ?? BufferCtor.alloc(0);
    assets[kind] = {
      kind,
      url: `/api/branding/${kind}`,
      mime: "image/png",
      size: body.length,
      etag: '"etag-1"',
      updatedAt: "2026-11-04T00:00:00.000Z",
    };
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, asset: assets[kind] }),
    });
  });
  await page.route("**/api/branding", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, logo: assets.logo, favicon: assets.favicon }),
    }),
  );
  await page.route("**/api/branding/logo*", (r) => r.fulfill({ status: 200, contentType: "image/png", body: png }));
  await page.route("**/api/branding/favicon*", (r) => r.fulfill({ status: 200, contentType: "image/png", body: png }));

  page.on("dialog", (d) => d.accept());
  // 走公共 open()：它同时桩掉 AppShell 会拉的 /api/admin/system/status；
  // 否则真实接口 401 会触发 apiFetch 清 token 并跳登录（本 spec 截图里就是登录页）。
  await open(page, "/settings/branding");
  await expect(page.getByTestId("branding-logo-empty")).toBeVisible();
  await expect(page.getByTestId("branding-favicon-empty")).toBeVisible();

  // 上传 PNG → 服务端返回元数据 → 即时预览
  await page.getByTestId("branding-logo-input").setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: png });
  await expect(page.getByTestId("branding-logo-preview")).toBeVisible();
  await expect(page.getByTestId("branding-logo-preview")).toHaveAttribute("src", /etag-1/);
  await expect(page.getByTestId("branding-logo-empty")).toHaveCount(0);
  // 壳层即时换标（不是只刷新设置页预览）。
  await expect(page.getByTestId("brand-logo")).toBeVisible();
  await expect(page.getByTestId("brand-logo")).toHaveAttribute("src", /etag-1/);

  // favicon 上传后注入 <link rel=icon>；非法文件保留现有资产。
  await page
    .getByTestId("branding-favicon-input")
    .setInputFiles({ name: "fav.png", mimeType: "image/png", buffer: png });
  const faviconLink = page.locator('link[data-branding-favicon="1"]');
  await expect(faviconLink).toHaveCount(1);
  await expect(faviconLink).toHaveAttribute("href", /etag-1/);

  // 非法扩展名：客户端直接提示，不发请求
  await page
    .getByTestId("branding-favicon-input")
    .setInputFiles({ name: "note.txt", mimeType: "text/plain", buffer: BufferCtor.from("x") });
  await expect(page.getByTestId("branding-favicon-error")).toContainText(".ico");
  await expect(page.getByTestId("branding-favicon-empty")).toHaveCount(0);

  // 清除 favicon → 二次确认后 <link> 移除、回空态。
  await page.getByTestId("branding-favicon-remove").click();
  await page.getByTestId("confirm-accept").click();
  await expect(faviconLink).toHaveCount(0);
  await expect(page.getByTestId("branding-favicon-empty")).toBeVisible();

  // 清除 logo 后回到空态，壳层回退默认文本品牌。
  await page.getByTestId("branding-logo-remove").click();
  await page.getByTestId("confirm-accept").click();
  await expect(page.getByTestId("branding-logo-empty")).toBeVisible();
  await expect(page.getByTestId("branding-logo-preview")).toHaveCount(0);
  await expect(page.getByTestId("brand-logo")).toHaveCount(0);
});

test("#500 Bots：保存时前端归一载荷（裸 IP 去重排序、显式 CIDR 重叠/相邻合并，其余保留）", async ({ page }) => {
  const state = await open(page, "/settings/bots");
  await page
    .getByLabel("Connect additional Bot IP list", { exact: true })
    .fill("10.11.29.0/30\n10.11.29.4/30\n10.11.29.4\n10.11.29.4\n1.2.3.4\n1.2.3.4\n2001:db8::9\n2001:db8::9");
  await page.getByTestId("settings-save").click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  expect(state.saves.at(-1)?.key).toBe("bots");
  expect((state.saves.at(-1)?.value as any).extraIpList).toBe("10.11.29.0/29\n1.2.3.4\n10.11.29.4\n2001:db8::9");
  // ipListHint 说明保存时归一（英文）。
  await expect(page.getByTestId("settings-bots-ip-note")).toContainText("merged into canonical ranges");
  // #500：replay 报告入口可见（Multi-signal enforcement 区块内，只读 CLI）。
  await expect(page.getByTestId("bot-replay-entry")).toContainText("bot-replay.mjs");
});

test("#480/#500 双语：Conversion types 与 Bot lists 中文渲染，切回英文还原", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "zh-CN"));
  await open(page, "/settings/conversion-types");
  await expect(page.getByRole("heading", { name: "转化类型", exact: true })).toBeVisible();
  await expect(page.getByTestId("conversion-type-add")).toHaveText("新增");
  await expect(page.getByRole("columnheader", { name: "后继状态", exact: true })).toBeVisible();
  await page.goto("/settings/bots");
  await expect(page.getByRole("heading", { name: "Bot 名单", exact: true })).toBeVisible();
  await expect(page.getByLabel("连接附加 Bot IP 名单", { exact: true })).toBeVisible();
  await expect(page.getByTestId("bot-replay-entry")).toContainText("回放报告");

  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
  await page.reload();
  await expect(page.getByRole("heading", { name: "Bot lists", exact: true })).toBeVisible();
  await expect(page.getByTestId("bot-replay-entry")).toContainText("Replay report");
});

// ---------------------------------------------------------------------------
// #1547：设置与维护页状态 / 校验 / 反馈收口
// ---------------------------------------------------------------------------

test("#1547 Settings：切换 section 清除上一页错误与 Saved，晚回执不串页", async ({ page }) => {
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  await mockSettingsApi(page);
  await page.route("**/api/admin/settings/main", (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ ok: false, error: "save rejected" }),
        })
      : route.fallback(),
  );
  await page.goto("/settings/main");
  const sidebar = page.getByTestId("app-sidebar");
  const go = async (name: string) => {
    const link = sidebar.getByRole("link", { name, exact: true });
    if (!(await link.isVisible())) await sidebar.getByTestId("app-nav-settings").click();
    await link.click();
  };

  await page.getByLabel("URL path for landings").fill("landings");
  await page.getByTestId("settings-save").click();
  await expect(page.getByRole("alert")).toContainText("save rejected");

  // SPA 切换：新 section 不显示上一页的错误。
  await go("Bot lists");
  await expect(page.getByTestId("settings-bots")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByText("Saved", { exact: true })).toHaveCount(0);

  // 保存成功 → Saved 只属于 Bot lists；再切 Privacy 不显示上一页的 Saved。
  await page.getByLabel("Enable datacenter ASN list").check();
  await page.getByTestId("settings-save").click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await go("Privacy");
  await expect(page.getByTestId("settings-privacy")).toBeVisible();
  await expect(page.getByText("Saved", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("#1547 Conversion types：边界输入给字段错误，Save 禁用与校验一致", async ({ page }) => {
  const state = await open(page, "/settings/conversion-types");
  await page.getByTestId("conversion-type-add").click();
  const dialog = page.getByRole("dialog", { name: "Conversion type" });
  const saveButton = dialog.getByRole("button", { name: "Save", exact: true });
  const nameInput = dialog.getByLabel("Name", { exact: true });
  const valuesInput = dialog.getByLabel("Parameter values", { exact: true });

  // 填了参数值但名称为空 → 名称错误可见 + Save 禁用。
  await valuesInput.fill("signup, reg");
  await expect(dialog.getByTestId("conversion-type-name-error")).toContainText("Name is required");
  await expect(saveButton).toBeDisabled();

  await nameInput.fill("Signup");
  // 只有逗号 → 明确提示而非静默 return。
  await valuesInput.fill(",,,");
  await expect(dialog.getByTestId("conversion-type-values-error")).toContainText("at least one parameter value");
  await expect(saveButton).toBeDisabled();
  expect(state.saves).toHaveLength(0);

  await valuesInput.fill("signup, reg");
  await expect(dialog.getByTestId("conversion-type-values-error")).toHaveCount(0);
  await expect(saveButton).toBeEnabled();
  await saveButton.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("conversion-types-table")).toContainText("Signup");
});

test("#1547 Custom metrics：保存失败错误在弹窗内可见，保留草稿可重试", async ({ page }) => {
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  const state = await mockSettingsApi(page);
  let failOnce = true;
  await page.route("**/api/admin/settings/custom_metrics", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    if (failOnce) {
      failOnce = false;
      return route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, error: "metrics write failed" }),
      });
    }
    const value = route.request().postDataJSON();
    state.saves.push({ key: "custom_metrics", value });
    state.data.settings.custom_metrics = value;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, key: "custom_metrics", value }),
    });
  });
  await page.goto("/settings/custom-metrics");
  await page.getByTestId("custom-metric-add").click();
  const dialog = page.getByRole("dialog", { name: "Custom metric" });
  await dialog.getByLabel("Name", { exact: true }).fill("EPC");
  await dialog.getByLabel("Formula", { exact: true }).fill("revenue / clicks");
  const saveButton = dialog.getByRole("button", { name: "Save", exact: true });
  await saveButton.click();

  // 失败：弹窗保持打开，错误显示在弹窗内（不被 Modal 遮在背后）。
  await expect(dialog).toBeVisible();
  const saveError = dialog.getByTestId("custom-metric-save-error");
  await expect(saveError).toBeVisible();
  await expect(saveError).toContainText("metrics write failed");
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue("EPC");

  // 重试成功。
  await saveButton.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("custom-metrics-table")).toContainText("EPC");
  expect(state.saves).toHaveLength(1);
});

test("#1547 优化提案：列表失败可重试；Approve 走 review + apply 并如实反馈执行失败", async ({ page }) => {
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  await mockSettingsApi(page);
  await page.route("**/api/admin/alarm-rules**", (r) => r.fulfill({ json: { ok: true, rules: [] } }));
  const calls: string[] = [];
  let failListOnce = true;
  let pending = [
    {
      id: "p-1",
      campaignId: "1",
      targetType: "zone",
      targetId: "zone-1",
      action: "pause",
      reason: "ROI negative",
      metrics: { clicks: 10, conversions: 0, spend: 5, revenue: 0, roi: -1 },
      status: "pending",
      reviewedBy: null,
      createdAt: "2026-11-13T00:00:00.000Z",
    },
    {
      id: "p-2",
      campaignId: "2",
      targetType: "zone",
      targetId: "zone-2",
      action: "scale_up",
      reason: "Scale winner",
      metrics: { clicks: 20, conversions: 4, spend: 5, revenue: 20, roi: 3 },
      status: "pending",
      reviewedBy: null,
      createdAt: "2026-11-13T00:00:00.000Z",
    },
  ];
  await page.route("**/api/admin/proposals**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (req.method() === "GET") {
      if (failListOnce) {
        failListOnce = false;
        return route.fulfill({ status: 503, json: { ok: false, error: "proposals unavailable" } });
      }
      return route.fulfill({ json: { ok: true, items: pending } });
    }
    if (path.endsWith("/evaluate-zones")) {
      return route.fulfill({ json: { ok: true, dryRun: false, scannedZones: 0, created: 0 } });
    }
    const id = path.split("/").at(-2)!;
    if (path.endsWith("/review")) {
      const body = req.postDataJSON() as { decision: "approved" | "rejected" };
      calls.push(`review:${id}:${body.decision}`);
      pending = pending.filter((item) => item.id !== id);
      return route.fulfill({ json: { ok: true, id, decision: body.decision, reviewedBy: "admin" } });
    }
    if (path.endsWith("/apply")) {
      calls.push(`apply:${id}`);
      if (id === "p-2") {
        return route.fulfill({ status: 409, json: { ok: false, error: "invalid_state", currentStatus: "approved" } });
      }
      return route.fulfill({ json: { ok: true, id, status: "executed", executedBy: "admin" } });
    }
    return route.fulfill({ status: 400, json: { ok: false, error: "unexpected proposal request" } });
  });
  await page.goto("/settings/system");
  await expect(page.getByRole("heading", { name: "System settings", exact: true })).toBeVisible();

  // 列表失败不再伪装成“没有待处理提案”；可重试。
  const section = page.getByTestId("proposals-section");
  await expect(section.getByTestId("proposals-list-error")).toContainText("proposals unavailable");
  await expect(section.getByText("No pending optimization proposals.")).toHaveCount(0);
  await section.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(section.getByTestId("proposals-list-error")).toHaveCount(0);
  const rowFor = (reason: string) => section.getByRole("row").filter({ hasText: reason });

  // Approve → /review 后立即 /apply；成功后给出 executed 反馈。
  await rowFor("ROI negative").getByRole("button", { name: "Approve & apply", exact: true }).click();
  await expect(section.getByTestId("proposals-notice")).toContainText("approved and executed");
  expect(calls).toEqual(["review:p-1:approved", "apply:p-1"]);

  // apply 失败：明确告知“已批准但未执行”，不假装成功。
  await rowFor("Scale winner").getByRole("button", { name: "Approve & apply", exact: true }).click();
  await expect(section.getByTestId("proposals-error")).toContainText("approved but could not be executed");
  await expect(section.getByTestId("proposals-error")).toContainText("invalid_state");
  await expect(section.getByTestId("proposals-notice")).toContainText("Proposal p-2 approved.");
  expect(calls).toEqual(["review:p-1:approved", "apply:p-1", "review:p-2:approved", "apply:p-2"]);
});

test("#1547 Archive：Tab 入 URL/ARIA/方向键，失败可重试", async ({ page }) => {
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  await mockSettingsApi(page);
  let failOnce = true;
  await page.route("**/api/admin/archive**", (route) => {
    const url = new URL(route.request().url());
    const entity = url.searchParams.get("entity") ?? "offers";
    if (failOnce) {
      failOnce = false;
      return route.fulfill({ status: 503, json: { ok: false, error: "archive unavailable" } });
    }
    return route.fulfill({
      json: {
        ok: true,
        entity,
        retentionDays: 60,
        purged: 0,
        counts: { offers: 1, flows: 0, campaigns: 0 },
        rows:
          entity === "offers" ? [{ id: "o-1", name: "Archived Offer", archived_at: "2026-11-01T10:00:00.000Z" }] : [],
      },
    });
  });
  await page.goto("/maintenance/archive?tab=offers");
  await expect(page.getByRole("tablist", { name: "Archive object types" })).toBeVisible();
  await expect(page.getByTestId("archive-tab-offers")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("archive-tab-offers")).toHaveAttribute("aria-controls", "archive-panel");
  await expect(page.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", "archive-tab-offers");

  // 首次加载失败：错误 + Retry 恢复。
  const errorBox = page.getByTestId("archive-error");
  await expect(errorBox).toContainText("archive unavailable");
  await errorBox.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByTestId("archive-row-o-1")).toContainText("Archived Offer");

  // Tab 切换写入 URL → 刷新恢复 → 后退回到 offers。
  await page.getByTestId("archive-tab-flows").click();
  await expect(page).toHaveURL(/[?&]tab=flows/);
  await expect(page.getByTestId("archive-tab-flows")).toHaveAttribute("aria-selected", "true");
  await page.reload();
  await expect(page.getByTestId("archive-tab-flows")).toHaveAttribute("aria-selected", "true");
  await page.goBack();
  await expect(page.getByTestId("archive-tab-offers")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("archive-row-o-1")).toContainText("Archived Offer");

  // 方向键在 Tab 间移动并更新 URL（TABS 顺序：offers 之后是 landings）。
  await page.getByTestId("archive-tab-offers").focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("archive-tab-landings")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("archive-tab-landings")).toBeFocused();
  await expect(page).toHaveURL(/[?&]tab=landings/);
});

test("#1547 S2S：view 与筛选入 URL，刷新/后退恢复", async ({ page }) => {
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  await mockSettingsApi(page);
  const requests: URL[] = [];
  await page.route("**/api/admin/logs/s2s**", (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    return route.fulfill({
      json: {
        ok: true,
        rows: [],
        nextCursor: null,
        summary: {
          total: 0,
          waiting: 0,
          retry_pending: 0,
          in_flight: 0,
          delivered: 0,
          failed: 0,
          succeeded: 0,
        },
      },
    });
  });
  await page.goto("/maintenance/logs");
  await page.getByRole("tab", { name: "S2S postbacks", exact: true }).click();
  await expect(page).toHaveURL(/[?&]tab=s2s/);
  await page.getByLabel("Entity type").selectOption("campaign_id");
  await page.getByLabel("Entity ID", { exact: true }).fill("7");
  await page.getByLabel("Delivery state").selectOption("retry_pending");
  await page.getByRole("button", { name: "Apply filters", exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("state")).toBe("retry_pending");
  await expect.poll(() => new URL(page.url()).searchParams.get("entity_id")).toBe("7");
  await expect.poll(() => new URL(page.url()).searchParams.get("entity_type")).toBe("campaign_id");
  await expect.poll(() => requests.at(-1)?.searchParams.get("state")).toBe("retry_pending");

  await page.getByRole("button", { name: "Attempt history", exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("view")).toBe("attempts");
  await expect.poll(() => new URL(page.url()).searchParams.has("state")).toBe(false);

  // 刷新恢复 Attempt history 与筛选。
  await page.reload();
  await expect(page.getByRole("button", { name: "Attempt history", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByLabel("Entity ID", { exact: true })).toHaveValue("7");
  await expect.poll(() => requests.at(-1)?.pathname).toBe("/api/admin/logs/s2s");

  // 后退回到 Delivery tasks + 已应用筛选。
  await page.goBack();
  await expect(page.getByRole("button", { name: "Delivery tasks", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByLabel("Delivery state")).toHaveValue("retry_pending");
});
