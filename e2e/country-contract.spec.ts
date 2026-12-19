import { expect, test, type Page, type Route } from "@playwright/test";
import { mockBrandingApi, mockCampaignClickApiMetadata, mockSettingsApi } from "./helpers";
import { COUNTRY_CODES } from "../shared/countries";

// #1549 follow-up：Geo profiles / CountrySelect 已双语化，本 spec 的断言沿用英文文案，固定 en-US。
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
});

type Row = Record<string, unknown>;

async function fixture(page: Page, countries: string[] = ["US", "CA"]) {
  const unexpected: string[] = [];
  await page.route("**/api/**", (route) => {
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
    if (new URL(route.request().url()).pathname === "/api/rum") return route.fulfill({ json: { ok: true } });
    unexpected.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
    return route.fulfill({ status: 503, json: { ok: false, error: "Unmocked API request" } });
  });
  await mockBrandingApi(page);
  await mockCampaignClickApiMetadata(page);
  const settings = await mockSettingsApi(page, {
    geo_profiles: { items: [{ id: "legacy", name: "Legacy countries", countries }] },
  });
  let failSave = false;
  await page.route("**/api/admin/settings/geo_profiles", (route) =>
    failSave
      ? route.fulfill({ status: 503, json: { ok: false, error: "Temporary country save failure" } })
      : route.fallback(),
  );
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({ json: { ok: true, sub: "admin", exp: 9999999999 } }),
  );
  await page.route("**/api/runtime/currency", (route) => route.fulfill({ json: { ok: true, currency: "USD" } }));
  await page.route("**/api/runtime/geo-profiles", (route) =>
    route.fulfill({ json: { ok: true, items: settings.data.settings.geo_profiles.items } }),
  );
  await page.route("**/api/admin/flows/*/monitoring-tasks**", (route) =>
    route.fulfill({ json: { ok: true, tasks: [] } }),
  );
  const flow: Row = {
    id: "1",
    name: "Country flow",
    campaign_id: "1",
    campaign_count: 1,
    state: "inactive",
    schema_type: "redirect",
    direct_url: "https://target.example/",
    filters: '{"country":["FR"]}',
    schema_rows: [],
    schema_revision: "current",
    runtime_revision: "current",
    landing_offer_mode: "paired",
    landing_pool: [],
    offer_pool: [],
  };
  const writes: Row[] = [];
  const entity = (route: Route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/admin/flows/1") {
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON() as Row;
        writes.push(body);
        Object.assign(flow, body);
      }
      return route.fulfill({ json: { ok: true, row: flow } });
    }
    if (url.pathname === "/api/admin/campaigns/1")
      return route.fulfill({ json: { ok: true, row: { id: "1", name: "Country campaign", state: "active" } } });
    const rows =
      url.pathname === "/api/admin/flows"
        ? [flow]
        : url.pathname === "/api/admin/campaigns"
          ? [{ id: "1", name: "Country campaign", state: "active" }]
          : [];
    return route.fulfill({ json: { ok: true, rows, total: rows.length, limit: 50, offset: 0 } });
  };
  await page.route(
    /\/api\/admin\/(campaigns|offers|flows|landings|sources|networks|domains|groups)(\/1)?(\?.*)?$/,
    entity,
  );
  await page.route("**/api/report/over**", (route) => route.fulfill({ json: { ok: true, rows: [] } }));
  return {
    settings,
    writes,
    unexpected,
    setFailSave: (value: boolean) => {
      failSave = value;
    },
  };
}

async function choose(page: Page, code: string) {
  const input = page.getByRole("searchbox", { name: "Search Countries", exact: true });
  await input.fill(code);
  await page.getByRole("listbox", { name: "Countries", exact: true }).selectOption(code);
  await input.fill("");
}

test("Geo profiles display names, save codes and insert into a saveable Flow within the same SPA", async ({ page }) => {
  const state = await fixture(page);
  await page.goto("/flows/1");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(page.getByLabel("Insert from a list 1")).toContainText("Legacy countries");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByTestId("app-nav-maintenance").click();
  await page.getByTestId("app-sidebar").locator('a[href="/maintenance/geo-profiles"]').click();
  await expect(page.getByTestId("geo-profiles-table")).toContainText("United States, Canada");
  await page.getByTestId("geo-profile-create").click();
  const dialog = page.getByRole("dialog", { name: "Geo profile", exact: true });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("DACH");
  for (const code of ["DE", "AT", "CH"]) await choose(page, code);
  await dialog.screenshot({ path: ".gstack/gallery-analogy-20261113/country-selection.png" });
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page
    .getByTestId("geo-profiles-table")
    .screenshot({ path: ".gstack/gallery-analogy-20261113/geo-profile-country-names.png" });
  const saved = state.settings.saves.at(-1) as {
    key: string;
    value: { items: Array<{ name: string; countries: string[] }> };
  };
  expect(saved.value.items.at(-1)).toMatchObject({ name: "DACH", countries: ["DE", "AT", "CH"] });
  await page.goBack();
  await page.getByRole("link", { name: "Country flow", exact: true }).click();
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByLabel("Insert from a list 1").selectOption({ label: "DACH" });
  await expect(page.getByLabel("Filter values 1")).toHaveValue("FR, DE, AT, CH");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => state.writes.length).toBe(1);
  expect(JSON.parse(String(state.writes[0].filters)).rows[0].values).toEqual(["FR", "DE", "AT", "CH"]);
  // 编辑保存后停留在 Flow 编辑器（#1148 E3 起不再自动返回列表）；显式回列表再重开验证持久化。
  await page.getByTestId("app-sidebar").locator('a[href="/flows"]').click();
  await page.getByRole("link", { name: "Country flow", exact: true }).click();
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(page.getByLabel("Filter values 1")).toHaveValue("FR, DE, AT, CH");
  expect(state.unexpected).toEqual([]);
});

test("Flow insertion rejects profiles exceeding the condition limit without truncating the group", async ({ page }) => {
  const state = await fixture(page, COUNTRY_CODES.slice(0, 51));
  await page.goto("/flows/1");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByLabel("Insert from a list 1").selectOption("legacy");
  await expect(page.getByTestId("flow-filters-editor").getByRole("alert")).toContainText("50 country values");
  await expect(page.getByLabel("Filter values 1")).toHaveValue("FR");
  await page.getByTestId("flow-filters-editor").screenshot({
    path: ".gstack/gallery-analogy-20261113/country-profile-limit.png",
  });
  expect(state.unexpected).toEqual([]);
});

test("country search, keyboard selection, explicit clear and cancel preserve the saved selection", async ({ page }) => {
  const state = await fixture(page);
  await page.goto("/maintenance/geo-profiles");
  await page.getByRole("button", { name: "Legacy countries", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Geo profile", exact: true });
  const search = dialog.getByRole("searchbox", { name: "Search Countries", exact: true });
  await search.fill("No country named Atlantis");
  await expect(dialog.getByRole("status")).toHaveText("No unselected countries match.");
  await search.fill("Germany");
  const choices = dialog.getByRole("listbox", { name: "Countries", exact: true });
  await choices.focus();
  await choices.press("ArrowDown");
  await expect(dialog).toContainText("Germany (DE)");
  await dialog.getByRole("button", { name: "Clear Countries", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Legacy countries", exact: true }).click();
  await expect(dialog).toContainText("United States (US)");
  await expect(dialog).toContainText("Canada (CA)");
  expect(state.settings.saves).toEqual([]);
  expect(state.unexpected).toEqual([]);
});

test("country selection retains unknown legacy values, supports removal and keeps draft after failed save", async ({
  page,
}) => {
  const state = await fixture(page, ["United States", "ZZ", "Atlantis"]);
  await page.goto("/maintenance/geo-profiles");
  await expect(page.getByTestId("geo-profiles-table")).toContainText("ZZ (Unknown country)");
  await page.getByRole("button", { name: "Legacy countries", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Geo profile", exact: true });
  await expect(dialog).toContainText("United States (US)");
  await expect(dialog).toContainText("Atlantis (Unknown country)");
  await dialog.screenshot({ path: ".gstack/gallery-analogy-20261113/country-unknown-legacy.png" });
  await choose(page, "DE");
  state.setFailSave(true);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Temporary country save failure");
  await expect(dialog).toContainText("Germany (DE)");
  await expect(dialog).toContainText("ZZ (Unknown country)");
  state.setFailSave(false);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  const saved = state.settings.saves.at(-1) as { value: { items: Array<{ countries: string[] }> } };
  expect(saved.value.items[0].countries).toEqual(["US", "ZZ", "Atlantis", "DE"]);
  await page.getByRole("button", { name: "Legacy countries", exact: true }).click();
  await dialog.getByRole("button", { name: "Remove country Atlantis", exact: true }).click();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Legacy countries", exact: true }).click();
  await expect(dialog).toContainText("Atlantis (Unknown country)");
  expect(state.unexpected).toEqual([]);
});

test("Flow insertion rejects an entire profile with unknown countries and preserves the existing condition", async ({
  page,
}) => {
  const state = await fixture(page, ["United States", "Atlantis"]);
  await page.goto("/flows/1");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByLabel("Insert from a list 1").selectOption("legacy");
  await expect(page.getByTestId("flow-filters-editor").getByRole("alert")).toContainText("Unknown country");
  await expect(page.getByLabel("Filter values 1")).toHaveValue("FR");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  expect(state.unexpected).toEqual([]);
});
