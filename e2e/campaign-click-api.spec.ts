import { expect, test, type Page, type Route } from "@playwright/test";
import { mockEntityApi, mockSettingsApi } from "./helpers";

// UI fixtures only; token authentication and persistence use real SQLite in backend tests.
const TOKEN = `cai1_${"a".repeat(43)}`;
type Status = { ok: true; enabled: boolean; has_token: boolean; issued_at: string | null };

async function setup(page: Page, initial?: Partial<Status>) {
  await mockEntityApi(page);
  await mockSettingsApi(page);
  await page.addInitScript(() => {
    Reflect.set(window, "copiedClickApiText", []);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          Reflect.get(window, "copiedClickApiText").push(text);
        },
      },
    });
  });
  let status: Status = { ok: true, enabled: false, has_token: false, issued_at: null, ...initial };
  let campaign = { id: "1", name: "Click API Campaign", state: "active", token: "legacy-inert-token" };
  const control = {
    actions: [] as string[],
    saves: [] as Record<string, unknown>[],
    gets: 0,
    clickRequests: 0,
    failRead: false,
    failWrite: false,
    hold: false,
    held: null as Route | null,
  };
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({ json: { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 } }),
  );
  await page.route("**/api/admin/campaigns/1", async (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON();
      control.saves.push(body);
      campaign = { ...campaign, ...body };
    }
    return route.fulfill({ json: { ok: true, row: campaign } });
  });
  await page.route("**/api/report/**", (route) => route.fulfill({ json: { ok: true, rows: [] } }));
  await page.route("**/api/admin/campaigns/*/click-api-token", async (route) => {
    if (route.request().method() === "GET") {
      control.gets += 1;
      return route.fulfill({
        status: control.failRead ? 503 : 200,
        json: control.failRead ? { ok: false, error: "Temporary read failure" } : status,
      });
    }
    const body = route.request().postDataJSON();
    expect(Object.keys(body)).toEqual(["action"]);
    control.actions.push(body.action);
    if (control.failWrite) return route.fulfill({ status: 503, json: { ok: false, error: `Do not display ${TOKEN}` } });
    if (control.hold) {
      control.held = route;
      return;
    }
    if (body.action === "rotate")
      status = { ok: true, enabled: true, has_token: true, issued_at: "2026-11-10T15:00:00.000Z" };
    else if (body.action === "disable") status = { ...status, enabled: false };
    else if (body.action === "revoke") status = { ...status, enabled: false, has_token: false };
    return route.fulfill({ json: { ...status, ...(body.action === "rotate" ? { token: TOKEN } : {}) } });
  });
  await page.route("**/click_api/**", async (route) => {
    control.clickRequests += 1;
    await route.abort();
  });
  return control;
}

test("#135 Click API generates a one-time token independently from Campaign Save", async ({ page }) => {
  const control = await setup(page);
  await page.goto("/campaigns/1");
  const panel = page.getByTestId("campaign-click-api");
  await expect(panel.getByRole("heading", { name: "Click API", exact: true })).toBeVisible();
  await expect(page.getByLabel("Token ({campaign})", { exact: true })).toHaveCount(0);
  await expect(panel.getByRole("status", { name: "Click API status" })).toHaveText("Disabled");
  await panel.getByRole("button", { name: "Generate token", exact: true }).click();
  await expect(panel.getByLabel("New Click API token", { exact: true })).toHaveValue(TOKEN);
  await expect(panel.getByRole("status", { name: "Click API status" })).toHaveText("Enabled");
  await expect(panel).toContainText("shown only once");
  await panel.getByRole("button", { name: "Copy token", exact: true }).click();
  await panel.getByRole("button", { name: "Copy API endpoint", exact: true }).click();
  const copied = await page.evaluate(() => Reflect.get(window, "copiedClickApiText") as string[]);
  expect(copied).toEqual([TOKEN, new URL("/click_api/v3", page.url()).href]);
  expect(control.actions).toEqual(["rotate"]);
  expect(control.saves).toHaveLength(0);
  expect(control.clickRequests).toBe(0);
  expect(page.url()).not.toContain(TOKEN);
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain(TOKEN);
  await expect(panel.getByLabel("Click API request example")).toHaveValue(/Authorization: Bearer <CAMPAIGN_API_TOKEN>/);
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect.poll(() => control.saves.length).toBe(1);
  expect(control.saves[0].token).toBe("legacy-inert-token");
  expect(JSON.stringify(control.saves[0])).not.toContain(TOKEN);
  expect(control.actions).toEqual(["rotate"]);
  await page.reload();
  await expect(panel.getByRole("status", { name: "Click API status" })).toHaveText("Enabled");
  await expect(panel.getByLabel("New Click API token", { exact: true })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Rotate token", exact: true })).toBeEnabled();
});

test("#135 Click API disables and revokes saved credentials without ordinary Save", async ({ page }) => {
  const control = await setup(page, { enabled: true, has_token: true, issued_at: "2026-11-10T15:00:00.000Z" });
  await page.goto("/campaigns/1");
  const panel = page.getByTestId("campaign-click-api");
  await panel.getByRole("button", { name: "Disable Click API", exact: true }).click();
  // #1546 起 disable/revoke 走共享危险操作确认框，确认后才发请求。
  await page.getByTestId("confirm-accept").click();
  await expect(panel.getByRole("status", { name: "Click API status" })).toHaveText("Disabled");
  await expect(panel.getByRole("button", { name: "Disable Click API", exact: true })).toBeDisabled();
  await panel.getByRole("button", { name: "Revoke token", exact: true }).click();
  await page.getByTestId("confirm-accept").click();
  await expect(panel.getByRole("button", { name: "Generate token", exact: true })).toBeEnabled();
  await expect(panel.getByRole("button", { name: "Revoke token", exact: true })).toBeDisabled();
  expect(control.actions).toEqual(["disable", "revoke"]);
  expect(control.saves).toHaveLength(0);
});

test("#135 Click API shows unavailable status and safely retries a metadata read", async ({ page }) => {
  const control = await setup(page);
  control.failRead = true;
  await page.goto("/campaigns/1");
  const panel = page.getByTestId("campaign-click-api");
  await expect(panel.getByRole("status", { name: "Click API status" })).toHaveText("Unavailable");
  await expect(panel.getByRole("button", { name: "Generate token", exact: true })).toBeDisabled();
  control.failRead = false;
  await panel.getByRole("button", { name: "Refresh Click API status", exact: true }).click();
  await expect(panel.getByRole("status", { name: "Click API status" })).toHaveText("Disabled");
  await expect(panel.getByRole("button", { name: "Generate token", exact: true })).toBeEnabled();
  expect(control.actions).toHaveLength(0);
});

test("#135 Click API keeps an unconfirmed write distinct from success and hides sensitive errors", async ({ page }) => {
  const control = await setup(page);
  control.failWrite = true;
  await page.goto("/campaigns/1");
  const panel = page.getByTestId("campaign-click-api");
  await panel.getByRole("button", { name: "Generate token", exact: true }).click();
  await expect(panel.getByRole("alert")).toContainText("could not be confirmed");
  await expect(panel).not.toContainText(TOKEN);
  await expect(panel.getByLabel("New Click API token", { exact: true })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Generate token", exact: true })).toBeDisabled();
  await panel.getByRole("button", { name: "Refresh Click API status", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Generate token", exact: true })).toBeEnabled();
  expect(control.actions).toEqual(["rotate"]);
});

test("#135 Click API prevents duplicate actions while a request is in flight", async ({ page }) => {
  const control = await setup(page);
  control.hold = true;
  await page.goto("/campaigns/1");
  const panel = page.getByTestId("campaign-click-api");
  await panel.getByRole("button", { name: "Generate token", exact: true }).click();
  await expect.poll(() => control.held !== null).toBe(true);
  await expect(panel.getByRole("button", { name: "Generating…", exact: true })).toBeDisabled();
  await expect(panel.getByRole("button", { name: "Refresh Click API status", exact: true })).toBeDisabled();
  expect(control.actions).toEqual(["rotate"]);
  await control.held!.fulfill({
    json: { ok: true, enabled: true, has_token: true, issued_at: "2026-11-10T15:00:00.000Z", token: TOKEN },
  });
  await expect(panel.getByLabel("New Click API token", { exact: true })).toHaveValue(TOKEN);
  await expect(panel.getByRole("button", { name: "Rotate token", exact: true })).toBeEnabled();
});

test("#135 a new Campaign must be saved before enabling Click API", async ({ page }) => {
  const control = await setup(page);
  await page.goto("/campaigns/new");
  const panel = page.getByTestId("campaign-click-api");
  await expect(panel).toContainText("Save this Campaign before enabling Click API");
  await expect(panel.getByRole("button", { name: "Generate token", exact: true })).toBeDisabled();
  expect(control.gets).toBe(0);
  expect(control.actions).toHaveLength(0);
});
