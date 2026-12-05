import { expect, test, type Page } from "@playwright/test";
import { pickRelation } from "./helpers";

async function mockCatalog(page: Page, options: { failFlows?: boolean; failOffers?: boolean } = {}) {
  let failingFlows = options.failFlows ?? false;
  let failingOffers = options.failOffers ?? false;
  const flowScopes: string[] = [];
  await page.route("**/api/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/admin/notifications")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
      });
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/admin/campaigns/c1") {
      return route.fulfill({ json: { ok: true, row: { id: "c1", name: "Catalog audit", state: "active" } } });
    }
    if (path === "/api/admin/flows") {
      flowScopes.push(url.searchParams.get("campaign_id") ?? "");
      if (failingFlows) return route.fulfill({ status: 503, json: { ok: false, error: "Flow catalog unavailable" } });
      const offset = Number(url.searchParams.get("offset"));
      const rows = Array.from({ length: 251 }, (_, i) => ({
        id: String(i + 1),
        campaign_id: "c1",
        name: `Flow ${i + 1}`,
        position: i,
      }));
      return route.fulfill({ json: { ok: true, total: rows.length, rows: rows.slice(offset, offset + 250) } });
    }
    if (path === "/api/admin/offers") {
      if (failingOffers) return route.fulfill({ status: 503, json: { ok: false, error: "Offer catalog unavailable" } });
      const offset = Number(url.searchParams.get("offset"));
      const limit = Number(url.searchParams.get("limit") ?? 50);
      const query = url.searchParams.get("q") ?? "";
      const rows = Array.from({ length: 251 }, (_, i) => ({
        id: String(i + 1),
        name: `Shared offer ${i + 1}`,
        status: "active",
      })).filter((row) => row.name.toLowerCase().includes(query.toLowerCase()));
      return route.fulfill({ json: { ok: true, total: rows.length, rows: rows.slice(offset, offset + limit) } });
    }
    if (/^\/api\/admin\/offers\/\d+$/.test(path)) {
      const id = path.split("/").at(-1)!;
      return route.fulfill({ json: { ok: true, row: { id, name: `Shared offer ${id}`, status: "active" } } });
    }
    return route.fulfill({ json: { ok: true, total: 0, rows: [], settings: {} } });
  });
  return {
    flowScopes,
    recoverFlows: () => {
      failingFlows = false;
    },
    recoverOffers: () => {
      failingOffers = false;
    },
  };
}

test("Campaign displays scoped flows after page one and shared offer catalog", async ({ page }) => {
  const { flowScopes } = await mockCatalog(page);
  await page.goto("/campaigns/c1");
  await expect(page.getByTestId("campaign-flow-row-251")).toBeVisible();
  expect(flowScopes).toEqual(["c1", "c1"]);
  await page.getByRole("button", { name: "Create Flow", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Schema", exact: true }).click();
  await pickRelation(page, "Offer", "Shared offer 251");
  await expect(page.getByTestId("new-flow-offer-select")).toHaveValue("Shared offer 251");
});

test("Campaign distinguishes flow query failure from empty state and can retry", async ({ page }) => {
  const catalog = await mockCatalog(page, { failFlows: true });
  await page.goto("/campaigns/c1");
  await expect(page.getByRole("alert").filter({ hasText: "Flow catalog unavailable" })).toBeVisible();
  await expect(page.getByText("There are no flows yet.")).toHaveCount(0);
  catalog.recoverFlows();
  await page.getByRole("button", { name: "Retry flows" }).click();
  await expect(page.getByTestId("campaign-flow-row-251")).toBeVisible();
});

test("Create Flow reports a failed Offer search and retries it", async ({ page }) => {
  const catalog = await mockCatalog(page, { failOffers: true });
  await page.goto("/campaigns/c1");
  await expect(page.getByTestId("campaign-flow-row-251")).toBeVisible();
  await page.getByRole("button", { name: "Create Flow", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Schema", exact: true }).click();
  await page.getByTestId("new-flow-offer-select").click();
  await expect(page.getByRole("alert").filter({ hasText: "Offer catalog unavailable" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Apply" })).toBeDisabled();
  catalog.recoverOffers();
  await page
    .getByRole("listbox", { name: "Offer options", exact: true })
    .getByRole("button", { name: "Retry", exact: true })
    .click();
  await pickRelation(page, "Offer", "Shared offer 251");
  await expect(page.getByTestId("new-flow-offer-select")).toHaveValue("Shared offer 251");
  await page.getByRole("dialog").getByRole("button", { name: "Main", exact: true }).click();
  await page.getByRole("textbox", { name: "Flow name" }).fill("Recovered Flow");
  await expect(page.getByRole("button", { name: "Apply" })).toBeEnabled();
});
