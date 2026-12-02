import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { parseCsv } from "../web/src/lib/csv";
import type { ClickRow } from "../web/src/lib/clicks";
import type { ConversionRow } from "../web/src/lib/conversions";
import { mockBrandingApi, mockEntityApi, seedLocale } from "./helpers";

test.beforeEach(async ({ page }) => {
  await seedLocale(page);
});

const HISTORY_LIMIT = 2 * 1024 * 1024;
const HISTORY_FAILURE =
  "Export history record could not be confirmed. The file was downloaded; check export history before exporting again.";
const CAMPAIGN = { id: "1", name: 'Campaign, "报告"', state: "active" };
const METRICS = { clicks: 5, uniques: 3, conversions: 1, revenue: 2, cost: 1, payout: 1, profit: 1, roi: 1 };
const TIMESTAMP = "2026-11-03T10:00:00.000Z";

const CLICK: ClickRow = {
  ts: TIMESTAMP,
  clickId: "73c88557-5f69-4591-b3dd-b5fc62119147",
  campaignId: "1",
  offerId: "2",
  flowId: null,
  landingId: null,
  sourceId: null,
  subId: null,
  country: "US",
  device: "mobile",
  os: "Android",
  browser: "Chrome",
  isBot: false,
  isUnique: true,
};
const CONVERSION: ConversionRow = {
  id: 1,
  conversionId: "fixture-conversion",
  clickId: CLICK.clickId,
  campaignId: "1",
  offerId: "2",
  flowId: null,
  landingId: null,
  sourceId: null,
  status: "approved",
  conversionType: "sale",
  statusRaw: "sale",
  revenue: 2,
  payout: 1,
  cost: 1,
  currency: "USD",
  isUnique: true,
  createdAt: TIMESTAMP,
  attributed: true,
};

test.beforeEach(async ({ page }) => {
  // Route all API requests to local mocks, including shell requests unrelated to the export.
  await page.route("**/api/**", (route) =>
    route.fulfill({ json: { ok: true, rows: [], total: 0, settings: {}, status: "ok" } }),
  );
  await mockEntityApi(page);
  await mockBrandingApi(page);
  await page.route("**/api/runtime/currency", (route) => route.fulfill({ json: { currency: "USD" } }));
  await page.route("**/api/runtime/custom-metrics**", (route) => route.fulfill({ json: { ok: true, items: [] } }));
});

async function mockCampaigns(page: Page, campaigns: Array<typeof CAMPAIGN>) {
  await page.route(/\/api\/admin\/campaigns(?:\?|$)/, (route) => {
    const url = new URL(route.request().url());
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? 25);
    return route.fulfill({
      json: { ok: true, total: campaigns.length, rows: campaigns.slice(offset, offset + limit) },
    });
  });
}

async function downloadAndRead(page: Page, button: Locator, historyStatus: 201 | 413 | 503) {
  await page.route("**/api/admin/exports", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const { content } = route.request().postDataJSON() as { content: string };
    if (historyStatus !== 201) {
      const error = historyStatus === 413 ? "export content too large" : "history unavailable";
      return route.fulfill({ status: historyStatus, json: { ok: false, error } });
    }
    // Simulate the real endpoint's UTF-8 content limit, including the BOM.
    if (Buffer.byteLength(content, "utf8") > HISTORY_LIMIT) {
      return route.fulfill({ status: 413, json: { ok: false, error: "export content too large" } });
    }
    return route.fulfill({ status: 201, json: { ok: true, row: { id: "1" } } });
  });
  const [download, response] = await Promise.all([
    page.waitForEvent("download"),
    page.waitForResponse(
      (candidate) =>
        new URL(candidate.url()).pathname === "/api/admin/exports" && candidate.request().method() === "POST",
    ),
    button.click(),
  ]);
  const file = await readFile(await download.path());
  const body = response.request().postDataJSON() as { fileName: string; format: string; content: string };
  expect(response.status()).toBe(historyStatus);
  expect(body.fileName).toBe(download.suggestedFilename());
  expect(body.format).toBe("csv");
  expect([...file.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(file.equals(Buffer.from(body.content, "utf8"))).toBe(true);
  expect(file.byteLength).toBeLessThanOrEqual(HISTORY_LIMIT);
  return { file, name: body.fileName, rows: parseCsv(file.toString("utf8")) };
}

async function expectHistoryFailure(page: Page) {
  await expect(page.getByText(HISTORY_FAILURE, { exact: false })).toBeVisible({ timeout: 4000 });
}

test("campaign list truncates only complete CSV rows and submits exactly the downloaded UTF-8 bytes", async ({
  page,
}) => {
  // Each name stays below the real 200-character limit. Unicode and quoted line breaks exercise byte and row boundaries.
  const campaigns = Array.from({ length: 4000 }, (_, index) => ({
    ...CAMPAIGN,
    id: String(index + 1),
    name: `Campaign ${index + 1}, "${"报".repeat(175)}"\nready`,
  }));
  await mockCampaigns(page, campaigns);
  await page.goto("/campaigns?ui=mantine");
  const { file, rows } = await downloadAndRead(page, page.getByTestId("campaigns-export"), 201);
  const [header, ...records] = rows;
  expect(records.length).toBeGreaterThan(0);
  expect(records.length).toBeLessThan(campaigns.length);
  expect(HISTORY_LIMIT - file.byteLength).toBeLessThan(1024);
  expect(records.every((row) => row.length === header.length)).toBe(true);
  const nameColumn = header.indexOf("Name");
  expect(nameColumn).toBeGreaterThanOrEqual(0);
  expect(records.map((row) => row[nameColumn])).toEqual(campaigns.slice(0, records.length).map(({ name }) => name));
  const notice = page.getByTestId("export-note");
  await expect(notice).toContainText(`Exported ${records.length.toLocaleString("en-US")} matching`);
  await expect(notice).toContainText(/limit/i);
});

for (const { ui, control, filename, status } of [
  { ui: "legacy", control: "export", filename: "campaigns-24h.csv", status: 413 },
  { ui: "legacy", control: "row-export-1", filename: "campaigns-1.csv", status: 503 },
  { ui: "mantine", control: "row-export-1", filename: "campaigns-1.csv", status: 503 },
] as const) {
  test(`${ui} ${control} keeps the CSV download and explains HTTP ${status} history failure`, async ({ page }) => {
    await mockCampaigns(page, [CAMPAIGN]);
    await page.goto(`/campaigns?ui=${ui}`);
    const { name, rows } = await downloadAndRead(page, page.getByTestId(control), status);
    expect(name).toBe(filename);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toContain(CAMPAIGN.name);
    await expectHistoryFailure(page);
  });
}

test("Trends keeps the downloaded report and explains a history failure", async ({ page }) => {
  await page.route("**/api/report/over?**", (route) =>
    route.fulfill({ json: { ok: true, rows: [{ bucket: "2026-11-03 00:00:00", ...METRICS }] } }),
  );
  await page.goto("/reports/trends");
  const { name, rows } = await downloadAndRead(page, page.getByTestId("export"), 503);
  expect(name).toMatch(/^trends-.*\.csv$/);
  expect(rows).toHaveLength(2);
  await expectHistoryFailure(page);
});

test("Create report keeps the downloaded report and explains a history failure", async ({ page }) => {
  await page.route("**/api/report/group?**", (route) =>
    route.fulfill({ json: { ok: true, dims: ["offerId"], rows: [{ values: ["offer-x"], ...METRICS }] } }),
  );
  await page.goto("/reports/create");
  await page.getByLabel("Grouping 1").selectOption("offerId");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const { name, rows } = await downloadAndRead(page, page.getByTestId("export"), 503);
  expect(name).toBe("report-offerId.csv");
  expect(rows).toHaveLength(2);
  expect(rows[1]).toContain("#offer-x");
  await expectHistoryFailure(page);
});

for (const { kind, data, id } of [
  { kind: "clicks", data: CLICK, id: CLICK.clickId },
  { kind: "conversions", data: CONVERSION, id: CONVERSION.conversionId },
]) {
  test(`${kind} keeps the log download and explains a history failure`, async ({ page }) => {
    await page.route(`**/api/admin/${kind}?**`, (route) =>
      route.fulfill({ json: { ok: true, rows: [data], next_before: null, next_before_id: null } }),
    );
    await page.goto(`/reports/${kind}`);
    const { name, rows } = await downloadAndRead(page, page.getByTestId("export"), 503);
    expect(name).toMatch(new RegExp(`^${kind}-log-.*\\.csv$`));
    expect(rows).toHaveLength(2);
    expect(rows[1].join(",")).toContain(id);
    await expectHistoryFailure(page);
  });
}
