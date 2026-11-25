import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

type Entity = "landings" | "sources" | "networks" | "groups";

const ROWS: Record<Entity, Array<Record<string, unknown>>> = {
  landings: [
    { id: "1", name: "Landing One", state: "active", group_name: "Group A" },
    { id: "2", name: "Landing Two", state: "paused", group_name: "Group B" },
  ],
  sources: [
    { id: "1", name: "Source One", status: "active", group_name: "Group A" },
    { id: "2", name: "Source Two", status: "paused", group_name: "Group B" },
  ],
  networks: [
    { id: "1", name: "Network One", status: "active", group_name: "Group A" },
    { id: "2", name: "Network Two", status: "paused", group_name: "Group B" },
  ],
  groups: [
    { id: "1", name: "Group A", notes: "first" },
    { id: "2", name: "Group B", notes: "second" },
  ],
};

async function mockEntity(page: Page, name: Entity) {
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
  await page.route("**/api/admin/sources?**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        total: 2,
        rows: [
          { id: "1", name: "Source One", status: "active" },
          { id: "2", name: "Source Two", status: "paused" },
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
          { id: "1", name: "Network One", status: "active" },
          { id: "2", name: "Network Two", status: "paused" },
        ],
      },
    }),
  );
  await page.route("**/api/report/over**", (route) => {
    const dim = name === "landings" ? "landingId" : name === "sources" ? "sourceId" : "campaignId";
    return route.fulfill({
      json: {
        ok: true,
        rows: [
          {
            [dim]: "1",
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
    });
  });
  await page.route("**/api/report/networks**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        rows: [
          {
            networkId: "1",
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
            offers: 2,
          },
        ],
      },
    }),
  );
  await page.route(new RegExp(`/api/admin/${name}(\\?|$)`), (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({ json: { ok: true, total: ROWS[name].length, rows: ROWS[name] } });
  });
  await page.route(new RegExp(`/api/admin/${name}/bulk-group$`), (route) =>
    route.fulfill({ json: { ok: true, updated: 1, failed: [] } }),
  );
  await page.route("**/api/admin/exports", (route) => {
    if (route.request().method() === "POST") {
      exportBodies.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: { ok: true, row: { id: "1", file_name: `${name}.csv` } } });
    }
    return route.fulfill({ json: { ok: true, rows: [], total: 0 } });
  });
  return { exportBodies };
}

for (const name of ["landings", "sources", "networks", "groups"] as const) {
  test.describe(`mantine ${name}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
      await mockEntity(page, name);
      await page.goto(`/${name}`);
      await expect(page.getByTestId(`${name}-table`).locator("tbody tr").first()).toBeVisible();
    });

    test("renders rows, create link and expected filters", async ({ page }) => {
      await expect(page.getByTestId(`object-list-${name}`)).toBeVisible();
      await expect(page.getByTestId(`${name}-create`)).toHaveAttribute("href", `/${name}/new`);
      await expect(page.getByTestId(`${name}-table`).locator("tbody tr").first()).toContainText(
        name === "groups"
          ? "Group A"
          : `${name === "landings" ? "Landing" : name === "sources" ? "Source" : "Network"} One`,
      );
      if (name === "landings") {
        await expect(page.getByTestId("landings-filter-group")).toBeVisible();
        await expect(page.getByTestId("landings-filter-state")).toBeVisible();
      } else if (name !== "groups") {
        await expect(page.getByTestId(`${name}-filter-state`)).toBeVisible();
      } else {
        await expect(page.locator('[data-testid^="groups-filter-"]')).toHaveCount(0);
      }
    });

    test("row export downloads a CSV under the entity name", async ({ page }) => {
      const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("row-export-1").click()]);
      expect(download.suggestedFilename()).toBe(`${name}-1.csv`);
      expect(await readFile((await download.path())!, "utf8")).toContain(name === "groups" ? "Group A" : "One");
    });
  });
}
