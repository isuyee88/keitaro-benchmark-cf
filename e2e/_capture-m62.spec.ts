import { test, type Page } from "@playwright/test";

import { mockEntityApi } from "./helpers";

// M6.2 自测截图（默认跳过）：用于与 tmp/parity-baseline/shots 的参考截图逐页对比。
// 用法：CAPTURE_PARITY=1 npx playwright test e2e/_capture-m62.spec.ts
const OUT = "tmp/parity-baseline/ours";

declare const process: { env: Record<string, string | undefined> };

test.skip(!process.env.CAPTURE_PARITY, "set CAPTURE_PARITY=1 to capture parity screenshots");

const SUMMARY = {
  ok: true,
  since: "",
  clicks: 160,
  uniques: 110,
  conversions: 5,
  rejected: 0,
  cost: 0.423,
  revenue: 12.5,
  payout: 3,
  profit: 12.077,
  roi: 0.2855,
  conversionRate: 0.0313,
};

const HOURS = [
  {
    bucket: "2026-11-03 00:00:00",
    clicks: 6,
    uniques: 5,
    conversions: 0,
    cost: 0,
    revenue: 0,
    profit: 0,
    cr: 0,
    roi: 0,
  },
  {
    bucket: "2026-11-03 01:00:00",
    clicks: 12,
    uniques: 9,
    conversions: 1,
    cost: 0.1,
    revenue: 2,
    profit: 1.9,
    cr: 0.083,
    roi: 19,
  },
  {
    bucket: "2026-11-03 02:00:00",
    clicks: 20,
    uniques: 16,
    conversions: 2,
    cost: 0.2,
    revenue: 4.5,
    profit: 4.3,
    cr: 0.1,
    roi: 21.5,
  },
  {
    bucket: "2026-11-03 03:00:00",
    clicks: 34,
    uniques: 25,
    conversions: 0,
    cost: 0.05,
    revenue: 0,
    profit: -0.05,
    cr: 0,
    roi: -1,
  },
  {
    bucket: "2026-11-03 04:00:00",
    clicks: 48,
    uniques: 33,
    conversions: 2,
    cost: 0.073,
    revenue: 6,
    profit: 5.927,
    cr: 0.041,
    roi: 81.2,
  },
];

const DAYS = [
  {
    bucket: "2026-10-30 00:00:00",
    clicks: 110,
    uniques: 80,
    conversions: 4,
    cost: 0.3,
    revenue: 10,
    profit: 9.7,
    cr: 0.036,
    roi: 32.3,
  },
  {
    bucket: "2026-10-31 00:00:00",
    clicks: 90,
    uniques: 60,
    conversions: 2,
    cost: 0.2,
    revenue: 4,
    profit: 3.8,
    cr: 0.022,
    roi: 19,
  },
  {
    bucket: "2026-11-01 00:00:00",
    clicks: 140,
    uniques: 95,
    conversions: 6,
    cost: 0.4,
    revenue: 15,
    profit: 14.6,
    cr: 0.043,
    roi: 36.5,
  },
  {
    bucket: "2026-11-02 00:00:00",
    clicks: 120,
    uniques: 88,
    conversions: 3,
    cost: 0.34,
    revenue: 7.5,
    profit: 7.16,
    cr: 0.025,
    roi: 21.1,
  },
  {
    bucket: "2026-11-03 00:00:00",
    clicks: 160,
    uniques: 110,
    conversions: 5,
    cost: 0.42,
    revenue: 12.5,
    profit: 12.08,
    cr: 0.031,
    roi: 28.8,
  },
];

const DIMS: Record<string, Array<Record<string, unknown>>> = {
  campaignId: [
    { campaignId: "Meta Ads Food Delivery Promo", clicks: 110, uniques: 80, conversions: 4 },
    { campaignId: "Search Retargeting", clicks: 50, uniques: 30, conversions: 1 },
  ],
  landingId: [
    { landingId: "Little Caesars", clicks: 110, uniques: 80, conversions: 4 },
    { landingId: "Pizza Hut", clicks: 50, uniques: 30, conversions: 1 },
  ],
  offerId: [
    { offerId: "Little Caesars", clicks: 110, uniques: 80, conversions: 4 },
    { offerId: "Dominos", clicks: 50, uniques: 30, conversions: 1 },
  ],
  sourceId: [{ sourceId: "Facebook.com", clicks: 110, uniques: 80, conversions: 4 }],
};

const CLICK_ROWS = [
  {
    ts: "2026-11-03T13:56:15Z",
    clickId: "01a1a1b2-646b-71c9-8477-b6d5923e17a4",
    campaignId: "Meta Ads Food Delivery Promo",
    offerId: "https://littlecaesars.com/en-us",
    flowId: null,
    landingId: null,
    sourceId: "Facebook.com",
    subId: "34tqp99.2.14gvrd",
    country: "US",
    device: "mobile",
    os: "Android",
    browser: "Chrome",
    isBot: false,
    isUnique: true,
  },
  {
    ts: "2026-11-03T13:41:02Z",
    clickId: "01a1a1b3-2a11-7c88-9c01-2f9a0f7e3b21",
    campaignId: "Search Retargeting",
    offerId: "https://pizzahut.com",
    flowId: null,
    landingId: null,
    sourceId: "Facebook.com",
    subId: "s-2",
    country: "DE",
    device: "desktop",
    os: "Windows",
    browser: "Chrome",
    isBot: false,
    isUnique: true,
  },
];

const CONVERSION_ROWS = [
  {
    id: 2,
    conversionId: "cv-2",
    clickId: "01a1a1b2-646b-71c9-8477-b6d5923e17a4",
    campaignId: "Meta Ads Food Delivery Promo",
    offerId: "Little Caesars",
    flowId: null,
    landingId: null,
    sourceId: null,
    status: "approved",
    statusRaw: "sale",
    revenue: 8,
    payout: 2,
    createdAt: "2026-11-03T13:58:00.000Z",
    attributed: true,
  },
  {
    id: 1,
    conversionId: "cv-1",
    clickId: "01a1a1b3-2a11-7c88-9c01-2f9a0f7e3b21",
    campaignId: "Search Retargeting",
    offerId: "Pizza Hut",
    flowId: null,
    landingId: null,
    sourceId: null,
    status: "rejected",
    statusRaw: "rejected",
    revenue: 0,
    payout: 0,
    createdAt: "2026-11-03T13:44:00.000Z",
    attributed: false,
  },
];

async function mockAll(page: Page) {
  await mockEntityApi(page);
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", iat: 1, exp: 9999999999 }),
    }),
  );
  await page.route("**/api/health", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, status: "ok", environment: "test", db: "ok", version: "test" }),
    }),
  );
  await page.route("**/api/stats/summary**", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(SUMMARY) }),
  );
  await page.route("**/api/report/group**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        dims: ["sourceId", "country"],
        since: "",
        metrics: true,
        rows: [
          {
            values: ["Facebook.com", "US"],
            clicks: 110,
            uniques: 80,
            conversions: 4,
            cost: 0.3,
            revenue: 10,
            payout: 3,
            profit: 9.7,
            cr: 0.036,
            epc: 0.09,
            roi: 32.3,
          },
          {
            values: ["Facebook.com", "DE"],
            clicks: 50,
            uniques: 30,
            conversions: 1,
            cost: 0.123,
            revenue: 2.5,
            payout: 0.5,
            profit: 2.377,
            cr: 0.02,
            epc: 0.05,
            roi: 19.3,
          },
        ],
      }),
    }),
  );
  await page.route("**/api/report/over**", (r) => {
    const url = new URL(r.request().url());
    const bucket = url.searchParams.get("bucket");
    if (bucket) {
      return r.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, bucket, since: "", rows: bucket === "hour" ? HOURS : DAYS }),
      });
    }
    const dim = url.searchParams.get("dim") ?? "campaignId";
    return r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, dim, since: "", rows: DIMS[dim] ?? DIMS.campaignId }),
    });
  });
  await page.route("**/api/admin/clicks**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        since: "",
        limit: 25,
        rows: CLICK_ROWS,
        next_before: null,
        next_before_id: null,
      }),
    }),
  );
  await page.route("**/api/admin/conversions**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        since: "",
        limit: 50,
        rows: CONVERSION_ROWS,
        next_before: null,
        next_before_id: null,
      }),
    }),
  );
}

test("capture M6.2 report pages", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await mockAll(page);

  await page.goto("/");
  await page.getByTestId("kpi-clicks").waitFor();
  await page.getByRole("cell", { name: "Meta Ads Food Delivery Promo" }).first().waitFor();
  await page.screenshot({ path: `${OUT}/dashboard.png`, fullPage: true });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: `${OUT}/dashboard-1440.png`, fullPage: true });
  await page.setViewportSize({ width: 1280, height: 720 });

  await page.goto("/reports/trends");
  await page.getByRole("cell", { name: "2026-11-03", exact: true }).first().waitFor();
  await page.screenshot({ path: `${OUT}/trends.png`, fullPage: true });

  await page.goto("/reports/create");
  await page.getByLabel("Grouping 1").selectOption("sourceId");
  await page.getByLabel("Grouping 2").selectOption("country");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.getByRole("cell", { name: "Facebook.com", exact: true }).first().waitFor();
  await page.screenshot({ path: `${OUT}/create-report.png`, fullPage: true });

  await page.goto("/reports/clicks");
  await page.getByRole("cell", { name: "01a1a1b2-646b-71c9-8477-b6d5923e17a4", exact: true }).waitFor();
  await page.screenshot({ path: `${OUT}/clicks-log.png`, fullPage: true });

  await page.goto("/reports/conversions");
  await page.getByRole("cell", { name: "cv-2", exact: true }).waitFor();
  await page.screenshot({ path: `${OUT}/conversions-log.png`, fullPage: true });
});
