import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

const OFFERS = Array.from({ length: 30 }, (_, index) => ({
  id: String(index + 1),
  name: index === 0 ? "Offer One" : `Offer ${String(index + 1).padStart(2, "0")}`,
  status: index % 2 === 0 ? "active" : "paused",
  group_name: index % 2 === 0 ? "Group A" : "Group B",
  network_id: index % 3 === 0 ? "n1" : "n2",
  country: "US",
  url: `https://offer.example/${index + 1}`,
  payout: 1,
}));

async function mockApi(page: Page) {
  const listRequests: URL[] = [];
  const bulkBodies: unknown[] = [];
  const exportBodies: unknown[] = [];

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
  await page.route("**/api/report/networks**", (route) => route.fulfill({ json: { ok: true, rows: [] } }));
  await page.route("**/api/report/over**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        rows: [
          {
            offerId: "1",
            clicks: 10,
            cost: 2,
            sales: 1,
            leads: 0,
            rejected: 0,
            revenue: 12.5,
            profit: 10.5,
            roi: 5.25,
            epc: 1.25,
            conversions: 1,
            cr: 0.1,
            uniques: 8,
            payout: 12.5,
            cpc: 0.2,
          },
        ],
      },
    }),
  );
  await page.route("**/api/admin/networks?**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        total: 2,
        rows: [
          { id: "n1", name: "Network One", status: "active" },
          { id: "n2", name: "Network Two", status: "active" },
        ],
      },
    }),
  );
  await page.route("**/api/admin/groups?**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        total: 2,
        rows: [
          { id: "1", name: "Group A" },
          { id: "2", name: "Group B" },
        ],
      },
    }),
  );
  await page.route(/\/api\/admin\/offers(\?|$)/, (route) => {
    const method = route.request().method();
    if (method === "POST") {
      return route.fulfill({ status: 201, json: { ok: true, row: { id: "offer-new", name: "Offer new" } } });
    }
    if (method !== "GET") return route.fallback();
    const url = new URL(route.request().url());
    listRequests.push(url);
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    const state = url.searchParams.get("state") ?? "";
    const group = url.searchParams.get("group") ?? "";
    const network = url.searchParams.get("network") ?? "";
    const limit = Number(url.searchParams.get("limit") ?? 250);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const filtered = OFFERS.filter(
      (offer) =>
        (!q || offer.name.toLowerCase().includes(q)) &&
        (!state || offer.status === state) &&
        (!group || offer.group_name === group) &&
        (!network || offer.network_id === network),
    );
    return route.fulfill({ json: { ok: true, total: filtered.length, rows: filtered.slice(offset, offset + limit) } });
  });
  await page.route("**/api/admin/offers/bulk-group", (route) => {
    bulkBodies.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true, updated: 1, failed: [] } });
  });
  await page.route("**/api/admin/exports", (route) => {
    if (route.request().method() === "POST") {
      exportBodies.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: { ok: true, row: { id: "1", file_name: "offers.csv" } } });
    }
    return route.fulfill({ json: { ok: true, rows: [], total: 0 } });
  });

  return { listRequests, bulkBodies, exportBodies };
}

test.describe("mantine offers page", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    await page.goto("/offers");
    await expect(page.getByTestId("offers-table").locator("tbody tr").first()).toBeVisible();
  });

  test("renders offers with default columns, filters and metrics", async ({ page }) => {
    const headers = (await page.getByTestId("offers-table").locator("thead th").allTextContents())
      .map((text) => text.trim())
      .filter(Boolean);
    expect(headers).toEqual([
      "Name",
      "ID",
      "Group",
      "Country",
      "Aff. Network",
      "Clicks",
      "Cost",
      "Sales",
      "Revenue",
      "Profit/Loss",
      "ROI",
      "EPC",
    ]);
    await expect(page.getByTestId("offers-filter-group")).toBeVisible();
    await expect(page.getByTestId("offers-filter-network")).toBeVisible();
    await expect(page.getByTestId("offers-filter-state")).toBeVisible();
    const first = page.getByTestId("offers-table").locator("tbody tr").first();
    await expect(first).toContainText("Offer One");
    await expect(first).toContainText("10");
    await expect(first).toContainText("$12.50");
  });

  test("network filter updates the URL and request", async ({ page }) => {
    const { listRequests } = await mockApi(page);
    await page.getByTestId("offers-filter-network").getByRole("combobox").click();
    await page.getByRole("option", { name: "Network One", exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("network")).toBe("n1");
    await expect.poll(() => listRequests.some((url) => url.searchParams.get("network") === "n1")).toBe(true);
  });

  test("offer row actions: report and duplicate, no copy-link, row export", async ({ page }) => {
    await expect(page.getByTestId("row-report-1")).toHaveAttribute("href", "/reports/create?dim=offerId&value=1");
    await expect(page.getByTestId("row-link-1")).toHaveCount(0);
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("row-export-1").click()]);
    expect(download.suggestedFilename()).toBe("offers-1.csv");
    const content = await readFile((await download.path())!, "utf8");
    expect(content).toContain("Offer One");
  });

  test("bulk assign group sends the selected offers", async ({ page }) => {
    const { bulkBodies } = await mockApi(page);
    await page.getByTestId("offers-table").locator("tbody input[type=checkbox]").first().check();
    await page.getByTestId("offers-bulk-assign-group").getByRole("combobox").click();
    await page.getByRole("option", { name: "Group A", exact: true }).click();
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByTestId("offers-bulk-assign").click();
    await expect.poll(() => bulkBodies.length).toBe(1);
    expect(bulkBodies[0]).toMatchObject({ ids: ["1"], group: "Group A" });
  });
});
