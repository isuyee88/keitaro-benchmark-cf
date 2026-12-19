import { test, expect, type Page } from "@playwright/test";
import { mockSettingsApi } from "./helpers";

// #1549 follow-up：Flow 过滤控件已双语化；本 spec 沿用英文锚点，固定 en-US。
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
});

async function editorApi(page: Page, entity = "flows", extra: Record<string, unknown> = {}) {
  await mockSettingsApi(page);
  const campaign = { id: "1", name: "Filter fixture campaign", state: "active", archived_at: null };
  const state = {
    writes: [] as Record<string, unknown>[],
    row: {
      id: "1",
      name: "Filter fixture",
      campaign_id: "1",
      campaign_ids: ["1"],
      campaign_count: 1,
      state: "active",
      monitoring: 0,
      direct_url: "https://target.example/",
      landing_offer_mode: "paired",
      schema_revision: "schema-current",
      runtime_revision: "runtime-current",
      schema_rows: [],
      landing_pool: [],
      offer_pool: [],
      filters: "",
      ...extra,
    } as Record<string, unknown>,
  };
  await page.route("**/api/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/admin/notifications")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
      });
    const url = new URL(route.request().url());
    if (url.pathname.includes("settings")) return route.fallback();
    if (url.pathname === "/api/admin/auth/me")
      return route.fulfill({ json: { ok: true, sub: "admin", exp: 9999999999 } });
    if (url.pathname === "/api/runtime/geo-profiles")
      return route.fulfill({
        json: { ok: true, items: [{ id: "north-america", name: "North America", countries: ["US", "CA"] }] },
      });
    if (url.pathname === `/api/admin/${entity}/1`) {
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        state.writes = [...state.writes, body];
        state.row = { ...state.row, ...body };
      }
      return route.fulfill({ json: { ok: true, row: state.row } });
    }
    if (url.pathname === "/api/admin/campaigns/1" && route.request().method() === "GET")
      return route.fulfill({ json: { ok: true, row: campaign } });
    if (url.pathname === "/api/admin/campaigns" && route.request().method() === "GET")
      return route.fulfill({
        json: { ok: true, rows: [entity === "campaigns" ? state.row : campaign], total: 1, limit: 250, offset: 0 },
      });
    return route.fulfill({
      json: {
        ok: true,
        rows: [],
        tasks: [],
        events: [],
        total: 0,
        limit: 250,
        offset: 0,
        templates: {},
        logo: null,
        favicon: null,
      },
    });
  });
  return state;
}

test("#299 #190 Filters count duplicate rows while preserving per-value relations and metadata", async ({ page }) => {
  const filters = {
    version: 2,
    mode: "OR",
    rows: [
      {
        type: "parameter",
        parameter: "creative",
        values: ["banner*", "@empty"],
        mode: "IS",
        valueMode: "OR",
        match: "mask",
      },
      {
        type: "parameter",
        parameter: "creative",
        values: ["blocked"],
        mode: "IS_NOT",
        valueMode: "AND",
        match: "exact",
      },
    ],
  };
  const state = await editorApi(page, "flows", { filters: JSON.stringify(filters) });
  await page.goto("/flows/1");
  const filtersTab = page.getByRole("button", { name: "Filters", exact: true });
  await expect(filtersTab).toHaveText("Filters (2)");
  await expect(filtersTab).toHaveAccessibleDescription("2 filters");
  await filtersTab.click();
  await expect(page.getByLabel("Filter type 1")).toHaveValue("parameter");
  await expect(page.getByLabel("Filter type 2")).toHaveValue("parameter");
  await expect(page.getByLabel("Filter parameter 1")).toHaveValue("creative");
  await expect(page.getByLabel("Filter match 1")).toHaveValue("mask");
  await expect(page.getByLabel("Filter values 1")).toHaveValue("banner*, @empty");
  await expect(page.getByLabel("Filter value relation 2")).toHaveValue("AND");
  await expect(page.getByLabel("Filter mode 2")).toHaveValue("reject");
  await page.getByLabel("Filter values 2").fill("blocked, fraud");
  await expect(filtersTab).toHaveText("Filters (2)");
  await page.getByTestId("flow-filters-add").click();
  await expect(page.getByLabel("Filter values 3")).toHaveValue("");
  await expect(filtersTab).toHaveText("Filters (3)");
  await expect(filtersTab).toHaveAccessibleDescription("3 filters");
  await page.getByRole("button", { name: "Main", exact: true }).click();
  await filtersTab.click();
  await expect(page.getByLabel("Filter values 3")).toHaveValue("");
  await expect(filtersTab).toHaveText("Filters (3)");
  await page.getByRole("button", { name: "Remove filter 3", exact: true }).click();
  await expect(filtersTab).toHaveText("Filters (2)");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => state.writes.length).toBe(1);
  expect(JSON.parse(String(state.writes[0].filters))).toEqual({
    ...filters,
    rows: [filters.rows[0], { ...filters.rows[1], values: ["blocked", "fraud"] }],
  });
});

test("#299 malformed saved Filters expose an unavailable count instead of zero", async ({ page }) => {
  await editorApi(page, "flows", { filters: "{broken" });
  await page.goto("/flows/1");
  const filters = page.getByRole("button", { name: "Filters", exact: true });
  await expect(filters).toHaveText("Filters (?)");
  await expect(filters).toHaveAccessibleDescription("Filter count unavailable");
  await filters.click();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
});

test("Default Flow type switches preserve incomplete Filters and dormant Position and Weight", async ({ page }) => {
  const state = await editorApi(page, "flows", { is_default: 0, position: 17, weight: 43 });
  await page.goto("/flows/1");
  const editor = page.getByTestId("fullpage-entity-editor");
  const save = editor.getByRole("button", { name: "Save", exact: true });
  const filters = editor.getByRole("button", { name: "Filters", exact: true });
  await expect(editor.getByRole("radio", { name: "Regular", exact: true })).toBeChecked();
  await expect(editor.getByLabel("Position", { exact: true })).toHaveValue("17");
  await expect(editor.getByLabel("Weight", { exact: true })).toHaveValue("43");
  await filters.click();
  await editor.getByTestId("flow-filters-add").click();
  await editor.getByLabel("Filter type 1").selectOption("parameter");
  await editor.getByLabel("Filter values 1").fill("unfinished, ");
  await expect(save).toBeDisabled();
  await editor.getByRole("button", { name: "Main", exact: true }).click();
  await editor.getByRole("radio", { name: "Default", exact: true }).check();
  await expect(editor.getByRole("radio", { name: "Regular", exact: true })).not.toBeChecked();
  await expect(editor.getByRole("radio", { name: "Forced", exact: true })).not.toBeChecked();
  await expect(filters).toBeHidden();
  await expect(editor.getByLabel("Position", { exact: true })).toBeHidden();
  await expect(editor.getByLabel("Weight", { exact: true })).toBeHidden();
  await expect(editor.getByTestId("flow-filters-editor")).toHaveCount(1);
  await expect(editor.getByTestId("flow-filters-editor")).toBeHidden();
  await expect(save).toBeEnabled();
  await editor.getByRole("radio", { name: "Forced", exact: true }).check();
  await expect(editor.getByRole("radio", { name: "Default", exact: true })).not.toBeChecked();
  await expect(editor.getByRole("radio", { name: "Regular", exact: true })).not.toBeChecked();
  await expect(editor.getByLabel("Position", { exact: true })).toHaveValue("17");
  await expect(editor.getByLabel("Weight", { exact: true })).toHaveValue("43");
  await expect(filters).toHaveText("Filters (1)");
  await filters.click();
  await expect(editor.getByLabel("Filter configuration JSON")).toHaveCount(0);
  await expect(editor.getByLabel("Filter values 1")).toHaveValue("unfinished, ");
  await expect(editor.getByLabel("Filter parameter 1")).toHaveValue("");
  await expect(save).toBeDisabled();
  await editor.getByLabel("Filter parameter 1").fill("creative");
  await expect(save).toBeEnabled();
  expect(state.writes).toHaveLength(0);
});

test("Default Flow saves and reopens dormant malformed Filters without clearing other configuration", async ({
  page,
}) => {
  const dormant = "{broken legacy filters";
  const state = await editorApi(page, "flows", {
    is_default: "1",
    filters: dormant,
    position: 31,
    weight: 27,
    notes: "Preserved Default notes",
    monitoring: 1,
  });
  await page.goto("/flows/1");
  const editor = page.getByTestId("fullpage-entity-editor");
  const save = editor.getByRole("button", { name: "Save", exact: true });
  await expect(editor.getByRole("radio", { name: "Default", exact: true })).toBeChecked();
  await expect(editor.getByRole("button", { name: "Filters", exact: true })).toBeHidden();
  await expect(editor.getByLabel("Position", { exact: true })).toBeHidden();
  await expect(editor.getByLabel("Weight", { exact: true })).toBeHidden();
  await expect(save).toBeEnabled();
  await editor.getByRole("button", { name: "Notes", exact: true }).click();
  await expect(editor.getByLabel("Notes", { exact: true })).toHaveValue("Preserved Default notes");
  await editor.getByLabel("Notes", { exact: true }).fill("Updated Default notes");
  await save.click();
  await expect.poll(() => state.writes.length).toBe(1);
  expect(state.writes[0]).toMatchObject({
    is_default: 1,
    filters: dormant,
    position: 31,
    weight: 27,
    monitoring: 1,
    direct_url: "https://target.example/",
    notes: "Updated Default notes",
  });
  await page.goto("/flows/1");
  await expect(editor.getByRole("radio", { name: "Default", exact: true })).toBeChecked();
  await expect(editor.getByRole("button", { name: "Filters", exact: true })).toBeHidden();
  await editor.getByRole("radio", { name: "Regular", exact: true }).check();
  await expect(editor.getByLabel("Position", { exact: true })).toHaveValue("31");
  await expect(editor.getByLabel("Weight", { exact: true })).toHaveValue("27");
  await editor.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(editor.getByLabel("Filter configuration JSON")).toHaveValue(dormant);
  await expect(save).toBeDisabled();
  expect(state.writes).toHaveLength(1);
});

test("Default Flow exposes storage errors on Main with a reachable repair path", async ({ page }) => {
  const state = await editorApi(page, "flows", {
    is_default: 1,
    filters: " ".repeat(32769),
    position: -1,
    weight: 10001,
  });
  await page.goto("/flows/1");
  const editor = page.getByTestId("fullpage-entity-editor");
  const save = editor.getByRole("button", { name: "Save", exact: true });
  await expect(editor.getByRole("radio", { name: "Default", exact: true })).toBeChecked();
  await expect(editor.getByRole("alert")).toContainText("32768");
  await expect(editor.getByRole("alert")).toContainText("Regular");
  await expect(save).toBeDisabled();
  await editor.getByRole("radio", { name: "Regular", exact: true }).check();
  await editor.getByRole("button", { name: "Filters", exact: true }).click();
  await editor.getByTestId("flow-filters-add").click();
  await editor.getByRole("button", { name: "Main", exact: true }).click();
  await editor.getByRole("radio", { name: "Default", exact: true }).check();
  await expect(editor.getByRole("alert")).toContainText(/Position.*integer/i);
  await expect(editor.getByRole("alert")).toContainText("Regular");
  await editor.getByRole("radio", { name: "Regular", exact: true }).check();
  await editor.getByLabel("Position", { exact: true }).fill("17");
  await editor.getByRole("radio", { name: "Default", exact: true }).check();
  await expect(editor.getByRole("alert")).toContainText(/Weight.*integer/i);
  await editor.getByRole("radio", { name: "Regular", exact: true }).check();
  await editor.getByLabel("Weight", { exact: true }).fill("43");
  await editor.getByRole("radio", { name: "Default", exact: true }).check();
  await expect(save).toBeEnabled();
  expect(state.writes).toHaveLength(0);
});

test("#299 Flow tab count labels remain separated at mobile and desktop widths", async ({ page }) => {
  await editorApi(page, "flows", { filters: JSON.stringify({ country: ["US", "CA"] }) });
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/flows/1");
    const editor = page.getByTestId("fullpage-entity-editor");
    const filters = editor.getByRole("button", { name: "Filters", exact: true });
    const monitoring = editor.getByRole("button", { name: "Monitoring", exact: true });
    await expect(filters).toHaveText("Filters (1)");
    await expect(monitoring).toHaveText("Monitoring (0)");
    const tabs = await editor
      .getByRole("button", { name: /^(Main|Schema|Filters|Monitoring|Notes)$/ })
      .evaluateAll((buttons) =>
        buttons.map((button) => {
          const rect = button.getBoundingClientRect();
          return { text: button.textContent, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
        }),
      );
    expect(tabs).toHaveLength(5);
    for (const [index, tab] of tabs.entries()) {
      expect(tab.left, `${width}px ${tab.text} left edge`).toBeGreaterThanOrEqual(0);
      expect(tab.right, `${width}px ${tab.text} right edge`).toBeLessThanOrEqual(width);
      for (const other of tabs.slice(index + 1)) {
        const overlapWidth = Math.min(tab.right, other.right) - Math.max(tab.left, other.left);
        const overlapHeight = Math.min(tab.bottom, other.bottom) - Math.max(tab.top, other.top);
        expect(
          overlapWidth <= 0 || overlapHeight <= 0,
          `${width}px ${tab.text} overlaps ${other.text} by ${overlapWidth}×${overlapHeight}px`,
        ).toBe(true);
      }
    }
  }
});

test("#190 Filters expose trusted-input limits and disable provider-only choices with reasons", async ({ page }) => {
  await editorApi(page);
  await page.goto("/flows/1");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByTestId("flow-filters-add").click();
  const options = page.getByLabel("Filter type 1");
  await expect(options.locator('option[value="proxy"]')).toBeEnabled();
  await expect(options.locator('option[value="operator"]')).toBeDisabled();
  await expect(options.locator('option[value="connection_type"]')).toBeDisabled();
  await page.getByTestId("flow-filter-help-trigger").click();
  await expect(page.getByTestId("flow-filter-capabilities")).toContainText("provider");
  await expect(page.getByTestId("flow-filter-capabilities")).toContainText("will not match");
  await options.selectOption("proxy");
  await expect(page.getByLabel("Filter boolean quick 1")).toBeVisible();
  await page.getByLabel("Filter values 1").fill("true");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  await options.selectOption("sub_id_10");
  await page.getByLabel("Filter values 1").fill("slot-ten");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
});

for (const valueMode of ["OR", "AND"] as const) {
  test(`#190 Boolean ${valueMode} filters display and edit every stored value without discarding duplicates`, async ({
    page,
  }) => {
    const row = { type: "bot", values: ["true", "false"], mode: "IS", valueMode, match: "exact" };
    const state = await editorApi(page, "flows", {
      filters: JSON.stringify({ version: 2, mode: "AND", rows: [row] }),
    });
    await page.goto("/flows/1");
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    const values = page.getByLabel("Filter values 1");
    await expect(values).toHaveValue("true, false");
    await expect(page.getByLabel("Filter value relation 1")).toHaveValue(valueMode);
    await values.fill("false, true, false");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => state.writes.length).toBe(1);
    expect(JSON.parse(String(state.writes[0].filters)).rows).toEqual([{ ...row, values: ["false", "true", "false"] }]);
    await page.goto("/flows/1");
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    await expect(page.getByLabel("Filter values 1")).toHaveValue("false, true, false");
    await expect(page.getByLabel("Filter value relation 1")).toHaveValue(valueMode);
  });
}

test("#190 empty Boolean values are visibly ignored and can be cleared without becoming True", async ({ page }) => {
  const row = { type: "bot", values: [], mode: "IS_NOT", valueMode: "AND", match: "exact" };
  const state = await editorApi(page, "flows", {
    filters: JSON.stringify({ version: 2, mode: "AND", rows: [row] }),
  });
  await page.goto("/flows/1");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  const values = page.getByLabel("Filter values 1");
  await expect(values).toHaveValue("");
  await expect(page.getByTestId("flow-filter-row-1")).toContainText("This condition is ignored");
  await values.fill("true, false");
  await expect(page.getByTestId("flow-filter-row-1")).not.toContainText("This condition is ignored");
  await values.fill("invalid");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await values.fill("");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => state.writes.length).toBe(1);
  expect(JSON.parse(String(state.writes[0].filters)).rows).toEqual([row]);
});

test("#190 only known empty filters are labelled ignored while unknown empty rows still block Save", async ({
  page,
}) => {
  await editorApi(page, "flows", { filters: JSON.stringify({ bot: [], unknown_filter: [] }) });
  await page.goto("/flows/1");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(page.getByTestId("flow-filter-row-1")).toContainText("This condition is ignored");
  await expect(page.getByTestId("flow-filter-row-2")).not.toContainText("This condition is ignored");
  await expect(page.getByTestId("flow-filter-error-2")).toContainText("unknown filter");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
});

test("#190 safe mask help distinguishes arbitrary spans from single digits", async ({ page }) => {
  await editorApi(page);
  await page.goto("/flows/1");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByTestId("flow-filter-help-trigger").click();
  await expect(page.getByTestId("flow-filter-capabilities")).toContainText("* matches any span");
  await expect(page.getByTestId("flow-filter-capabilities")).toContainText("? matches one digit");
});

for (const context of ["standalone", "Campaign inline"] as const) {
  for (const draft of ["Parameter", "IP", "timezone"] as const) {
    test(`#190 ${context} keeps an incomplete ${draft} draft structured across Tabs and still validates Save`, async ({
      page,
    }) => {
      const inline = context === "Campaign inline";
      const state = await editorApi(page, inline ? "campaigns" : "flows");
      await page.goto(inline ? "/campaigns/1" : "/flows/1");
      if (inline) await page.getByRole("button", { name: "Create Flow", exact: true }).click();
      const editor = inline ? page.getByRole("dialog", { name: "Create Flow" }) : page;
      const save = editor.getByRole("button", { name: inline ? "Apply" : "Save", exact: true });
      if (inline) {
        await editor.getByLabel("Flow name", { exact: true }).fill("Draft fixture");
        await editor.getByRole("button", { name: "Schema", exact: true }).click();
        await editor.getByRole("radio", { name: "Direct URL", exact: true }).check();
        await editor.getByTestId("flow-direct-url").fill("https://draft.example/");
      }
      await expect(save).toBeEnabled();
      await editor.getByRole("button", { name: "Filters", exact: true }).click();
      await editor.getByTestId("flow-filters-add").click();
      const type = draft === "Parameter" ? "parameter" : draft === "IP" ? "ip" : "date";
      await editor.getByLabel("Filter type 1").selectOption(type);
      const value = draft === "Parameter" ? "campaign*" : draft === "IP" ? "999.0.0.1" : "2026-11-10";
      await editor.getByLabel("Filter values 1").fill(value);
      if (draft === "timezone") await editor.getByLabel("Filter timezone 1").fill("Invalid/Timezone");
      await expect(save).toBeDisabled();
      await editor.getByRole("button", { name: "Main", exact: true }).click();
      await editor.getByRole("button", { name: "Filters", exact: true }).click();
      await expect(editor.getByLabel("Filter configuration JSON")).toHaveCount(0);
      await expect(editor.getByLabel("Filter type 1")).toHaveValue(type);
      await expect(editor.getByLabel("Filter values 1")).toHaveValue(value);
      await expect(save).toBeDisabled();
      if (draft === "Parameter") {
        await expect(editor.getByLabel("Filter parameter 1")).toHaveValue("");
        await editor.getByLabel("Filter parameter 1").fill("creative");
      } else if (draft === "IP") await editor.getByLabel("Filter values 1").fill("192.0.2.1");
      else {
        await expect(editor.getByLabel("Filter timezone 1")).toHaveValue("Invalid/Timezone");
        await editor.getByLabel("Filter timezone 1").fill("Asia/Shanghai");
      }
      await expect(save).toBeEnabled();
      expect(state.writes).toHaveLength(0);
    });
  }
}

test("#190 Filters keep invalid and unavailable stored conditions visible and block saving", async ({ page }) => {
  await editorApi(page, "flows", {
    filters: JSON.stringify({ keyword: ["@regexp /vpn.*/"], operator: ["carrier"], unknown_filter: ["keep-me"] }),
  });
  await page.goto("/flows/1");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(page.getByLabel("Filter values 1")).toHaveValue("@regexp /vpn.*/");
  await expect(page.getByTestId("flow-filter-error-1")).toContainText("regular expressions");
  await expect(page.getByLabel("Filter values 2")).toHaveValue("carrier");
  await expect(page.getByTestId("flow-filter-error-2")).toContainText("Carrier identification is not available");
  await expect(page.getByTestId("flow-filter-error-3")).toContainText("unknown filter");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Remove filter 3", exact: true }).click();
  await page.getByRole("button", { name: "Remove filter 2", exact: true }).click();
  await page.getByLabel("Filter values 1").fill("vpn*");
  await page.getByLabel("Filter match 1").selectOption("mask");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
});

test("#190 Filters support date timezones, IP rules and three documented click-count windows", async ({ page }) => {
  const state = await editorApi(page);
  await page.goto("/flows/1");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByTestId("flow-filters-add").click();
  await page.getByLabel("Filter type 1").selectOption("date");
  await page.getByLabel("Filter values 1").fill("2026-11-01..2026-11-30");
  await page.getByLabel("Filter timezone 1").fill("Asia/Shanghai");
  await page.getByTestId("flow-filters-add").click();
  await page.getByLabel("Filter type 2").selectOption("ip");
  await page.getByLabel("Filter values 2").fill("192.0.2.0/24, 2001:db8::1-2001:db8::ff");
  await page.getByTestId("flow-filters-add").click();
  await page.getByLabel("Filter type 3").selectOption("limit_clicks");
  await page.getByLabel("Filter values 3").fill("1000");
  const window = page.getByLabel("Filter click window 3");
  await expect(window.locator("option")).toHaveCount(3);
  await window.selectOption("per_hour");
  await expect(page.getByTestId("flow-click-limit-help-3")).toContainText("60 minutes");
  await window.selectOption("rolling_24h");
  await window.selectOption("all_time");
  await expect(page.getByTestId("flow-click-limit-help-3")).toContainText("receipt-backed hourly history");
  await expect(page.getByTestId("flow-click-limit-help-3")).toContainText("Missing history cannot satisfy this limit");
  await expect(page.getByTestId("flow-click-limit-help-3")).toContainText("other OR filters can still match");
  await expect(page.getByTestId("flow-click-limit-help-3")).toContainText("soft limit");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => state.writes.length).toBe(1);
  const saved = JSON.parse(String(state.writes[0].filters));
  expect(saved.rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: "date", timezone: "Asia/Shanghai" }),
      expect.objectContaining({ type: "ip", values: ["192.0.2.0/24", "2001:db8::1-2001:db8::ff"] }),
      expect.objectContaining({ type: "limit_clicks", window: "all_time", values: ["1000"] }),
    ]),
  );
});

for (const entity of ["campaigns", "sources"] as const) {
  test(`#190 ${entity} save inbound aliases separately from existing outbound and API parameters`, async ({ page }) => {
    const outbound = JSON.stringify([{ name: "existing", value: "{keyword}" }]);
    const field = entity === "campaigns" ? "parameters" : "api_config";
    const state = await editorApi(page, entity, {
      [field]: outbound,
      inbound_parameters: JSON.stringify({ keyword: ["old_kw"] }),
    });
    await page.goto(`/${entity}/1`);
    if (entity === "campaigns") await page.getByRole("button", { name: "Parameters", exact: true }).click();
    const editor = page.getByTestId("inbound-parameters-editor");
    await expect(editor).toContainText("Campaign > Source > canonical > global");
    await expect(editor.getByLabel("Inbound field 1")).toHaveValue("keyword");
    await editor.getByLabel("Query parameter names 1").fill("invalid query name");
    const saves = page.getByRole("button", { name: "Save", exact: true });
    for (const save of await saves.all()) await expect(save).toBeDisabled();
    expect(state.writes).toHaveLength(0);
    await editor.getByLabel("Query parameter names 1").fill("campaign_kw, click_term");
    await editor.getByRole("button", { name: "Add inbound mapping", exact: true }).click();
    await editor.getByLabel("Inbound field 2").selectOption("sub_id_10");
    await editor.getByLabel("Query parameter names 2").fill("slot10");
    await page.getByRole("button", { name: "Save", exact: true }).first().click();
    await expect.poll(() => state.writes.length).toBe(1);
    expect(state.writes[0].inbound_parameters).toEqual({
      keyword: ["campaign_kw", "click_term"],
      sub_id_10: ["slot10"],
    });
    expect(state.writes[0][field]).toBe(outbound);
  });
}
