import { expect, test, type Page } from "@playwright/test";

async function mockCatalog(page: Page, failFlows = false) {
  let failing = failFlows;
  const flowScopes: string[] = [];
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/admin/campaigns/c1") {
      return route.fulfill({ json: { ok: true, row: { id: "c1", name: "Catalog audit", state: "active" } } });
    }
    if (path === "/api/admin/flows") {
      flowScopes.push(url.searchParams.get("campaign_id") ?? "");
      if (failing) return route.fulfill({ status: 503, json: { ok: false, error: "Flow catalog unavailable" } });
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
      const offset = Number(url.searchParams.get("offset"));
      const rows = Array.from({ length: 251 }, (_, i) => ({ id: String(i + 1), name: `Shared offer ${i + 1}` }));
      return route.fulfill({ json: { ok: true, total: rows.length, rows: rows.slice(offset, offset + 250) } });
    }
    return route.fulfill({ json: { ok: true, total: 0, rows: [], settings: {} } });
  });
  return {
    flowScopes,
    recover: () => {
      failing = false;
    },
  };
}

test("Campaign displays scoped flows after page one and shared offer catalog", async ({ page }) => {
  const { flowScopes } = await mockCatalog(page);
  await page.goto("/campaigns/c1");
  await expect(page.getByTestId("campaign-flow-row-251")).toBeVisible();
  expect(flowScopes).toEqual(["c1", "c1"]);
  await page.getByRole("button", { name: "Create Flow", exact: true }).click();
  await page.getByTestId("new-flow-offer-select").selectOption("251");
  await expect(page.getByTestId("new-flow-offer-select")).toHaveValue("251");
});

test("Campaign distinguishes flow query failure from empty state and can retry", async ({ page }) => {
  const catalog = await mockCatalog(page, true);
  await page.goto("/campaigns/c1");
  await expect(page.getByRole("alert")).toContainText("Flow catalog unavailable");
  await expect(page.getByText("There are no flows yet.")).toHaveCount(0);
  catalog.recover();
  await page.getByRole("button", { name: "Retry flows" }).click();
  await expect(page.getByTestId("campaign-flow-row-251")).toBeVisible();
});
