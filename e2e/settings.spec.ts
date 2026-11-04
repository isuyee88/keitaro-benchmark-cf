import { expect, test, type Page } from "@playwright/test";

import { mockSettingsApi, type SettingsMockState } from "./helpers";

// M6.4：Settings / Maintenance / Users / Integrations 主路径。
// 设置接口用有状态桩（GET 全量 + PUT 单页），断言真实发往 /api/admin/settings/:key 的载荷。

async function open(page: Page, path: string): Promise<SettingsMockState> {
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", iat: 1, exp: 9999999999 }),
    })
  );
  const state = await mockSettingsApi(page);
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

test("Main：Global aliases 展开 37 槽并可保存", async ({ page }) => {
  const state = await open(page, "/settings/main");
  await page.getByRole("button", { name: /Global aliases for parameters/ }).click();

  const aliasInputs = page.locator('input[id^="alias-"]');
  await expect(aliasInputs).toHaveCount(37);
  await expect(page.getByLabel("keyword", { exact: true })).toHaveValue("keyword, utm_term, utm_kwd");

  await page.getByLabel("sub_id_1", { exact: true }).fill("aff_sub");
  await page.getByLabel("sub_id_30", { exact: true }).fill("aff_sub30");
  await save(page);

  const saved = state.saves.at(-1);
  expect(saved?.key).toBe("main");
  expect((saved?.value as any).aliases).toMatchObject({ sub_id_1: "aff_sub", sub_id_30: "aff_sub30" });
});

test("Bot lists / System / Privacy 保存到各自键", async ({ page }) => {
  const state = await open(page, "/settings/bots");
  await page.getByLabel("Enable Spambot list").check();
  await page.getByLabel("Connect additional Bot IP list").fill("10.0.0.0/8");
  await save(page);
  expect(state.saves.at(-1)?.key).toBe("bots");
  expect(state.saves.at(-1)?.value).toMatchObject({ enableSpambotList: true, extraIpList: "10.0.0.0/8" });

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
  expect((saved?.value as any).items[0]).toMatchObject({ name: "EPC", formula: "revenue / clicks", format: "money", decimals: 3 });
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

  await page.getByTestId("conversion-type-add").click();
  const dialog = page.getByRole("dialog", { name: "Conversion type" });
  await dialog.getByLabel("Name", { exact: true }).fill("Signup");
  await dialog.getByLabel("Parameter values", { exact: true }).fill("signup, reg");
  await dialog.getByLabel("Send postback to traffic source").check();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();

  await expect(dialog).toBeHidden();
  const table = page.getByTestId("conversion-types-table");
  await expect(table).toContainText("Signup");
  await expect(table).toContainText("signup");
  await expect(table).toContainText("Send");

  const saved = state.saves.at(-1);
  expect(saved?.key).toBe("conversion_types");
  const items = (saved?.value as any).items;
  expect(items).toHaveLength(2);
  expect(items[1]).toMatchObject({ name: "Signup", values: ["signup", "reg"], sendPostback: true });
});

test("Postback URL：真实地址、key、别名与保存", async ({ page }) => {
  const state = await open(page, "/settings/main");
  const sidebar = page.getByLabel("主导航");
  await sidebar.getByRole("button", { name: "Settings", exact: true }).click();
  await sidebar.getByRole("button", { name: "Postback URL", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: "Postback URL" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("#postback-url")).toHaveValue("http://localhost:8787/api/postback");
  await expect(dialog).toContainText("e2e-postback-key");
  await expect(dialog).toContainText("x-postback-key");

  await dialog.getByLabel("添加 subid 别名").fill("click_id");
  await dialog.getByLabel("添加 subid 别名").press("Enter");
  await expect(dialog).toContainText("click_id");
  await dialog.getByTestId("postback-save").click();

  await expect(dialog).toBeHidden();
  const saved = state.saves.at(-1);
  expect(saved?.key).toBe("postback");
  expect((saved?.value as any).aliases.subid).toContain("click_id");
});

test("Status：展示真实运行时计数与组件表", async ({ page }) => {
  await open(page, "/settings/main");
  const sidebar = page.getByLabel("主导航");
  await sidebar.getByRole("button", { name: "Maintenance", exact: true }).click();
  await sidebar.getByRole("button", { name: "Status", exact: true }).click();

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
  await dialog.getByLabel("Countries", { exact: true }).fill("Germany, Austria, Switzerland");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("geo-profiles-table")).toContainText("DACH");
  const saved = state.saves.at(-1);
  expect(saved?.key).toBe("geo_profiles");
  expect((saved?.value as any).items.at(-1)).toMatchObject({
    name: "DACH",
    countries: ["Germany", "Austria", "Switzerland"],
  });
});

test("Users：单管理员如实展示，Create/Manage 禁用", async ({ page }) => {
  await open(page, "/users");
  const table = page.getByTestId("users-table");
  await expect(table).toContainText("admin");
  await expect(table).toContainText("Administrator");
  await expect(table).toContainText("UTC");
  await expect(page.getByTestId("user-create")).toBeDisabled();
  await expect(table.getByRole("button", { name: "Manage" })).toBeDisabled();
  await expect(page.getByText(/Single-administrator deployment/)).toBeVisible();
});

test("Integrations：6 张卡片可进详情，账户连接如实禁用", async ({ page }) => {
  await open(page, "/integrations");
  const cards = page.locator('[data-testid^="integration-"]');
  await expect(cards).toHaveCount(6);
  await expect(page.getByTestId("integration-google-ads")).toContainText("Google Ads");
  await expect(page.getByTestId("integration-facebook-cost")).toContainText("Facebook");

  await page.getByTestId("integration-google-ads").click();
  await expect(page).toHaveURL(/\/integrations\/google-ads$/);
  await expect(page.getByRole("heading", { name: "How to integrate with Google Ads?", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add account" })).toBeDisabled();
  await expect(page.getByLabel("Search account")).toBeDisabled();
  await expect(page.getByText("No accounts connected.")).toBeVisible();

  await page.getByRole("link", { name: "← All integrations" }).click();
  await expect(page.getByRole("heading", { name: "Integrations", exact: true })).toBeVisible();
});

test("Logs：System 渲染 rollup，S2S/SSL 如实标注", async ({ page }) => {
  await open(page, "/maintenance/logs");
  await expect(page.getByTestId("logs-table")).toContainText("rollup");
  await expect(page.getByTestId("logs-table")).toContainText("20 rows");

  await page.getByRole("button", { name: "S2S postbacks", exact: true }).click();
  await expect(page.getByTestId("logs-table")).toContainText("outbound postbacks are not implemented yet");

  await page.getByRole("button", { name: "SSL", exact: true }).click();
  await expect(page.getByTestId("logs-table")).toContainText("TLS certificate");
});

test("Archive：如实说明未实现，tab 切换保留 IA", async ({ page }) => {
  await open(page, "/maintenance/archive");
  await expect(page.getByText(/Archive is not implemented yet/)).toBeVisible();
  await page.getByRole("button", { name: "Offers", exact: true }).click();
  await expect(page.getByText("The Offers archive is empty.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete all archive" })).toBeDisabled();
});

test("未知 settings 段回落到 Main", async ({ page }) => {
  await open(page, "/settings/nope");
  await expect(page).toHaveURL(/\/settings\/main$/);
  await expect(page.getByRole("heading", { name: "Main settings", exact: true })).toBeVisible();
});
