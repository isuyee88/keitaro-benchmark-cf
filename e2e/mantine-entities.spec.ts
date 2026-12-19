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
    { id: "3", name: "Source Archived", status: "active", group_name: "Group A", archived_at: "2026-01-01" },
  ],
  networks: [
    { id: "1", name: "Network One", status: "active", group_name: "Group A" },
    { id: "2", name: "Network Two", status: "paused", group_name: "Group B" },
    { id: "3", name: "Network Archived", status: "active", group_name: "Group A", archived_at: "2026-01-01" },
  ],
  groups: [
    { id: "1", name: "Group A", notes: "first" },
    { id: "2", name: "Group B", notes: "second" },
  ],
};

const METRIC_CLICKS: Record<"sources" | "networks", Record<string, number>> = {
  sources: { "1": 10, "2": 5 },
  networks: { "1": 10, "2": 5 },
};

async function mockEntity(page: Page, name: Entity, reverseInitialRows = false) {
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
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({ json: { ok: true, sub: "admin", role: "administrator" } }),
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
  for (const entity of ["sources", "networks"] as const) {
    await page.route(`**/api/admin/${entity}?**`, (route) => {
      const url = new URL(route.request().url());
      const filtered = ROWS[entity].filter(
        (row) =>
          !row.archived_at &&
          (!url.searchParams.get("q") ||
            String(row.name).toLowerCase().includes(url.searchParams.get("q")!.toLowerCase())) &&
          (!url.searchParams.get("state") || row.status === url.searchParams.get("state")) &&
          (!url.searchParams.get("group") || row.group_name === url.searchParams.get("group")),
      );
      const sort = url.searchParams.get("sort");
      const order = url.searchParams.get("order") === "asc" ? 1 : -1;
      const sorted =
        sort === "clicks"
          ? [...filtered].sort(
              (a, b) =>
                order * ((METRIC_CLICKS[entity][String(a.id)] ?? 0) - (METRIC_CLICKS[entity][String(b.id)] ?? 0)) ||
                String(a.id).localeCompare(String(b.id)),
            )
          : reverseInitialRows
            ? [...filtered].reverse()
            : filtered;
      const limit = Number(url.searchParams.get("limit") ?? filtered.length);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      return route.fulfill({
        json: { ok: true, total: filtered.length, rows: sorted.slice(offset, offset + limit) },
      });
    });
  }
  await page.route("**/api/report/over**", (route) => {
    const dim = name === "landings" ? "landingId" : name === "sources" ? "sourceId" : "campaignId";
    const url = new URL(route.request().url());
    const matching = ROWS.sources.filter(
      (row) =>
        !row.archived_at &&
        (!url.searchParams.get("q") ||
          String(row.name).toLowerCase().includes(url.searchParams.get("q")!.toLowerCase())) &&
        (!url.searchParams.get("state") || row.status === url.searchParams.get("state")) &&
        (!url.searchParams.get("group") || row.group_name === url.searchParams.get("group")),
    );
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
          {
            [dim]: "2",
            clicks: 5,
            cost: 1,
            sales: 0,
            leads: 1,
            rejected: 0,
            revenue: 7,
            profit: 6,
            roi: 6,
            epc: 1.4,
            conversions: 1,
            cr: 0.2,
            uniques: 4,
            payout: 7,
            cpc: 0.2,
          },
          { [dim]: "3", clicks: 4, cost: 0, revenue: 0 },
        ].filter((row) => name !== "sources" || matching.some((entity) => entity.id === row[dim])),
      },
    });
  });
  await page.route("**/api/report/networks**", (route) => {
    const url = new URL(route.request().url());
    const matching = ROWS.networks.filter(
      (row) =>
        !row.archived_at &&
        (!url.searchParams.get("q") ||
          String(row.name).toLowerCase().includes(url.searchParams.get("q")!.toLowerCase())) &&
        (!url.searchParams.get("state") || row.status === url.searchParams.get("state")) &&
        (!url.searchParams.get("group") || row.group_name === url.searchParams.get("group")),
    );
    return route.fulfill({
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
          {
            networkId: "2",
            clicks: 5,
            cost: 1,
            sales: 0,
            leads: 1,
            rejected: 0,
            revenue: 7,
            profit: 6,
            roi: 6,
            epc: 1.4,
            conversions: 1,
            cr: 0.2,
            uniques: 4,
            payout: 7,
            cpc: 0.2,
            offers: 1,
          },
          { networkId: "3", clicks: 4, cost: 0, revenue: 0, offers: 0 },
        ].filter((row) => matching.some((entity) => entity.id === row.networkId)),
      },
    });
  });
  await page.route(new RegExp(`/api/admin/${name}(\\?|$)`), (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const url = new URL(route.request().url());
    const search = (url.searchParams.get("q") ?? "").toLocaleLowerCase();
    const filtered = ROWS[name].filter(
      (row) =>
        !row.archived_at &&
        String(row.name ?? "")
          .toLocaleLowerCase()
          .includes(search),
    );
    const sort = url.searchParams.get("sort");
    const order = url.searchParams.get("order") === "asc" ? 1 : -1;
    const sorted =
      (name === "sources" || name === "networks") && sort === "clicks"
        ? [...filtered].sort(
            (a, b) =>
              order * ((METRIC_CLICKS[name][String(a.id)] ?? 0) - (METRIC_CLICKS[name][String(b.id)] ?? 0)) ||
              String(a.id).localeCompare(String(b.id)),
          )
        : reverseInitialRows
          ? [...filtered].reverse()
          : filtered;
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? filtered.length);
    return route.fulfill({
      json: { ok: true, total: filtered.length, rows: sorted.slice(offset, offset + limit) },
    });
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
    test.beforeEach(async ({ page }, testInfo) => {
      await page.addInitScript(() => {
        history.replaceState(null, "", location.pathname);
      });
      await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
      await mockEntity(page, name, testInfo.title.includes("metric sorting updates the API order"));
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

    if (name === "sources" || name === "networks") {
      test("bulk group assignment keeps its group options", async ({ page }) => {
        await page.getByTestId(`${name}-table`).locator("tbody tr").first().getByRole("checkbox").check();
        await page.getByTestId(`${name}-bulk-assign-group`).getByRole("combobox").click();
        await expect(page.getByRole("option", { name: "Group A", exact: true })).toBeVisible();
      });

      test("unfiltered totals reuse report data without enumerating every entity", async ({ page }) => {
        const details = await page.evaluate(() => performance.getEntriesByType("resource").map((entry) => entry.name));
        // These pages have no filter that needs their own entity catalog.
        expect(details.filter((url) => url.includes(`/api/admin/${name}?`) && url.includes("limit=250"))).toHaveLength(
          0,
        );
      });

      test("totals follow the filtered population, including no matches", async ({ page }) => {
        const totals = page.getByTestId(`${name}-totals`);
        await expect(totals).toContainText("Clicks: 15");
        const search = page.getByRole("textbox", { name: "Search", exact: true });
        await search.fill(name === "sources" ? "Source Two" : "Network Two");
        await expect(page.getByTestId(`${name}-table`).locator("tbody tr")).toHaveCount(1);
        await expect(totals).toContainText("Clicks: 5");
        await search.fill("no matching entity");
        await expect(page.getByTestId(`${name}-mantine-empty`)).toBeVisible();
        await expect(totals).toContainText("Clicks: 0");
        await expect(totals).toContainText("Revenue: $0.00");
      });

      test("summary request carries filters and excludes archived entities", async ({ page }) => {
        const response = page.waitForResponse((candidate) => {
          const url = new URL(candidate.url());
          return (
            url.pathname === (name === "sources" ? "/api/report/over" : "/api/report/networks") &&
            url.searchParams.get("q") === `${name === "sources" ? "Source" : "Network"}`
          );
        });
        await page
          .getByRole("textbox", { name: "Search", exact: true })
          .fill(name === "sources" ? "Source" : "Network");
        await response;
        await expect(page.getByTestId(`${name}-totals`)).toContainText("Clicks: 15");
      });

      test("metric sorting updates the API order and returned row order", async ({ page }) => {
        const table = page.getByTestId(`${name}-table`);
        const rows = table.locator("tbody tr");
        const header = table.locator("thead th").filter({ hasText: /^Clicks/ });
        const entityPrefix = name === "sources" ? "Source" : "Network";
        await expect(rows.first()).toContainText(`${entityPrefix} Two`);
        await expect(rows.nth(1)).toContainText(`${entityPrefix} One`);

        const firstSort = page.waitForResponse((response) => {
          const url = new URL(response.url());
          return url.pathname === `/api/admin/${name}` && url.searchParams.get("sort") === "clicks";
        });
        await header.click();
        const firstResponse = await firstSort;
        const firstUrl = new URL(firstResponse.url());
        const firstExpected = firstUrl.searchParams.get("order") === "asc" ? "Two" : "One";
        expect(firstUrl.searchParams.get("order")).toBe("desc");
        expect(firstExpected).toBe("One");
        await expect(table.locator("tbody tr").first()).toContainText(`${entityPrefix} ${firstExpected}`);
        const firstRows = await table
          .locator("tbody tr")
          .evaluateAll((rows) => rows.map((row) => row.textContent ?? ""));
        expect(firstRows[0]).toContain(`${entityPrefix} ${firstExpected}`);
        expect(firstRows[1]).toContain(`${entityPrefix} Two`);
        expect(new URL(page.url()).searchParams.get("sort")).toBe("clicks");

        const nextSort = page.waitForResponse((response) => {
          const url = new URL(response.url());
          return url.pathname === `/api/admin/${name}` && url.searchParams.get("sort") === "clicks";
        });
        await header.click();
        const nextUrl = new URL((await nextSort).url());
        const nextExpected = nextUrl.searchParams.get("order") === "asc" ? "Two" : "One";
        expect(nextUrl.searchParams.get("order")).toBe("asc");
        expect(nextExpected).toBe("Two");
        await expect(table.locator("tbody tr").first()).toContainText(`${entityPrefix} ${nextExpected}`);
        const nextRows = await table
          .locator("tbody tr")
          .evaluateAll((rows) => rows.map((row) => row.textContent ?? ""));
        expect(nextUrl.searchParams.get("order")).not.toBe(firstUrl.searchParams.get("order"));
        expect(nextRows[0]).toContain(`${entityPrefix} ${nextExpected}`);
        expect(nextRows[1]).toContain(`${entityPrefix} ${nextExpected === "One" ? "Two" : "One"}`);
      });
    }

    test("row export downloads a CSV under the entity name", async ({ page }) => {
      const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("row-export-1").click()]);
      expect(download.suggestedFilename()).toBe(`${name}-1.csv`);
      expect(await readFile((await download.path())!, "utf8")).toContain(name === "groups" ? "Group A" : "One");
    });

    test("#552 groups occupancy count column shows total and per-type detail", async ({ page }) => {
      test.skip(name !== "groups");
      await page.route(new RegExp("/api/admin/groups(\\?|$)"), (route) =>
        route.fulfill({
          json: {
            ok: true,
            total: 2,
            rows: [
              {
                id: "1",
                name: "Group A",
                notes: "first",
                occupancy: {
                  total: 3,
                  byEntity: { campaigns: 2, offers: 1, landings: 0, domains: 0, sources: 0, networks: 0 },
                },
              },
              {
                id: "2",
                name: "Group B",
                notes: "second",
                occupancy: {
                  total: 0,
                  byEntity: { campaigns: 0, offers: 0, landings: 0, domains: 0, sources: 0, networks: 0 },
                },
              },
            ],
          },
        }),
      );
      await page.goto("/groups");
      await expect(page.getByTestId("groups-table").locator("thead th", { hasText: "Count" })).toBeVisible();
      await expect(page.getByTestId("group-occupancy-1")).toHaveText("3");
      await expect(page.getByTestId("group-occupancy-1")).toHaveAttribute("title", /2 campaigns/);
      await expect(page.getByTestId("group-occupancy-2")).toHaveText("0");
    });

    if (name === "sources" || name === "landings") {
      test("#538 capability matrix exposes Clone/Delete/Enable/Disable and executes one bulk request each", async ({
        page,
      }) => {
        // 共享夹具的 /auth/me 缺 role（#614 写入口门禁需 administrator）；本用例需写权。
        await page.route("**/api/admin/auth/me**", (route) =>
          route.fulfill({ json: { ok: true, sub: "admin", role: "administrator" } }),
        );
        const stateBodies: unknown[] = [];
        const cloneBodies: unknown[] = [];
        const deleteBodies: unknown[] = [];
        await page.route(`**/api/admin/${name}/bulk-state`, (route) => {
          stateBodies.push(route.request().postDataJSON());
          return route.fulfill({ json: { ok: true, updated: 1, failed: [] } });
        });
        await page.route(`**/api/admin/${name}/bulk-clone`, (route) => {
          cloneBodies.push(route.request().postDataJSON());
          return route.fulfill({ json: { ok: true, updated: 1, failed: [] } });
        });
        await page.route(`**/api/admin/${name}/bulk-delete`, (route) => {
          deleteBodies.push(route.request().postDataJSON());
          return route.fulfill({ json: { ok: true, updated: 1, failed: [] } });
        });
        await page.goto(`/${name}`);
        await page.getByTestId(`${name}-table`).locator("tbody input[type=checkbox]").first().check();
        await expect(page.getByTestId(`${name}-bulk-enable`)).toBeVisible();
        await expect(page.getByTestId(`${name}-bulk-disable`)).toBeVisible();
        await expect(page.getByTestId(`${name}-bulk-clone`)).toBeVisible();
        await expect(page.getByTestId(`${name}-bulk-delete`)).toBeVisible();

        // #538：状态/复制类直接调端点（无 confirm）；sources/landings 的停用值为 paused。
        await page.getByTestId(`${name}-bulk-disable`).click();
        await expect.poll(() => stateBodies.length).toBe(1);
        expect(stateBodies[0]).toEqual({ ids: ["1"], state: "paused" });
        await expect(page.getByTestId(`${name}-bulk-result`)).toContainText("State updated on 1 of 1");

        await expect(page.getByTestId(`${name}-bulk-bar`)).toHaveCount(0);
        await page.getByTestId(`${name}-table`).locator("tbody input[type=checkbox]").first().check();
        await page.getByTestId(`${name}-bulk-enable`).click();
        await expect.poll(() => stateBodies.length).toBe(2);
        expect(stateBodies[1]).toMatchObject({ ids: ["1"], state: "active" });

        await expect(page.getByTestId(`${name}-bulk-bar`)).toHaveCount(0);
        await page.getByTestId(`${name}-table`).locator("tbody input[type=checkbox]").first().check();
        await expect(page.getByTestId(`${name}-bulk-clone`)).toBeEnabled();
        await page.getByTestId(`${name}-bulk-clone`).click();
        await expect.poll(() => cloneBodies.length).toBe(1);
        expect(cloneBodies[0]).toEqual({ ids: ["1"] });
        await expect(page.getByTestId(`${name}-bulk-result`)).toContainText("Cloned 1 of 1");

        // 成功后清空选择 → 重新勾选再执行 Delete（ConfirmDialog 二次确认）。
        await expect(page.getByTestId(`${name}-bulk-bar`)).toHaveCount(0);
        await page.getByTestId(`${name}-table`).locator("tbody input[type=checkbox]").first().check();
        await page.getByTestId(`${name}-bulk-delete`).click();
        await expect(page.getByTestId("confirm-accept")).toBeVisible();
        await page.getByTestId("confirm-accept").click();
        await expect.poll(() => deleteBodies.length).toBe(1);
        expect(deleteBodies[0]).toEqual({ ids: ["1"] });
        await expect(page.getByTestId(`${name}-bulk-result`)).toContainText("Deleted 1 of 1");
      });
    } else {
      test("#538 capability matrix keeps unintended bulk write buttons hidden", async ({ page }) => {
        await page.getByTestId(`${name}-table`).locator("tbody input[type=checkbox]").first().check();
        await expect(page.getByTestId(`${name}-bulk-clone`)).toHaveCount(0);
        await expect(page.getByTestId(`${name}-bulk-delete`)).toHaveCount(0);
        await expect(page.getByTestId(`${name}-bulk-enable`)).toHaveCount(0);
      });
    }
  });
}

for (const name of ["sources", "networks"] as const) {
  test(`mantine ${name} refreshes metric sorting and report totals together`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockEntity(page, name);
    let clicks = [10, 2];
    await page.route(`**/api/admin/${name}?**`, (route) => {
      const rows = ROWS[name].filter((row) => !row.archived_at);
      return route.fulfill({
        json: { ok: true, total: rows.length, rows: clicks[0] > clicks[1] ? rows : [...rows].reverse() },
      });
    });
    await page.route(name === "sources" ? "**/api/report/over?**" : "**/api/report/networks?**", (route) =>
      route.fulfill({
        json: {
          ok: true,
          rows: clicks.map((value, index) => ({
            [name === "sources" ? "sourceId" : "networkId"]: String(index + 1),
            clicks: value,
          })),
        },
      }),
    );
    await page.goto(`/${name}?sort=clicks`);
    const firstRow = page.getByTestId(`${name}-table`).locator("tbody tr").first();
    const totals = page.getByTestId(`${name}-totals`);
    await expect(firstRow.getByTestId("row-export-1")).toBeVisible();
    await expect(totals).toContainText("Clicks: 12");
    clicks = [10, 37];
    await page.getByTestId(`${name}-refresh`).click();
    await expect(firstRow.getByTestId("row-export-2")).toBeVisible();
    await expect(totals).toContainText("Clicks: 47");
    await expect(firstRow.getByRole("cell", { name: "37", exact: true })).toBeVisible();
  });

  test(`mantine ${name} restores date, filters and the second metric-sorted page`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockEntity(page, name);
    const matching = Array.from({ length: 26 }, (_, index) => ({
      id: String(101 + index),
      name: `Batch ${101 + index}`,
      status: "active",
      clicks: [0, 2, 2, 10, 0][index] ?? 1,
    }));
    const rows = [...matching, { id: "401", name: "Batch paused", status: "paused", clicks: 90 }];
    const selectRows = (query: URLSearchParams) =>
      rows.filter(
        (row) => row.name.includes(query.get("q") ?? "") && (!query.has("state") || row.status === query.get("state")),
      );
    const listRequests: URLSearchParams[] = [];
    await page.route(`**/api/admin/${name}?**`, (route) => {
      const query = new URL(route.request().url()).searchParams;
      listRequests.push(query);
      const entities = selectRows(query);
      const ordered =
        query.get("sort") === "clicks"
          ? [...entities].sort(
              (a, b) => (query.get("order") === "asc" ? 1 : -1) * (a.clicks - b.clicks) || Number(a.id) - Number(b.id),
            )
          : entities;
      const start = Number(query.get("offset"));
      return route.fulfill({
        json: { ok: true, total: entities.length, rows: ordered.slice(start, start + Number(query.get("limit"))) },
      });
    });
    await page.route(name === "sources" ? "**/api/report/over?**" : "**/api/report/networks?**", (route) => {
      const query = new URL(route.request().url()).searchParams;
      return route.fulfill({
        json: {
          ok: true,
          rows: selectRows(query)
            .filter((row) => row.id !== "105")
            .map((row) => ({
              [name === "sources" ? "sourceId" : "networkId"]: row.id,
              clicks: row.clicks,
            })),
        },
      });
    });
    const params = new URLSearchParams({
      q: "Batch",
      state: "active",
      range: "yesterday",
      size: "25",
      sort: "clicks",
      order: "desc",
    });
    await page.goto(`/${name}?${params}`);
    const table = page.getByTestId(`${name}-table`);
    const visibleIds = () => table.locator('tbody [data-testid^="row-export-"]');
    const readIds = () =>
      visibleIds().evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-testid")!.slice(11)));
    const totals = page.getByTestId(`${name}-totals`);
    await expect(visibleIds()).toHaveCount(25);
    await expect(visibleIds().first()).toHaveAttribute("data-testid", "row-export-104");
    await expect(totals).toContainText("Clicks: 35");
    const first = await readIds();
    expect(first.slice(0, 3)).toEqual(["104", "102", "103"]);
    const firstRequest = listRequests.find((query) => query.get("sort") === "clicks" && query.get("limit") === "25");
    expect(firstRequest?.get("since_iso")).toBeTruthy();
    expect(firstRequest?.get("until_iso")).toBeTruthy();
    await page.getByRole("button", { name: "Next page" }).click();
    await expect(visibleIds()).toHaveCount(1);
    const second = await readIds();
    expect([...first, ...second].sort()).toEqual(matching.map((row) => row.id).sort());
    await expect(totals).toContainText("Clicks: 35");
    await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBe("1");
    const sharedUrl = page.url();
    await page.reload();
    await expect(visibleIds()).toHaveCount(1);
    expect(await readIds()).toEqual(second);
    await expect(totals).toContainText("Clicks: 35");
    await page.goto(`/${name}`);
    await page.goto(sharedUrl);
    await expect(visibleIds()).toHaveCount(1);
    expect(await readIds()).toEqual(second);
    for (const [key, value] of params) {
      const defaults = { size: "25", order: "desc" } as const;
      const defaultValue = key === "size" || key === "order" ? defaults[key] : null;
      expect(new URL(page.url()).searchParams.get(key) ?? defaultValue).toBe(value);
    }
    await table.locator("tbody tr").first().getByRole("checkbox").check();
    await page.getByTestId(`${name}-bulk-select-all`).click();
    await expect(page.getByTestId(`${name}-bulk-count`)).toContainText("26");
    const download = page.waitForEvent("download");
    await page.getByTestId(`${name}-export`).click();
    await download;
    const supplementalRequests = listRequests.filter(
      (query) => query.get("sort") === "clicks" && Number(query.get("limit")) > 25,
    );
    expect(supplementalRequests).toHaveLength(2);
    for (const query of supplementalRequests) {
      expect(query.get("since_iso")).toBe(firstRequest?.get("since_iso"));
      expect(query.get("until_iso")).toBe(firstRequest?.get("until_iso"));
    }
  });
}

test("#540 sources With clicks is server-side, URL-reproducible and narrows list and Σ", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
  await mockEntity(page, "sources");
  // 零点击来源（仅窗口外点击/转化独有）：With clicks 应排除其行与 Σ 贡献。
  const sourceRows = [
    { id: "1", name: "Source One", status: "active", group_name: "Group A" },
    { id: "2", name: "Source Two", status: "active", group_name: "Group B" },
    { id: "4", name: "Source No Clicks", status: "active", group_name: "Group A" },
  ];
  const clicksById: Record<string, number> = { "1": 10, "2": 5, "4": 0 };
  const reportRows = sourceRows.map((row) => ({
    sourceId: row.id,
    clicks: clicksById[String(row.id)] ?? 0,
    revenue: (clicksById[String(row.id)] ?? 0) > 0 ? 12.5 : 3,
    cost: 1,
    sales: 0,
    leads: 0,
    rejected: 0,
    conversions: 0,
    cr: 0,
    roi: 0,
    epc: 0,
    profit: 2,
    uniques: 0,
    payout: 0,
    cpc: 0,
  }));
  await page.route("**/api/admin/sources?**", (route) => {
    const url = new URL(route.request().url());
    const filtered = sourceRows.filter(
      (row) =>
        (!url.searchParams.get("state") || row.status === url.searchParams.get("state")) &&
        (url.searchParams.get("clicks") !== "1" || (clicksById[String(row.id)] ?? 0) > 0),
    );
    return route.fulfill({ json: { ok: true, total: filtered.length, rows: filtered } });
  });
  await page.route("**/api/report/over**", (route) => route.fulfill({ json: { ok: true, rows: reportRows } }));
  await page.goto("/sources");
  const table = page.getByTestId("sources-table");
  const totals = page.getByTestId("sources-totals");
  await expect(table.locator("tbody tr")).toHaveCount(3);
  await expect(totals).toContainText("Clicks: 15");
  await expect(totals).toContainText("Revenue: $28.00"); // 含零点击来源的 $3.00

  // 勾选 With clicks：列表请求带 clicks=1 与统计窗口。
  const scoped = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === "/api/admin/sources" &&
      url.searchParams.get("clicks") === "1" &&
      Boolean(url.searchParams.get("since_iso")) &&
      Boolean(url.searchParams.get("until_iso"))
    );
  });
  await page.getByTestId("sources-filter-clicks").getByRole("checkbox").check();
  await scoped;
  await expect(table.locator("tbody tr")).toHaveCount(2);
  await expect(table.locator("tbody")).not.toContainText("Source No Clicks");
  // Σ 与列表同口径：排除零点击来源。
  await expect(totals).toContainText("Clicks: 15");
  await expect(totals).toContainText("Revenue: $25.00");
  await expect.poll(() => new URL(page.url()).searchParams.get("clicks")).toBe("1");

  // 刷新/直达 URL 恢复。
  await page.reload();
  await expect(page.getByTestId("sources-filter-clicks").getByRole("checkbox")).toBeChecked();
  await expect(table.locator("tbody tr")).toHaveCount(2);

  // 清空恢复：不再携带 clicks 参数。
  await page.getByTestId("sources-filter-clicks").getByRole("checkbox").uncheck();
  await expect(table.locator("tbody tr")).toHaveCount(3);
  await expect.poll(() => new URL(page.url()).searchParams.get("clicks")).toBeNull();
});

test("#1539 dns deep-link param is preserved by list URL canonicalization", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
  await mockEntity(page, "sources");
  await page.goto("/sources?dns=cloudflare&q=Source");
  await expect(page.getByTestId("sources-table").locator("tbody tr").first()).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get("dns")).toBe("cloudflare");
  await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe("Source");
});

test("#1539 row export waits for pending metrics and writes real metric values", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
  await mockEntity(page, "sources");
  let releaseStats!: () => void;
  const statsGate = new Promise<void>((resolve) => (releaseStats = resolve));
  let statsRequested = false;
  await page.route("**/api/report/over**", async (route) => {
    statsRequested = true;
    await statsGate;
    return route.fulfill({
      json: {
        ok: true,
        rows: [
          {
            sourceId: "1",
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
  await page.goto("/sources");
  await expect(page.getByTestId("sources-table").locator("tbody tr").first()).toBeVisible();
  await expect.poll(() => statsRequested).toBe(true);

  const downloads: string[] = [];
  page.on("download", (download) => downloads.push(download.suggestedFilename()));
  const downloadPromise = page.waitForEvent("download");
  await page.getByTestId("row-export-1").click();
  // 导出处于等待指标状态：尚未生成下载。
  await expect(page.getByTestId("sources-export")).toHaveAttribute("data-loading", "true");
  expect(downloads).toEqual([]);
  releaseStats();
  const download = await downloadPromise;
  const content = await readFile((await download.path())!, "utf8");
  const lines = content.trim().split(/\r?\n/);
  const header = lines[0].split(",").map((cell) => cell.replaceAll('"', ""));
  const clicksIndex = header.indexOf("Clicks");
  expect(clicksIndex).toBeGreaterThanOrEqual(0);
  expect(lines[1].split(",")[clicksIndex]).toBe("10");
});

// #1542 / F-ENTITY-10 / F-CROSS-10：真实 DOM 的表头语义、方向可访问名与本地化行选标签。
test("#1542 entity table headers expose scope/aria-sort, directional sort names and localized selection labels", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "zh-CN"));
  await mockEntity(page, "sources");
  await page.goto("/sources");
  const table = page.getByTestId("sources-table");
  await expect(table.locator("tbody tr").first()).toBeVisible();

  const headers = table.locator("thead th");
  const scopes = await headers.evaluateAll((ths) => ths.map((th) => th.getAttribute("scope")));
  expect(scopes.length).toBeGreaterThan(0);
  expect(scopes.every((scope) => scope === "col")).toBe(true);
  const selectionHeader = headers.first();
  await expect(selectionHeader).not.toHaveAttribute("aria-sort", /.*/);

  const clicksHeader = table.locator('thead th[data-accessor="clicks"]');
  await expect(clicksHeader).toHaveAttribute("aria-sort", "none");
  const sortButton = clicksHeader.getByRole("button");
  await expect(sortButton).toHaveAccessibleName("按 点击 排序");
  await expect(table.locator("thead input[type=checkbox]")).toHaveAccessibleName("全选本页所有行");
  await expect(table.locator("tbody input[type=checkbox]").first()).toHaveAccessibleName("选择第 1 行");

  await sortButton.click();
  await expect.poll(() => new URL(page.url()).searchParams.get("sort")).toBe("clicks");
  await expect(clicksHeader).toHaveAttribute("aria-sort", "descending");
  await expect(sortButton).toHaveAccessibleName("按 点击 降序排序");
  // th 保持 columnheader 语义，排序按钮的可访问名包含当前方向。
  await expect(table.getByRole("columnheader", { name: "按 点击 降序排序" })).toBeVisible();
});
