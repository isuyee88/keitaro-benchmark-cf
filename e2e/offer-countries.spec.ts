import { expect, test, type Page } from "@playwright/test";
import { mockBrandingApi, mockOfferCapacityApi, mockSettingsApi } from "./helpers";

async function fixture(page: Page, country: string | null) {
  let row: Record<string, unknown> = {
    id: "1",
    name: "Country note Offer",
    url: "https://offer.example",
    status: "paused",
    country,
  };
  const writes: Record<string, unknown>[] = [];
  const unexpected: string[] = [];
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
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/admin/auth/me")
      return route.fulfill({ json: { ok: true, sub: "admin", role: "administrator" } });
    if (path === "/api/runtime/currency") return route.fulfill({ json: { currency: "USD" } });
    if (path === "/api/admin/offers/1") {
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON();
        writes.push(body);
        row = { ...row, ...body };
      }
      return route.fulfill({ json: { ok: true, row } });
    }
    if (/^\/api\/admin\/(offers|networks|groups|sources)$/.test(path)) {
      const rows = path.endsWith("/offers") ? [row] : [];
      return route.fulfill({ json: { ok: true, rows, total: rows.length } });
    }
    if (path === "/api/report/over") return route.fulfill({ json: { ok: true, rows: [] } });
    unexpected.push(`${route.request().method()} ${path}`);
    return route.fulfill({ status: 501, json: { ok: false, error: "Unmocked request" } });
  });
  // Offer 编辑器 Main tab 读取实时容量；放在 catch-all 之后注册，避免被记为 unexpected。
  await mockOfferCapacityApi(page);
  await mockBrandingApi(page);
  await mockSettingsApi(page);
  await page.goto("/offers/1");
  await page.getByTestId("entity-modal").getByRole("button", { name: "Settings", exact: true }).click();
  return { writes, unexpected };
}

test("#293 Offer country notes show names, preserve unknown codes, save and clear through the shared selector", async ({
  page,
}) => {
  const state = await fixture(page, '["US","ZZ"]');
  const dialog = page.getByTestId("entity-modal");
  await expect(dialog).toContainText("United States (US)");
  await expect(dialog).toContainText("ZZ (Unknown country)");
  await expect(dialog).toContainText("Notes only");
  await page.getByRole("searchbox", { name: "Search Countries", exact: true }).fill("Germany");
  await page.getByRole("listbox", { name: "Countries", exact: true }).selectOption("DE");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.writes[0].country).toBe('["US","ZZ","DE"]');
  await page.getByRole("link", { name: "Country note Offer", exact: true }).click();
  await dialog.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(dialog).toContainText("Germany (DE)");
  await dialog.getByRole("button", { name: "Clear Countries", exact: true }).click();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.writes[1].country).toBe("[]");
  expect(state.unexpected).toEqual([]);
});

test("#293 malformed historical country notes retain the raw value until explicitly repaired", async ({ page }) => {
  const state = await fixture(page, '{"old":"US"}');
  const dialog = page.getByTestId("entity-modal");
  await expect(dialog.getByRole("alert")).toContainText("original JSON");
  const raw = dialog.getByRole("textbox", { name: "Countries JSON (repair)", exact: true });
  await expect(raw).toHaveValue('{"old":"US"}');
  await dialog.getByRole("button", { name: "Notes", exact: true }).click();
  await dialog.getByLabel("Notes", { exact: true }).fill("Preserve legacy data");
  await dialog.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(raw).toHaveValue('{"old":"US"}');
  expect(state.writes).toEqual([]);
  await raw.fill('["CA"]');
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog).toContainText("Canada (CA)");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.writes[0]).toMatchObject({ country: '["CA"]', notes: "Preserve legacy data" });
  expect(state.unexpected).toEqual([]);
});

test("#293 absent country notes stay absent when another Offer field changes", async ({ page }) => {
  const state = await fixture(page, null);
  const dialog = page.getByTestId("entity-modal");
  await expect(page.getByRole("searchbox", { name: "Search Countries", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Notes", exact: true }).click();
  await dialog.getByLabel("Notes", { exact: true }).fill("No country restrictions implied");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.writes[0].country).toBeNull();
  expect(state.unexpected).toEqual([]);
});
