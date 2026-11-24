import { expect, test, type Page } from "@playwright/test";

interface Row {
  id: string;
  name: string;
  state: string;
  source_id: string;
  group_name: string;
  clicks?: number;
}

const ROWS: Row[] = Array.from({ length: 60 }, (_, index) => ({
  id: String(index + 1),
  name:
    index === 0
      ? "landing-compat-prepare-df72f364b921e7526a9f-inactiveCampaign"
      : `Campaign ${String(index + 1).padStart(2, "0")}`,
  state: index % 2 === 0 ? "active" : "inactive",
  source_id: index % 3 === 0 ? "7" : "8",
  group_name: index % 4 === 0 ? "Group A" : "Group B",
}));

const SOURCES = [
  { id: "7", name: "Source Seven" },
  { id: "8", name: "Source Eight" },
];
const GROUPS = [
  { id: "1", name: "Group A" },
  { id: "2", name: "Group B" },
];

async function mockApi(page: Page) {
  const listRequests: URL[] = [];

  // Catch-all first (Playwright routes are LIFO; specifics below win).
  await page.route("**/api/**", (route) =>
    route.fulfill({ json: { ok: true, rows: [], total: 0, settings: {}, assets: { logo: null, favicon: null } } }),
  );
  await page.route("**/api/branding**", (route) => route.fulfill({ json: { ok: true, logo: null, favicon: null } }));
  await page.route("**/api/admin/branding**", (route) =>
    route.fulfill({ json: { ok: true, assets: { logo: null, favicon: null }, limits: {} } }),
  );
  await page.route("**/api/health", (route) =>
    route.fulfill({ json: { ok: true, status: "ok", environment: "test", db: "ok", version: "test" } }),
  );
  await page.route("**/api/admin/auth/me**", (route) => route.fulfill({ json: { ok: true, sub: "admin" } }));

  await page.route("**/api/admin/sources?**", (route) =>
    route.fulfill({ json: { ok: true, rows: SOURCES, total: SOURCES.length } }),
  );
  await page.route("**/api/admin/groups?**", (route) =>
    route.fulfill({ json: { ok: true, rows: GROUPS, total: GROUPS.length } }),
  );
  await page.route("**/api/admin/flows?**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        total: 3,
        rows: [
          { id: "f1", campaign_id: "1", name: "Flow 1" },
          { id: "f2", campaign_id: "1", name: "Flow 2" },
          { id: "f3", campaign_id: "2", name: "Flow 3" },
        ],
      },
    }),
  );
  await page.route("**/api/report/over**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        rows: ROWS.slice(0, 3).map((row, index) => ({
          campaignId: row.id,
          clicks: 10 + index,
          uniques: 3 + index,
          conversions: 2,
          revenue: 12.5,
          cost: 5,
          profit: 7.5,
          roi: 1.5,
          cr: 0.2,
          epc: 1.25,
          payout: 12.5,
          sales: 1,
          leads: 1,
          rejected: 0,
        })),
      },
    }),
  );

  await page.route(/\/api\/admin\/campaigns(\?|$)/, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const url = new URL(route.request().url());
    listRequests.push(url);
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    const state = url.searchParams.get("state") ?? "";
    const group = url.searchParams.get("group") ?? "";
    const source = url.searchParams.get("source") ?? "";
    const limit = Number(url.searchParams.get("limit") ?? 25);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const filtered = ROWS.filter(
      (row) =>
        (!q || row.name.toLowerCase().includes(q)) &&
        (!state || row.state === state) &&
        (!group || row.group_name === group) &&
        (!source || row.source_id === source),
    );
    return route.fulfill({
      json: { ok: true, total: filtered.length, rows: filtered.slice(offset, offset + limit) },
    });
  });

  await page.route("**/api/admin/tracking-links", (route) =>
    route.fulfill({
      json: { ok: true, url: "https://t.demo.example/c/1", token: null, campaignId: "1", offerId: "", issuedAt: "" },
    }),
  );
  await page.route("**/api/admin/campaigns/bulk-group", (route) =>
    route.fulfill({ json: { ok: true, updated: 1, failed: [] } }),
  );
  await page.route("**/api/admin/exports", (route) =>
    route.fulfill({ status: 201, json: { ok: true, row: { id: "1", file_name: "campaigns.csv" } } }),
  );

  return { listRequests };
}

test.describe("campaigns page", () => {
  test.beforeEach(async ({ page }) => {
    await mockApi(page);
  });

  test("Toolbar exposes create, groups, search, filters, date, refresh, columns and export", async ({ page }) => {
    await page.goto("/campaigns-mantine");
    await expect(page.getByTestId("campaigns-create")).toHaveAttribute("href", "/campaigns/new");
    await expect(page.getByTestId("campaigns-groups")).toHaveAttribute("href", "/groups");
    await expect(page.getByTestId("campaigns-search")).toBeVisible();
    await expect(page.getByTestId("campaigns-filter-state")).toBeVisible();
    await expect(page.getByTestId("campaigns-filter-group")).toBeVisible();
    await expect(page.getByTestId("campaigns-filter-source")).toBeVisible();
    await expect(page.getByTestId("campaigns-date-range")).toBeVisible();
    await expect(page.getByTestId("campaigns-refresh")).toBeVisible();
    await expect(page.getByTestId("campaigns-columns")).toBeVisible();
    await expect(page.getByTestId("campaigns-export")).toBeVisible();
  });

  test("Search updates the request and survives reload via URL", async ({ page }) => {
    const { listRequests } = await mockApi(page);
    await page.goto("/campaigns-mantine");
    await expect(page.getByTestId("campaigns-table")).toBeVisible();
    await page.getByTestId("campaigns-search").getByRole("textbox").fill("Campaign 12");
    await expect.poll(() => listRequests.some((url) => url.searchParams.get("q") === "Campaign 12")).toBe(true);
    await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe("Campaign 12");
    await page.reload();
    await expect(page.getByTestId("campaigns-search").getByRole("textbox")).toHaveValue("Campaign 12");
    await expect(page.getByTestId("campaigns-table")).toContainText("Campaign 12");
  });

  test("State, group and source filters are reflected in the URL", async ({ page }) => {
    await page.goto("/campaigns-mantine");
    await page.getByTestId("campaigns-filter-state").getByRole("combobox").click();
    await page.getByRole("option", { name: "active", exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("state")).toBe("active");

    await page.getByTestId("campaigns-filter-group").getByRole("combobox").click();
    await page.getByRole("option", { name: "Group A", exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("group")).toBe("Group A");

    await page.getByTestId("campaigns-filter-source").getByRole("combobox").click();
    await page.getByRole("option", { name: "Source Seven", exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("source")).toBe("7");
  });
});