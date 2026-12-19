import { expect, test, type Page } from "@playwright/test";

import { pinReportTimezone, seedLocale } from "./helpers";

const row = {
  id: 495,
  conversionId: "history-tid",
  clickId: "history-click",
  campaignId: "1",
  offerId: "2",
  flowId: null,
  landingId: null,
  sourceId: null,
  status: "rejected",
  conversionType: "rejected",
  statusRaw: "refund",
  revenue: 0,
  payout: 0,
  cost: 0,
  currency: "USD",
  isUnique: false,
  attributed: true,
  createdAt: "2026-11-28T00:00:00Z",
  clickDatetime: "2026-11-27T12:00:00Z",
  contextState: "legacy_unknown",
  contextCapturedAt: null,
};
const observation = (id: number, raw: string) => ({
  id,
  fromStatus: "approved",
  fromConversionType: "sale",
  fromStatusRaw: "paid",
  toStatus: "rejected",
  toConversionType: "rejected",
  toStatusRaw: raw,
  source: "postback",
  observedAt: "2026-11-28T01:00:00Z",
});

async function setup(page: Page, options: { fail?: boolean; failEarlier?: boolean; empty?: boolean } = {}) {
  await seedLocale(page);
  // clickDatetime 按 Settings → Main 的报表时区展示；固定 UTC，避免依赖预览机默认 Asia/Shanghai。
  await pinReportTimezone(page, "UTC");
  let failed = options.fail === true || options.failEarlier === true;
  const histories: URL[] = [];
  await page.route("**/api/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/admin/notifications")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
      });
    const url = new URL(route.request().url());
    if (url.pathname === "/api/admin/conversions/495/history") {
      histories.push(url);
      if (failed && (!options.failEarlier || url.searchParams.has("before_id")))
        return route.fulfill({ status: 502, json: { ok: false, error: "private-storage-details" } });
      return route.fulfill({
        json: {
          ok: true,
          conversionId: row.conversionId,
          rows: options.empty
            ? []
            : [observation(url.searchParams.has("before_id") ? 1 : 2, "<img src=x onerror=alert(1)>")],
          nextBeforeId: options.empty || url.searchParams.has("before_id") ? null : 2,
        },
      });
    }
    if (url.pathname === "/api/admin/conversions")
      return route.fulfill({ json: { ok: true, rows: [row], next_before: null, next_before_id: null } });
    if (url.pathname === "/api/runtime/currency") return route.fulfill({ json: { ok: true, currency: "USD" } });
    return route.fulfill({ status: 501, json: { ok: false } });
  });
  await page.goto("/reports/conversions?range=7d");
  await expect(page.getByTestId("conversion-table")).toContainText(row.conversionId);
  expect(histories).toHaveLength(0);
  await page.getByRole("button", { name: /View .* details/ }).click();
  return {
    histories,
    recover: () => {
      failed = false;
    },
  };
}

test("loads history only in details, paginates and renders untrusted statuses as text", async ({ page }) => {
  const { histories } = await setup(page);
  const history = page.getByTestId("conversion-status-history");
  await expect(history).toContainText("Postback");
  await expect(history).toContainText("<img src=x onerror=alert(1)>");
  await expect(history.locator("img")).toHaveCount(0);
  await expect(page.getByTestId("detail-clickDatetime")).toContainText("2026-11-27 12:00:00");
  await expect(page.getByTestId("detail-conversionId")).toContainText("Transaction ID (tid)");
  await history.getByRole("button", { name: "Load earlier history" }).click();
  await expect(history.locator("li")).toHaveCount(2);
  expect(histories.at(-1)?.searchParams.get("before_id")).toBe("2");
  expect(histories.slice(0, -1).every((url) => url.searchParams.get("before_id") === null)).toBe(true);
  await expect(history).toContainText("Earlier history may be missing");
});

test("history failure stays visible and retries without leaking server details", async ({ page }) => {
  const { histories, recover } = await setup(page, { fail: true });
  const history = page.getByTestId("conversion-status-history");
  await expect(history.getByRole("alert")).toHaveText("Status history could not be loaded.");
  await expect(page.getByRole("dialog")).not.toContainText("private-storage-details");
  const failedRequests = histories.length;
  recover();
  await history.getByRole("button", { name: "Retry history" }).click();
  await expect(history).toContainText("Postback");
  expect(histories.length).toBeGreaterThan(failedRequests);
});

test("legacy empty history is distinct from a failed lookup", async ({ page }) => {
  await setup(page, { empty: true });
  const history = page.getByTestId("conversion-status-history");
  await expect(history).toContainText("No recorded status history.");
  await expect(history.getByRole("alert")).toHaveCount(0);
});

test("earlier page failure preserves loaded rows and retries the same cursor", async ({ page }) => {
  const { histories, recover } = await setup(page, { failEarlier: true });
  const history = page.getByTestId("conversion-status-history");
  await expect(history.locator("li")).toHaveCount(1);
  await history.getByRole("button", { name: "Load earlier history" }).click();
  await expect(history.getByRole("alert")).toHaveText("Status history could not be loaded.");
  await expect(history.locator("li")).toHaveCount(1);
  await expect(history).not.toContainText("private-storage-details");
  expect(histories.at(-1)?.searchParams.get("before_id")).toBe("2");
  recover();
  await history.getByRole("button", { name: "Retry history" }).click();
  await expect(history.locator("li")).toHaveCount(2);
  await expect(history.getByRole("alert")).toHaveCount(0);
  expect(histories.slice(-2).map((url) => url.searchParams.get("before_id"))).toEqual(["2", "2"]);
});
