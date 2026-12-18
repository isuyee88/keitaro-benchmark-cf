import { test, expect, type Locator, type Page } from "@playwright/test";

import { seedLocale } from "./helpers";

interface Rule {
  field: string;
  operator: string;
  values: string[];
}

async function mockLogs(page: Page, path: "clicks" | "conversions") {
  await seedLocale(page);
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({ json: { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 } }),
  );
  const requests: URL[] = [];
  await page.route(`**/api/admin/${path}**`, async (route) => {
    requests.push(new URL(route.request().url()));
    await route.fulfill({ json: { ok: true, rows: [], has_more: false, next_before: null } });
  });
  await page.route("**/api/runtime/currency", (route) => route.fulfill({ json: { currency: "USD" } }));
  await page.goto(`/reports/${path}`);
  await expect(page.getByTestId(path === "clicks" ? "click-table" : "conversion-table")).toBeVisible();
  await page.getByTestId("filters").click();
  return { dialog: page.getByRole("dialog", { name: "Filters" }), requests };
}

async function addField(dialog: Locator, index: number, field: string) {
  await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
  await dialog.getByLabel(`Filter field ${index}`, { exact: true }).selectOption(field);
}

function rules(url: URL): Rule[] {
  return JSON.parse(url.searchParams.get("filters") ?? "[]") as Rule[];
}

test("dynamic filters expose captured dimensions and reject incomplete rows", async ({ page }) => {
  const { dialog } = await mockLogs(page, "clicks");
  await expect(dialog.getByTestId("filter-row")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
  const field = dialog.getByLabel("Filter field 1", { exact: true });
  for (const key of [
    "affiliateNetworkId",
    "campaignId",
    "offerId",
    "browser",
    "referrer",
    "cost",
    "isBot",
    "ip",
    "city",
    "subId1",
    "subId5",
  ]) {
    await expect(field.locator(`option[value="${key}"]`)).toHaveCount(1);
  }
  for (const key of ["deviceModel", "subId6"]) {
    await expect(field.locator(`option[value="${key}"]`)).toHaveCount(0);
  }
  await field.selectOption("country");
  await expect(dialog.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
  await dialog.getByLabel("Filter value 1", { exact: true }).fill("US");
  await expect(dialog.getByRole("button", { name: "Apply", exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "Remove filter 1", exact: true }).click();
  await expect(dialog.getByTestId("filter-row")).toHaveCount(0);
});

for (const path of ["clicks", "conversions"] as const) {
  test(`${path} discards cancelled and escaped drafts and only applies Reset on confirmation`, async ({ page }) => {
    const { dialog, requests } = await mockLogs(page, path);
    const field = path === "clicks" ? "country" : "currency";
    const firstValue = path === "clicks" ? "US" : "USD";
    await addField(dialog, 1, field);
    await dialog.getByLabel("Filter value 1", { exact: true }).fill(firstValue);
    await dialog.getByRole("button", { name: "Apply", exact: true }).click();
    await expect
      .poll(() => rules(requests[requests.length - 1]))
      .toEqual([{ field, operator: "EQUALS", values: [firstValue] }]);
    const appliedCount = requests.length;
    await page.getByTestId("filters").click();
    await dialog.getByLabel("Filter value 1", { exact: true }).fill("cancelled");
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByTestId("filters").click();
    await expect(dialog.getByLabel("Filter value 1", { exact: true })).toHaveValue(firstValue);
    await addField(dialog, 2, "cost");
    await page.keyboard.press("Escape");
    await page.getByTestId("filters").click();
    await expect(dialog.getByTestId("filter-row")).toHaveCount(1);
    await dialog.getByRole("button", { name: "Reset filters", exact: true }).click();
    await expect(dialog.getByTestId("filter-row")).toHaveCount(0);
    expect(requests).toHaveLength(appliedCount);
    await dialog.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(page.getByTestId("filters")).toHaveText("Filters");
    // #1538: Reset filters must keep the current window (clicks 24h / conversions 7d), not force 24h.
    const expectedWindowMs = (path === "clicks" ? 24 : 7 * 24) * 3600_000;
    await expect
      .poll(() => {
        const last = requests.at(-1);
        if (!last) return null;
        const since = Date.parse(last.searchParams.get("since_iso") ?? "");
        const until = Date.parse(last.searchParams.get("until_iso") ?? "");
        return Number.isFinite(since) && Number.isFinite(until) ? until - since : null;
      })
      .toBe(expectedWindowMs);
    await page.getByTestId("filters").click();
    await expect(dialog.getByTestId("filter-row")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    // The original unfiltered query may still be fresh in React Query's cache.
    // Refresh verifies the applied request state without requiring an unnecessary fetch.
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect.poll(() => rules(requests[requests.length - 1])).toEqual([]);
  });
}

test("#1538 Reset filters preserves the selected date window", async ({ page }) => {
  const { dialog } = await mockLogs(page, "conversions");
  await dialog.getByRole("button", { name: "Date range", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Date range", exact: true })
    .getByRole("button", { name: "Yesterday", exact: true })
    .click();
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("range")).toBe("yesterday");
  await page.getByTestId("filters").click();
  await dialog.getByRole("button", { name: "Reset filters", exact: true }).click();
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("range")).toBe("yesterday");
  await page.getByTestId("filters").click();
  await expect(dialog.getByRole("button", { name: "Date range", exact: true })).toContainText("Yesterday");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
});

test("text lists, false and numeric zero are transmitted without losing values", async ({ page }) => {
  const { dialog, requests } = await mockLogs(page, "clicks");
  await addField(dialog, 1, "country");
  await dialog.getByLabel("Filter operator 1", { exact: true }).selectOption("IN_LIST");
  await dialog.getByLabel("Filter value 1", { exact: true }).fill("US, JP");
  await addField(dialog, 2, "isBot");
  await dialog.getByLabel("Filter value 2", { exact: true }).selectOption("0");
  await addField(dialog, 3, "cost");
  await dialog.getByLabel("Filter operator 3", { exact: true }).selectOption("GREATER_OR_EQUAL");
  await dialog.getByLabel("Filter value 3", { exact: true }).fill("0");
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect
    .poll(() => rules(requests[requests.length - 1]))
    .toEqual([
      { field: "country", operator: "IN_LIST", values: ["US", "JP"] },
      { field: "isBot", operator: "EQUALS", values: ["0"] },
      { field: "cost", operator: "GREATER_OR_EQUAL", values: ["0"] },
    ]);
});

test("changing field clears incompatible operator and value; empty checks need no value", async ({ page }) => {
  const { dialog, requests } = await mockLogs(page, "conversions");
  await addField(dialog, 1, "revenue");
  await dialog.getByLabel("Filter operator 1", { exact: true }).selectOption("GREATER_THAN");
  await dialog.getByLabel("Filter value 1", { exact: true }).fill("25");
  await dialog.getByLabel("Filter field 1", { exact: true }).selectOption("status");
  await expect(dialog.getByLabel("Filter operator 1", { exact: true })).toHaveValue("EQUALS");
  await expect(dialog.getByLabel("Filter value 1", { exact: true })).toHaveValue("");
  await expect(dialog.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
  await dialog.getByLabel("Filter field 1", { exact: true }).selectOption("statusRaw");
  await dialog.getByLabel("Filter operator 1", { exact: true }).selectOption("IS_NOT_SET");
  await expect(dialog.getByLabel("Filter value 1", { exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect
    .poll(() => rules(requests[requests.length - 1]))
    .toEqual([{ field: "statusRaw", operator: "IS_NOT_SET", values: [] }]);
});

test("entity filters display names, search and submit multiple IDs", async ({ page }) => {
  const entityRequests: URL[] = [];
  await page.route("**/api/admin/networks?**", async (route) => {
    const url = new URL(route.request().url());
    entityRequests.push(url);
    const search = url.searchParams.get("q") ?? "";
    const rows = search.toLowerCase().includes("second")
      ? [{ id: "net-2", name: "Second Network" }]
      : [
          { id: "net-1", name: "First Network" },
          { id: "net-2", name: "Second Network" },
        ];
    await route.fulfill({ json: { ok: true, rows, total: rows.length } });
  });
  const { dialog, requests } = await mockLogs(page, "clicks");
  await addField(dialog, 1, "affiliateNetworkId");
  await dialog.getByLabel("Filter operator 1", { exact: true }).selectOption("IN_LIST");
  const value = dialog.getByLabel("Filter value 1", { exact: true });
  await value.click();
  await page.getByRole("option", { name: "First Network (net-1)", exact: true }).click();
  await page.getByRole("option", { name: "Second Network (net-2)", exact: true }).click();
  await page.keyboard.press("Escape");
  await dialog.getByLabel("Search Affiliate Network", { exact: true }).fill("Second");
  await expect.poll(() => entityRequests.some((url) => url.searchParams.get("q") === "Second")).toBe(true);
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect
    .poll(() => rules(requests[requests.length - 1]))
    .toEqual([{ field: "affiliateNetworkId", operator: "IN_LIST", values: ["net-1", "net-2"] }]);
});

test("entity options load beyond the first page without losing selected IDs", async ({ page }) => {
  const requests: URL[] = [];
  await page.route("**/api/admin/campaigns?**", async (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    const offset = Number(url.searchParams.get("offset"));
    const rows =
      offset === 0
        ? Array.from({ length: 100 }, (_, i) => ({ id: `camp-${i}`, name: `Campaign ${i}` }))
        : [{ id: "camp-100", name: "Campaign beyond first page" }];
    await route.fulfill({ json: { ok: true, rows, total: 101 } });
  });
  const { dialog, requests: logRequests } = await mockLogs(page, "clicks");
  await addField(dialog, 1, "campaignId");
  const value = dialog.getByLabel("Filter value 1", { exact: true });
  await value.selectOption("camp-0");
  await dialog.getByRole("button", { name: "Load more options", exact: true }).click();
  await expect(value.locator('option[value="camp-100"]')).toContainText("Campaign beyond first page");
  await expect(value).toHaveValue("camp-0");
  await expect(dialog.getByRole("button", { name: "Load more options", exact: true })).toHaveCount(0);
  expect(requests.some((url) => url.searchParams.get("offset") === "100")).toBe(true);
  await value.selectOption("camp-100");
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect
    .poll(() => rules(logRequests[logRequests.length - 1]))
    .toEqual([{ field: "campaignId", operator: "EQUALS", values: ["camp-100"] }]);
});

test("archived entity IDs can be entered even when no active option exists", async ({ page }) => {
  await page.route("**/api/admin/campaigns?**", (route) => route.fulfill({ json: { ok: true, rows: [], total: 0 } }));
  const { dialog, requests } = await mockLogs(page, "clicks");
  await addField(dialog, 1, "campaignId");
  await expect(dialog.getByLabel("Filter value 1", { exact: true }).locator('option[value="old-id"]')).toHaveCount(0);
  await dialog.getByLabel("Enter Campaign ID", { exact: true }).fill("old-id");
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect
    .poll(() => rules(requests[requests.length - 1]))
    .toEqual([{ field: "campaignId", operator: "EQUALS", values: ["old-id"] }]);
  await page.getByTestId("filters").click();
  await expect(dialog.getByLabel("Enter Campaign ID", { exact: true })).toHaveValue("old-id");
  await expect(dialog.getByLabel("Filter value 1", { exact: true })).toHaveValue("old-id");
});

test("entity and enum multi-selects show several rows at a readable height", async ({ page }) => {
  await page.route("**/api/admin/campaigns?**", (route) =>
    route.fulfill({ json: { ok: true, rows: [{ id: "camp-1", name: "Campaign One" }], total: 1 } }),
  );
  const { dialog } = await mockLogs(page, "conversions");
  await addField(dialog, 1, "campaignId");
  await dialog.getByLabel("Filter operator 1", { exact: true }).selectOption("IN_LIST");
  await addField(dialog, 2, "status");
  await dialog.getByLabel("Filter operator 2", { exact: true }).selectOption("IN_LIST");
  for (const index of [1, 2]) {
    const select = dialog.getByLabel(`Filter value ${index}`, { exact: true });
    await expect(select).toBeVisible();
    await select.click();
    const listbox = page.getByRole("listbox").last();
    await expect(listbox).toBeVisible();
    const bounds = await listbox.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.height).toBeGreaterThanOrEqual(30);
    await page.keyboard.press("Escape");
  }
});

test("custom date end is retained in unsorted clicks requests", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-10T04:00:00.000Z"));
  const { dialog, requests } = await mockLogs(page, "clicks");
  await dialog.getByRole("button", { name: "Date range", exact: true }).click();
  await dialog.getByRole("button", { name: "2026-11-03", exact: true }).click();
  await dialog.getByRole("button", { name: "2026-11-05", exact: true }).click();
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect.poll(() => requests[requests.length - 1].searchParams.get("until_iso")).toBe("2026-11-05T16:00:00.000Z");
  expect(requests[requests.length - 1].searchParams.get("since_iso")).toBe("2026-11-02T16:00:00.000Z");
  expect(requests[requests.length - 1].searchParams.get("sort")).toBeNull();
});

test("filter dialog stays usable on desktop and narrow screens", async ({ page }, testInfo) => {
  await page.route("**/api/admin/networks?**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        total: 2,
        rows: [
          { id: "net-1", name: "First Network" },
          { id: "net-2", name: "Second Network" },
        ],
      },
    }),
  );
  await page.setViewportSize({ width: 1280, height: 900 });
  const { dialog } = await mockLogs(page, "clicks");
  await addField(dialog, 1, "affiliateNetworkId");
  await dialog.getByLabel("Filter operator 1", { exact: true }).selectOption("IN_LIST");
  await dialog.getByLabel("Filter value 1", { exact: true }).click();
  await page.getByRole("option", { name: "First Network (net-1)", exact: true }).click();
  await page.getByRole("option", { name: "Second Network (net-2)", exact: true }).click();
  await page.keyboard.press("Escape");
  await addField(dialog, 2, "cost");
  await dialog.getByLabel("Filter operator 2", { exact: true }).selectOption("GREATER_OR_EQUAL");
  await dialog.getByLabel("Filter value 2", { exact: true }).fill("0");
  await dialog.screenshot({ path: testInfo.outputPath("filters-desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  const bounds = await dialog.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  for (const label of [
    "Filter field 1",
    "Filter operator 1",
    "Filter value 1",
    "Enter Affiliate Network ID",
    "Filter value 2",
  ]) {
    const input = dialog.getByLabel(label, { exact: true });
    await input.scrollIntoViewIfNeeded();
    const rect = await input.boundingBox();
    expect(rect).not.toBeNull();
    expect(rect!.x + rect!.width, label).toBeLessThanOrEqual(bounds!.x + bounds!.width);
  }
  const apply = dialog.getByRole("button", { name: "Apply", exact: true });
  await apply.scrollIntoViewIfNeeded();
  await expect(apply).toBeVisible();
  await expect(apply).toBeEnabled();
  await dialog.screenshot({ path: testInfo.outputPath("filters-mobile.png") });
  await apply.click();
  await expect(dialog).toHaveCount(0);
});

test("entity search debounces rapid input and cancels obsolete requests", async ({ page }) => {
  const searches: string[] = [];
  let firstPending: (() => void) | undefined;
  const aborted: string[] = [];
  page.on("requestfailed", (request) => aborted.push(request.url()));
  await page.route("**/api/admin/campaigns?**", async (route) => {
    const search = new URL(route.request().url()).searchParams.get("q") ?? "";
    searches.push(search);
    if (search === "first")
      await new Promise<void>((resolve) => {
        firstPending = resolve;
      });
    await route.fulfill({ json: { ok: true, rows: [], total: 0 } }).catch(() => {});
  });
  const { dialog } = await mockLogs(page, "clicks");
  await addField(dialog, 1, "campaignId");
  const search = dialog.getByLabel("Search Campaign", { exact: true });
  await search.fill("f");
  await search.fill("fi");
  await search.fill("first");
  await expect.poll(() => searches.includes("first")).toBe(true);
  expect(searches).not.toContain("f");
  expect(searches).not.toContain("fi");
  await search.fill("second");
  await expect.poll(() => searches.includes("second")).toBe(true);
  await expect.poll(() => aborted.some((url) => url.includes("q=first"))).toBe(true);
  firstPending?.();
});
