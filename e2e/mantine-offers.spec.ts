import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

const OFFERS = Array.from({ length: 30 }, (_, index) => ({
  id: String(index + 1),
  name: index === 0 ? "Offer One" : `Offer ${String(index + 1).padStart(2, "0")}`,
  status: index % 2 === 0 ? "active" : "paused",
  group_name: index % 2 === 0 ? "Group A" : "Group B",
  network_id: index % 3 === 0 ? "n1" : "n2",
  country: "US",
  url: index === 29 ? "https://new.example.com/30" : `https://offer.example/${index + 1}`,
  payout: 1,
  ...(index === 0
    ? {
        capacity: {
          status: "available",
          value: {
            enabled: true,
            exhausted: false,
            day: { used: 2, limit: 5, remaining: 3 },
            total: { used: 12, limit: 20, remaining: 8 },
          },
        },
      }
    : {}),
}));

async function mockApi(page: Page) {
  const listRequests: URL[] = [];
  const bulkBodies: unknown[] = [];
  const exportBodies: unknown[] = [];
  const putBodies: Array<{ id: string; body: unknown }> = [];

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
  await page.route(/\/api\/admin\/offers\/[^/?]+$/, (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    const id = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    putBodies.push({ id, body: route.request().postDataJSON() });
    return route.fulfill({ json: { ok: true, row: { id, name: "Offer One" } } });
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

  return { listRequests, bulkBodies, exportBodies, putBodies };
}

test.describe("mantine offers page", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    await page.goto("/offers");
    await expect(page.getByTestId("offers-table").locator("tbody tr").first()).toBeVisible();
  });

  test("renders offers with default columns, filters and metrics", async ({ page }) => {
    const { listRequests } = await mockApi(page);
    await page.goto("/offers");
    await expect(page.getByTestId("offers-table").locator("tbody tr").first()).toBeVisible();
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
    expect(listRequests.some((url) => url.searchParams.get("include_capacity") === "1")).toBe(true);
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
    await page.getByTestId("offers-bulk-assign").click();
    await page.getByTestId("confirm-accept").click();
    await expect.poll(() => bulkBodies.length).toBe(1);
    expect(bulkBodies[0]).toMatchObject({ ids: ["1"], group: "Group A" });
  });

  test("bulk replace domain rewrites only the host and reports the applied count", async ({ page }) => {
    const { putBodies } = await mockApi(page);
    await page.getByTestId("offers-table").locator("tbody input[type=checkbox]").first().check();
    await page.getByTestId("offers-bulk-replace-domain-input").fill("new.example.com");
    await page.getByTestId("offers-bulk-replace-domain").click();
    await page.getByTestId("confirm-accept").click();
    await expect.poll(() => putBodies.length).toBe(1);
    expect(putBodies[0]).toMatchObject({ id: "1", body: { url: "https://new.example.com/1" } });
    await expect(page.getByTestId("offers-replace-domain-result")).toContainText("Replaced 1; skipped 0");
  });

  test("select-all and export honor the network filter", async ({ page }) => {
    await page.goto("/offers?network=n1");
    await expect(page.getByTestId("offers-table").locator("tbody tr").first()).toBeVisible();
    await page.getByTestId("offers-table").locator("tbody input[type=checkbox]").first().check();
    await page.getByTestId("offers-bulk-select-all").click();
    await expect(page.getByTestId("offers-bulk-count")).toHaveText("10 selected");

    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("offers-export").click()]);
    const lines = (await readFile((await download.path())!, "utf8")).trim().split(/\r?\n/);
    expect(lines).toHaveLength(11);
    expect(lines.slice(1).every((line) => line.includes("Offer"))).toBe(true);
  });

  test("bulk replace domain covers off-page selections", async ({ page }) => {
    const { putBodies } = await mockApi(page);
    await page.goto("/offers?size=25");
    await expect(page.getByTestId("offers-table").locator("tbody tr")).toHaveCount(25);
    await page.getByTestId("offers-table").locator("tbody input[type=checkbox]").first().check();
    await page.getByTestId("offers-bulk-select-all").click();
    await expect(page.getByTestId("offers-bulk-count")).toHaveText("30 selected");
    await page.getByTestId("offers-bulk-replace-domain-input").fill("new.example.com");
    await page.getByTestId("offers-bulk-replace-domain").click();
    await page.getByTestId("confirm-accept").click();
    await expect.poll(() => putBodies.length).toBe(29);
    expect(putBodies.map((entry) => entry.id).sort((a, b) => Number(a) - Number(b))).toEqual(
      OFFERS.filter((offer) => offer.id !== "30").map((offer) => offer.id),
    );
    await expect(page.getByTestId("offers-replace-domain-result")).toContainText("Replaced 29; skipped 1");
    // The already-correct off-page offer stays selected for follow-up action (legacy parity).
    await expect(page.getByTestId("offers-bulk-count")).toHaveText("1 selected");
  });

  test("capacity column renders the shared offer-capacity text", async ({ page }) => {
    await page.getByTestId("offers-columns").click();
    await page.getByRole("checkbox", { name: "Capacity", exact: true }).check();
    await page.getByTestId("offers-columns").click();
    await expect(page.getByTestId("offers-table").locator("tbody tr").first()).toContainText(
      "Day 3 / 5 left · Total 8 / 20 left",
    );
  });

  test("#1539 /offers?landing= renders a visible removable filter chip", async ({ page }) => {
    const { listRequests } = await mockApi(page);
    await page.goto("/offers?landing=42");
    await expect(page.getByTestId("offers-filter-landing")).toContainText("42");
    await expect.poll(() => listRequests.some((url) => url.searchParams.get("landing") === "42")).toBe(true);

    await page.getByTestId("offers-filter-landing-clear").click();
    await expect.poll(() => new URL(page.url()).searchParams.get("landing")).toBeNull();
    await expect(page.getByTestId("offers-filter-landing")).toHaveCount(0);
    await expect.poll(() => listRequests.at(-1)?.searchParams.get("landing") ?? null).toBeNull();
  });

  test("#1539 export and row export never silently write metric — when stats fail, then recover", async ({ page }) => {
    await mockApi(page);
    // 指标首查失败（列表行仍可用）：刷新让 statsQ 进入 error 态。
    await page.route("**/api/report/over**", (route) =>
      route.fulfill({ status: 500, json: { ok: false, error: "report unavailable" } }),
    );
    await page.getByTestId("offers-refresh").click();
    await expect.poll(() => page.getByTestId("offers-export-error").count()).toBe(0);

    const downloads: string[] = [];
    page.on("download", (download) => downloads.push(download.suggestedFilename()));
    await page.getByTestId("offers-export").click();
    await expect(page.getByTestId("offers-export-error")).toContainText("No file was downloaded");
    expect(downloads).toEqual([]);

    await page.getByTestId("row-export-1").click();
    await expect(page.getByTestId("offers-export-error")).toContainText("No file was downloaded");
    expect(downloads).toEqual([]);

    // 指标恢复后导出成功下载（同一按钮重试即可，不产生全 — CSV）。
    await page.route("**/api/report/over**", (route) =>
      route.fulfill({
        json: {
          ok: true,
          rows: [
            { offerId: "1", clicks: 10, conversions: 1, revenue: 12.5, cost: 2, profit: 10.5, roi: 5.25, epc: 1.25 },
          ],
        },
      }),
    );
    const download = page.waitForEvent("download");
    await page.getByTestId("offers-export").click();
    await download;
    expect(downloads).toEqual(["offers-24h.csv"]);
  });

  test("#1539 replace domain unknown results stay visible and block re-dispatch until reconciled", async ({ page }) => {
    const { putBodies } = await mockApi(page);
    await page.route(/\/api\/admin\/offers\/[^/?]+$/, (route) => {
      if (route.request().method() === "PUT") {
        putBodies.push({
          id: new URL(route.request().url()).pathname.split("/").pop() ?? "",
          body: route.request().postDataJSON(),
        });
        return route.fulfill({ status: 502, json: { ok: false, error: "upstream timeout" } });
      }
      return route.fulfill({
        json: { ok: true, row: { id: "1", name: "Offer One", url: "https://new.example.com/1" } },
      });
    });
    await page.getByTestId("offers-table").locator("tbody input[type=checkbox]").first().check();
    await page.getByTestId("offers-bulk-replace-domain-input").fill("new.example.com");
    await page.getByTestId("offers-bulk-replace-domain").click();
    await page.getByTestId("confirm-accept").click();
    await expect.poll(() => putBodies.length).toBe(1);
    await expect(page.getByTestId("offers-replace-domain-result")).toContainText("Replaced 0; skipped 1");
    await expect(page.getByTestId("offers-replace-domain-unresolved")).toBeVisible();
    await expect(page.getByTestId("offers-bulk-replace-domain")).toBeDisabled();

    // 只读对账：回读 URL host，已换域名的计为已应用；确认后才恢复 Replace。
    await page.getByTestId("offers-replace-domain-reconcile").click();
    await expect(page.getByTestId("offers-replace-domain-unresolved")).toHaveCount(0);
    await expect(page.getByTestId("offers-replace-domain-result")).toContainText("Replaced 1; skipped 0");
    // 对账后 pending 为空 → 选择被清空，重新选择同一行后 Replace 才可再次提交。
    await page.getByTestId("offers-table").locator("tbody input[type=checkbox]").first().check();
    await expect(page.getByTestId("offers-bulk-replace-domain")).toBeEnabled();
  });
});
