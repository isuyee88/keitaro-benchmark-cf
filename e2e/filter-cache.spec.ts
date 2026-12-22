import { expect, test, type Page } from "@playwright/test";
import { mockSettingsApi, seedLocale } from "./helpers";

type Row = Record<string, unknown> & { id: string; name: string };

async function fixture(page: Page) {
  await seedLocale(page);
  const unexpected: string[] = [];
  const store: Record<string, Row[]> = {
    offers: [
      {
        id: "o1",
        name: "Original offer",
        url: "https://offer.example.test",
        network_id: "n1",
        country: '["US"]',
        status: "active",
      },
    ],
    sources: [{ id: "s1", name: "Original source", status: "active" }],
    networks: [{ id: "n1", name: "Original network", status: "active" }],
    campaigns: [],
    groups: [],
    domains: [],
    landings: [],
    flows: [],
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
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();
    if (path === "/api/admin/auth/me")
      return route.fulfill({ json: { ok: true, sub: "admin", role: "administrator" } });
    if (path === "/api/health") return route.fulfill({ json: { ok: true } });
    if (path === "/api/branding") return route.fulfill({ json: { ok: true, branding: {} } });
    if (path === "/api/runtime/currency") return route.fulfill({ json: { currency: "USD" } });
    if (path === "/api/admin/clicks" || path === "/api/admin/conversions")
      return route.fulfill({ json: { ok: true, rows: [], has_more: false, next_before: null } });
    if (path === "/api/report/over" || path === "/api/report/networks")
      return route.fulfill({ json: { ok: true, rows: [] } });
    if (path === "/api/rum") return route.fulfill({ json: { ok: true } });
    // #1546 起 Source/Network 编辑器会加载 Cost Auto-Sync Connector 配置；缺桩会让保存被阻断。
    if (/^\/api\/admin\/sources\/[^/]+\/cost-connector$/.test(path))
      return route.fulfill({ json: { ok: true, connector: null } });
    if (/^\/api\/admin\/networks\/[^/]+\/connector$/.test(path))
      return route.fulfill({ json: { ok: true, connector: null } });
    const entity = path.match(
      /^\/api\/admin\/(offers|sources|networks|campaigns|groups|domains|landings|flows)(?:\/([^/]+))?$/,
    );
    if (entity) {
      const [, name, id] = entity;
      if (id) {
        const row = store[name].find((item) => item.id === id);
        if (!row) return route.fulfill({ status: 404, json: { ok: false, error: "not found" } });
        if (method === "PUT") {
          const next = { ...row, ...route.request().postDataJSON() };
          store[name] = store[name].map((item) => (item.id === id ? next : item));
          return route.fulfill({ json: { ok: true, row: next } });
        }
        if (method === "GET") return route.fulfill({ json: { ok: true, row } });
      } else if (method === "POST") {
        const row = { ...route.request().postDataJSON(), id: `${name}-new` } as Row;
        store[name] = [...store[name], row];
        return route.fulfill({ status: 201, json: { ok: true, row } });
      } else if (method === "GET") {
        const search = (url.searchParams.get("q") ?? "").toLowerCase();
        const rows = store[name].filter((row) => row.name.toLowerCase().includes(search));
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const limit = Number(url.searchParams.get("limit") ?? 100);
        return route.fulfill({ json: { ok: true, rows: rows.slice(offset, offset + limit), total: rows.length } });
      }
    }
    unexpected.push(`${method} ${path}`);
    return route.fulfill({ status: 501, json: { ok: false, error: "unmocked request" } });
  });
  await mockSettingsApi(page);
  return { store, unexpected };
}

async function openFilter(page: Page, field: string) {
  await page.getByTestId("filters").click();
  const dialog = page.getByRole("dialog", { name: "Filters", exact: true });
  await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
  await dialog.getByLabel("Filter field 1", { exact: true }).selectOption(field);
  return dialog;
}

async function returnToLog(page: Page, path: "clicks" | "conversions") {
  // Reports 分组在日志页默认展开；从实体页返回时仍可能保持展开，无条件点击会把它折叠。
  const reports = page.getByTestId("app-nav-reports");
  if ((await reports.getAttribute("aria-expanded")) !== "true") await reports.click();
  await page.getByTestId("app-sidebar").locator(`a[href="/reports/${path}"]`).click();
}

for (const config of [
  {
    entity: "offers",
    field: "offerId",
    id: "o1",
    old: "Original offer",
    label: "Offer name",
    log: "clicks",
  },
  {
    entity: "sources",
    field: "sourceId",
    id: "s1",
    old: "Original source",
    label: "Name",
    log: "conversions",
  },
  {
    entity: "networks",
    field: "affiliateNetworkId",
    id: "n1",
    old: "Original network",
    label: "Name",
    log: "clicks",
  },
] as const) {
  test(`#209 ${config.entity} filter options refresh immediately after SPA rename`, async ({ page }) => {
    const state = await fixture(page);
    await page.goto(`/reports/${config.log}`);
    const dialog = await openFilter(page, config.field);
    const selected = dialog.getByLabel("Filter value 1", { exact: true });
    await expect(selected.locator(`option[value="${config.id}"]`)).toContainText(config.old);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByTestId("app-sidebar").locator(`a[href="/${config.entity}"]`).click();
    await page.getByRole("link", { name: config.old, exact: true }).click();
    await page.getByLabel(config.label, { exact: true }).fill(`Renamed ${config.entity}`);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByTestId("entity-modal")).toHaveCount(0);
    expect(state.store[config.entity][0].name).toBe(`Renamed ${config.entity}`);
    await returnToLog(page, config.log);
    const reopened = await openFilter(page, config.field);
    await expect(
      reopened.getByLabel("Filter value 1", { exact: true }).locator(`option[value="${config.id}"]`),
    ).toHaveText(`Renamed ${config.entity} (${config.id})`);
    expect(state.unexpected).toEqual([]);
  });
}

test("#209 new Source appears in a previously loaded conversion filter without reload", async ({ page }) => {
  const state = await fixture(page);
  await page.goto("/reports/conversions");
  const dialog = await openFilter(page, "sourceId");
  await expect(dialog.getByLabel("Filter value 1", { exact: true }).locator('option[value="s1"]')).toBeAttached();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByTestId("app-sidebar").locator('a[href="/sources"]').click();
  await page.getByTestId("object-create").click();
  await page.getByLabel("Name", { exact: true }).fill("New filter source");
  // MantineEntityList 的新建入口是整页编辑器（`/sources/new`），不再使用 entity-modal。
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page).toHaveURL(/\/sources$/);
  expect(state.store.sources).toHaveLength(2);
  await returnToLog(page, "conversions");
  const reopened = await openFilter(page, "sourceId");
  await expect(
    reopened.getByLabel("Filter value 1", { exact: true }).locator('option[value="sources-new"]'),
  ).toHaveText("New filter source (sources-new)");
  expect(state.unexpected).toEqual([]);
});
