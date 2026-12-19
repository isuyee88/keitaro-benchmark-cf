import { expect, test, type Page } from "@playwright/test";
import { mockSettingsApi } from "./helpers";

type Source = Record<string, unknown>;

async function mockSourceApi(page: Page, initial?: Source, rejectFirstSave = false) {
  let row: Source | undefined = initial;
  let rejectSave = rejectFirstSave;
  const writes: Source[] = [];
  const unexpected: string[] = [];
  await mockSettingsApi(page);
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/branding") return route.fulfill({ json: { ok: true, logo: null, favicon: null } });
    if (path === "/api/admin/bootstrap")
      return route.fulfill({
        json: {
          ok: true,
          me: { ok: true, sub: "admin", role: "administrator" },
          currency: "USD",
          timezone: "Asia/Shanghai",
          customMetrics: [],
        },
      });
    if (path === "/api/admin/notifications")
      return route.fulfill({ json: { ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] } });
    if (path === "/api/runtime/currency") return route.fulfill({ json: { ok: true, currency: "USD" } });
    if (path.startsWith("/api/admin/settings")) return route.fallback();
    if (path === "/api/admin/auth/me")
      return route.fulfill({ json: { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 } });
    if (path === "/api/admin/groups")
      return route.fulfill({ json: { ok: true, rows: [], total: 0, limit: 50, offset: 0 } });
    if (path.startsWith("/api/report/")) return route.fulfill({ json: { ok: true, rows: [] } });
    if (path === "/api/rum") return route.fulfill({ json: { ok: true } });
    // #1546 起 Source 编辑器会加载 Cost Auto-Sync Connector；缺桩会阻断保存。
    if (/^\/api\/admin\/sources\/(?:new|7)\/cost-connector$/.test(path))
      return route.fulfill({ json: { ok: true, connector: null } });
    if (/^\/api\/admin\/sources(?:\/7)?$/.test(path)) {
      if (["POST", "PUT"].includes(request.method())) {
        const body = request.postDataJSON() as Source;
        writes.push(body);
        if (rejectSave) {
          rejectSave = false;
          return route.fulfill({ status: 503, json: { ok: false, error: "Source save unavailable" } });
        }
        row = { id: "7", created_at: "", updated_at: "", ...row, ...body };
        return route.fulfill({ status: request.method() === "POST" ? 201 : 200, json: { ok: true, row } });
      }
      return route.fulfill({
        json: path.endsWith("/7")
          ? { ok: true, row }
          : { ok: true, rows: row ? [row] : [], total: row ? 1 : 0, limit: 50, offset: 0 },
      });
    }
    unexpected.push(`${request.method()} ${path}`);
    return route.fulfill({ status: 500, json: { ok: false, error: "Unmocked request" } });
  });
  return { writes, unexpected };
}

test("#295 Source status choices survive a failed save, reopen and explicit clearing", async ({ page }) => {
  const api = await mockSourceApi(page, undefined, true);
  await page.goto("/sources/new");
  await page.getByLabel("Name", { exact: true }).fill("Scoped Source");
  await page.getByLabel("S2S postback URL", { exact: true }).fill("https://source.example/pb");
  const scope = page.getByRole("group", { name: "Send only statuses", exact: true });
  await scope.getByRole("checkbox", { name: "Sale", exact: true }).check();
  await scope.getByRole("checkbox", { name: "Lead", exact: true }).check();
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const formError = page.getByTestId("entity-form-error");
  await expect(formError).toContainText("Server error. Please try again later.");
  await expect(formError).not.toContainText("Source save unavailable");
  await expect(scope.getByRole("checkbox", { name: "Sale", exact: true })).toBeChecked();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Scoped Source");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page).toHaveURL(/\/sources$/);
  expect(JSON.parse(String(api.writes[1].s2s_statuses))).toEqual(["sale", "lead"]);

  await page.goto("/sources/7");
  await expect(scope.getByRole("checkbox", { name: "Sale", exact: true })).toBeChecked();
  await expect(scope.getByRole("checkbox", { name: "Lead", exact: true })).toBeChecked();
  await scope.getByRole("checkbox", { name: "Sale", exact: true }).uncheck();
  await scope.getByRole("checkbox", { name: "Lead", exact: true }).uncheck();
  await expect(scope).toContainText("No selection sends every status");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  // 编辑保存后停留在详情页（#1148 E3 起整页编辑器不再自动返回列表）。
  await expect.poll(() => api.writes.length).toBe(3);
  await expect(page).toHaveURL(/\/sources\/7$/);
  expect(JSON.parse(String(api.writes[2].s2s_statuses))).toEqual([]);
  await page.goto("/sources/7");
  await expect(scope.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await expect(page.getByLabel("S2S postback URL", { exact: true })).toHaveValue("https://source.example/pb");
  expect(api.unexpected).toEqual([]);
});

test("#295 legacy Source has an unrestricted scope and preserves its URL when edited", async ({ page }) => {
  const api = await mockSourceApi(page, {
    id: "7",
    name: "Legacy Source",
    status: "active",
    type: "manual",
    s2s_postback: "https://source.example/legacy",
    s2s_statuses: null,
  });
  await page.goto("/sources/7");
  const scope = page.getByRole("group", { name: "Send only statuses", exact: true });
  await expect(scope).toBeVisible();
  await expect(scope.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await scope.getByTestId("status-toggle-rejected").check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => api.writes.length).toBe(1);
  await expect(page).toHaveURL(/\/sources\/7$/);
  expect(api.writes[0]).toMatchObject({ s2s_postback: "https://source.example/legacy", s2s_statuses: '["rejected"]' });
  expect(api.unexpected).toEqual([]);
});

test("#295 malformed saved status scope is visible and cannot silently become unrestricted", async ({ page }) => {
  const api = await mockSourceApi(page, {
    id: "7",
    name: "Broken Scope",
    status: "active",
    type: "manual",
    s2s_postback: "https://source.example/pb",
    s2s_statuses: '["unknown"]',
  });
  await page.goto("/sources/7");
  await expect(page.getByRole("group", { name: "Send only statuses", exact: true }).getByRole("alert")).toContainText(
    "Invalid saved status scope",
  );
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  expect(api.writes).toEqual([]);
  await page.getByRole("button", { name: "Reset status scope", exact: true }).click();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => api.writes.length).toBe(1);
  await expect(page).toHaveURL(/\/sources\/7$/);
  expect(api.writes[0].s2s_statuses).toBe("[]");
  expect(api.unexpected).toEqual([]);
});

test("Source exposes its saved lifecycle status and preserves a pause when reopening", async ({ page }) => {
  const api = await mockSourceApi(page, {
    id: "7",
    name: "Lifecycle Source",
    status: "active",
    type: "manual",
    s2s_postback: "https://source.example/pb",
    s2s_statuses: null,
  });
  await page.goto("/sources/7");
  const status = page.getByRole("combobox", { name: "Status", exact: true });
  await expect(status).toHaveValue("active");
  await status.selectOption("paused");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => api.writes.length).toBe(1);
  await expect(page).toHaveURL(/\/sources\/7$/);
  expect(api.writes[0]).toMatchObject({ status: "paused", s2s_postback: "https://source.example/pb" });
  await page.goto("/sources/7");
  await expect(status).toHaveValue("paused");
  expect(api.unexpected).toEqual([]);
});
