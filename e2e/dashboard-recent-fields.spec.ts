import { expect, test } from "@playwright/test";

import { seedLocale } from "./helpers";

test("Dashboard recent clicks uses the log Click UUID and full captured IP fields", async ({ page }) => {
  const ip = "2001:db8:1234:5678:9abc:def0:1234:5678";
  await page.route("**/api/**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        rows: [],
        items: [],
        total: 0,
        currency: "USD",
        clicks: 1,
        uniques: 1,
        conversions: 0,
        rejected: 0,
        cost: 0,
        revenue: 0,
        payout: 0,
        profit: 0,
        roi: 0,
        conversionRate: 0,
      },
    }),
  );
  await page.route("**/api/admin/clicks**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        rows: [
          {
            clickId: "original-click-uuid",
            ts: "2026-11-10T20:20:00Z",
            campaignId: "campaign-a",
            offerId: "offer-a",
            os: "Windows",
            browser: "Chrome",
            requestContext: { ip },
          },
        ],
        has_more: false,
      },
    }),
  );
  await seedLocale(page);
  await page.goto("/");
  const table = page.getByTestId("recent-clicks");
  await expect(table.getByRole("columnheader", { name: "Click UUID", exact: true })).toBeVisible();
  await expect(table.getByRole("columnheader", { name: "Event id", exact: true })).toHaveCount(0);
  await expect(table.getByRole("cell", { name: "original-click-uuid", exact: true })).toBeVisible();
  const ipCell = table.getByRole("cell", { name: ip, exact: true });
  await expect(ipCell).toBeVisible();
  expect(await ipCell.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});
