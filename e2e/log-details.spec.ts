import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import { pinReportTimezone, seedLocale } from "./helpers";
import type { ClickRow } from "../web/src/lib/clicks";
import type { ConversionRow } from "../web/src/lib/conversions";

test.describe.configure({ mode: "serial" });

const click: ClickRow = {
  clickId: "click-1",
  ts: "2026-01-01 00:30:00",
  campaignId: "campaign-a",
  offerId: "offer-a",
  flowId: "flow-a",
  landingId: null,
  sourceId: "source-a",
  subId: null,
  country: "JP",
  device: "mobile",
  os: "iOS",
  browser: "Safari",
  isBot: false,
  isUnique: false,
  cost: 0,
  requestContext: {
    ip: "203.0.113.10",
    asn: 0,
    city: "Tokyo",
    secFetchMode: "navigate",
    secFetchDest: "document",
    secFetchSite: "cross-site",
  },
  context: { userAgent: "<img src=x onerror=alert(1)>", authorization: "never-render-secret", rawCf: { secret: true } },
  subIds: ["广告组一"],
};
const conversion: ConversionRow = {
  id: 1,
  conversionId: "conversion-1",
  clickId: "click-1",
  campaignId: "campaign-a",
  offerId: "offer-a",
  flowId: "flow-a",
  landingId: null,
  sourceId: "source-a",
  status: "approved",
  conversionType: "sale",
  statusRaw: "sale",
  revenue: 0,
  payout: 0,
  cost: 0,
  currency: "EUR",
  isUnique: false,
  attributed: true,
  createdAt: "2026-01-01T00:30:00+08:00",
  contextState: "captured",
  contextCapturedAt: "2025-12-31T16:20:00Z",
  requestContext: click.requestContext,
  context: { userAgent: "fixture-agent" },
  clickDimensions: { country: "JP", device: "mobile", isBot: false },
  subIds: click.subIds,
};
type Kind = "clicks" | "conversions";
async function mock(
  page: Page,
  kind: Kind,
  row: ClickRow | ConversionRow,
  options: { error?: boolean; delay?: Promise<void>; empty?: boolean; timezone?: string } = {},
) {
  const requests: URL[] = [];
  await seedLocale(page);
  await page.route("**/api/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/admin/bootstrap")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          me: { ok: true, sub: "admin", role: "administrator" },
          currency: "USD",
          timezone: options.timezone ?? "UTC",
          customMetrics: [],
        }),
      });
    if (new URL(route.request().url()).pathname === "/api/admin/notifications")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
      });
    const url = new URL(route.request().url());
    if (url.pathname === "/api/runtime/currency") return route.fulfill({ json: { ok: true, currency: "USD" } });
    if (url.pathname === "/api/admin/conversions/1/history")
      return route.fulfill({ json: { ok: true, conversionId: conversion.conversionId, rows: [], nextBeforeId: null } });
    if (url.pathname === "/api/admin/exports" && route.request().method() === "POST")
      return route.fulfill({ json: { ok: true, row: { id: "fixture-export" } } });
    if (url.pathname === "/api/admin/" + kind) {
      requests.push(url);
      if (options.delay) await options.delay;
      if (options.error) return route.fulfill({ status: 503, json: { ok: false, error: "fixture_unavailable" } });
      const second = url.searchParams.has("before") || Number(url.searchParams.get("offset")) > 0;
      return route.fulfill({
        json: {
          ok: true,
          rows: options.empty ? [] : [row],
          has_more: !second,
          next_before: second ? null : "2026-01-01T00:00:00Z",
          next_before_id: second ? null : kind === "clicks" ? "click-1" : 1,
          context_snapshot_iso: "2026-01-02T00:00:00Z",
        },
      });
    }
    return route.fulfill({ status: 501, json: { ok: false, error: "unexpected_api" } });
  });
  return requests;
}
const field = (page: Page, key: string) =>
  page
    .getByRole("dialog")
    .getByTestId("detail-" + key)
    .locator("dd");
const title = (kind: Kind) => (kind === "clicks" ? "Click details" : "Conversion details");
const table = (page: Page, kind: Kind) => page.getByTestId(kind === "clicks" ? "click-table" : "conversion-table");

for (const kind of ["clicks", "conversions"] as const) {
  test(kind + ": text selection and browser navigation cannot leave a stale detail open", async ({ page }) => {
    await mock(page, kind, kind === "clicks" ? click : conversion);
    await page.goto("/reports/" + kind + "?range=7d");
    const row = table(page, kind).locator("tbody tr").first();
    const selected = await row
      .locator("td")
      .filter({ hasText: "campaign-a" })
      .first()
      .evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
        const selected = window.getSelection()?.toString();
        element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        return selected;
      });
    expect(selected).toBe("#campaign-a");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await page.getByTestId("filters").click();
    const filters = page.getByRole("dialog", { name: "Filters", exact: true });
    await filters.getByRole("button", { name: "Date range", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Date range", exact: true })
      .getByRole("button", { name: "Yesterday", exact: true })
      .click();
    await filters.getByRole("button", { name: "Apply", exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("range")).toBe("yesterday");
    await table(page, kind)
      .getByRole("button", { name: /View .* details/ })
      .click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.goForward();
    await expect(table(page, kind).getByRole("button", { name: /View .* details/ })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
  test(kind + ": hidden columns retain keyboard details and Missing fields is operable", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript((kind) => {
      localStorage.setItem(
        kind === "clicks" ? "clicklog.columns.v2" : "conversionlog.columns.v2",
        JSON.stringify(["country"]),
      );
    }, kind);
    await mock(page, kind, kind === "clicks" ? click : conversion);
    await page.goto("/reports/" + kind);
    const trigger = table(page, kind).getByRole("button", { name: /View .* details/ });
    await trigger.focus();
    await trigger.press("Enter");
    await expect(page.getByRole("button", { name: "Close", exact: true })).toBeFocused();
    const copies = page
      .getByRole("dialog")
      .locator("dl")
      .getByRole("button", { name: /^Copy / });
    expect(await copies.count()).toBeGreaterThanOrEqual(3);
    for (const copy of await copies.all()) {
      await page.keyboard.press("Tab");
      await expect(copy).toBeFocused();
    }
    await page.keyboard.press("Tab");
    const summary = page.getByRole("dialog").locator("summary");
    await expect(summary).toBeFocused();
    await summary.press("Enter");
    await expect(field(page, "osVersion")).toBeVisible();
    await page.keyboard.press("Tab");
    const jsonToggle = page.getByTestId("log-detail-json-viewer-toggle");
    await expect(jsonToggle).toBeFocused();
    await page.keyboard.press("Tab");
    const jsonCopy = page.getByTestId("log-detail-json-viewer-copy");
    await expect(jsonCopy).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Close", exact: true })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(jsonCopy).toBeFocused();
    const bounds = await page.getByRole("dialog").boundingBox();
    expect(bounds!.width).toBeLessThanOrEqual(390);
    await page.getByRole("dialog").screenshot({ path: testInfo.outputPath(kind + "-mobile.png") });
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  });

  test(kind + ": grouped details preserve the full catalog and support keyboard copying", async ({ page }) => {
    await page.addInitScript(() => {
      const copied: string[] = [];
      Object.defineProperty(window, "copiedDetailValues", { value: copied });
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (value: string) => {
            copied.push(value);
          },
        },
      });
    });
    const record = kind === "clicks" ? click : conversion;
    await mock(page, kind, record);
    await page.goto("/reports/" + kind);
    const trigger = table(page, kind).getByRole("button", { name: /View .* details/ });
    await trigger.focus();
    await trigger.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog.locator("h3:visible")).toHaveText([
      "IDs",
      "Data",
      "Device",
      "GEO",
      "Connection & IP",
      "Parameters",
      "Finance",
      "Calendar",
      "Metrics",
      ...(kind === "conversions" ? ["Status history"] : []),
    ]);
    await expect(dialog.getByRole("region", { name: "IDs", exact: true }).getByTestId("detail-clickId")).toBeVisible();
    await expect(
      dialog.getByRole("region", { name: "Connection & IP", exact: true }).getByTestId("detail-ip"),
    ).toBeVisible();
    const missing = await dialog.locator('details [data-testid^="detail-"]').count();
    await expect(dialog.locator("summary")).toHaveText("Missing fields (" + missing + ")");
    await dialog.locator("summary").click();
    const fieldIds = await dialog
      .locator('[data-testid^="detail-"]')
      .evaluateAll((elements) => elements.map((element) => element.getAttribute("data-testid")));
    expect(fieldIds.length).toBeGreaterThan(70);
    expect(new Set(fieldIds).size).toBe(fieldIds.length);
    const copyId = dialog.getByRole("button", { name: "Copy Click UUID", exact: true });
    await copyId.focus();
    await copyId.press("Enter");
    await expect(dialog.getByRole("status")).toHaveText("Copied Click UUID.");
    for (const label of ["IP", "User agent"]) {
      await dialog.getByRole("button", { name: "Copy " + label, exact: true }).focus();
      await page.keyboard.press("Space");
      await expect(dialog.getByRole("status")).toHaveText("Copied " + label + ".");
    }
    expect(
      await page.evaluate(() => (window as unknown as { copiedDetailValues: string[] }).copiedDetailValues),
    ).toEqual(["click-1", "203.0.113.10", kind === "clicks" ? click.context!.userAgent : "fixture-agent"]);
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  });

  test(kind + ": clipboard denial keeps the displayed value available for manual copying", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async () => {
            throw new Error("denied");
          },
        },
      });
    });
    await mock(page, kind, kind === "clicks" ? click : conversion);
    await page.goto("/reports/" + kind);
    await table(page, kind)
      .getByRole("button", { name: /View .* details/ })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Copy Click UUID", exact: true }).click();
    await expect(dialog.getByRole("status")).toHaveText(
      "Could not copy Click UUID. Select the value and copy it manually.",
    );
    await expect(field(page, "clickId")).toHaveText("click-1");
  });

  test(kind + ": long grouped details fit 390px and have no serious accessibility findings", async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const record = { ...(kind === "clicks" ? click : conversion), context: { userAgent: "a".repeat(1024) } };
    await mock(page, kind, record);
    await page.goto("/reports/" + kind);
    await table(page, kind)
      .getByRole("button", { name: /View .* details/ })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("summary").click();
    const dims = await dialog.evaluate((element) => ({ client: element.clientWidth, scroll: element.scrollWidth }));
    expect(dims.scroll).toBe(dims.client);
    expect(dims.client).toBeGreaterThanOrEqual(340);
    expect(dims.client).toBeLessThanOrEqual(374);
    await expect(field(page, "userAgent")).toHaveText("a".repeat(1024));
    const violations = (await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations;
    expect(violations.filter((v) => ["critical", "serious"].includes(v.impact ?? ""))).toEqual([]);
  });

  test(kind + ": reconnect failure invalidates open details until data is recovered", async ({ page, context }) => {
    await page.clock.install({ time: new Date("2026-01-02T00:00:00Z") });
    const options = { error: false };
    const requests = await mock(page, kind, kind === "clicks" ? click : conversion, options);
    await page.goto("/reports/" + kind);
    await table(page, kind)
      .getByRole("button", { name: /View .* details/ })
      .click();
    await expect(page.getByRole("dialog")).toBeVisible();
    const count = requests.length;
    options.error = true;
    await context.setOffline(true);
    await page.clock.fastForward(61000);
    await context.setOffline(false);
    await expect.poll(() => requests.length).toBeGreaterThan(count);
    await expect(page.getByTestId("query-error-log")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(table(page, kind).getByRole("button", { name: /View .* details/ })).toBeDisabled();
    options.error = false;
    await page.getByRole("button", { name: /Refresh|刷新/, exact: true }).click();
    await table(page, kind)
      .getByRole("button", { name: /View .* details/ })
      .click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test(kind + ": row click and keyboard preserve query, cursor, sort and focus", async ({ page }) => {
    const requests = await mock(page, kind, kind === "clicks" ? click : conversion);
    const filters = JSON.stringify([{ field: "campaignId", operator: "EQUALS", values: ["campaign-a"] }]);
    await page.goto(
      "/reports/" +
        kind +
        "?since=2025-12-01T00:00:00.000Z&until=2026-02-01T00:00:00.000Z&filters=" +
        encodeURIComponent(filters),
    );
    if (kind === "clicks") await page.getByRole("button", { name: "Sort by Date and time", exact: true }).click();
    await page.getByRole("button", { name: /下一页|Next page/ }).click();
    await expect(page.getByTestId("page-range")).toHaveText("26–26");
    const url = page.url();
    const query = requests.at(-1)!.search;
    const count = requests.length;
    const trigger = table(page, kind)
      .getByRole("button", { name: /View .* details/ })
      .first();
    await trigger.focus();
    await trigger.press("Enter");
    await expect(page.getByRole("dialog", { name: title(kind), exact: true })).toBeVisible();
    await expect(field(page, "clickId")).toHaveText("click-1");
    await expect(page.getByRole("dialog")).toContainText("Times are UTC");
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByTestId("page-range")).toHaveText("26–26");
    expect(page.url()).toBe(url);
    expect(requests.at(-1)!.search).toBe(query);
    expect(requests.length).toBe(count);
    await trigger.press("Space");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await table(page, kind).locator("tbody tr td").last().click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test(kind + ": distinguishes absent values and uncollected fields; text stays inert", async ({ page }, testInfo) => {
    await mock(page, kind, kind === "clicks" ? click : conversion);
    await page.goto("/reports/" + kind);
    await table(page, kind).locator("tbody tr").first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(field(page, kind === "clicks" ? "isUnique" : "unique")).toHaveText(kind === "clicks" ? "0" : "No");
    await expect(field(page, "ip")).toHaveText("203.0.113.10");
    await expect(field(page, "asn")).toHaveText("0");
    await expect(field(page, "subId1")).toHaveText("广告组一");
    await expect(field(page, "secFetchMode")).toHaveText("navigate");
    await expect(field(page, "secFetchDest")).toHaveText("document");
    await expect(field(page, "secFetchSite")).toHaveText("cross-site");
    await expect(page.getByRole("dialog")).not.toContainText("never-render-secret");
    await expect(page.getByRole("dialog").locator("img[src=x]")).toHaveCount(0);
    await page.getByRole("dialog").screenshot({ path: testInfo.outputPath(kind + "-overview.png") });
    await page.getByTestId("log-missing-fields-toggle").click();
    await expect(field(page, "landingId")).toHaveText("No value");
    await expect(field(page, "osVersion")).toHaveText(/No value|Not collected/);
    await page.getByRole("dialog").screenshot({ path: testInfo.outputPath(kind + "-details.png") });
  });

  test(kind + ": loading, failure, retry and empty data cannot open a phantom detail", async ({ page }) => {
    let release!: () => void;
    const options = {
      error: true,
      delay: new Promise<void>((resolve) => {
        release = resolve;
      }),
      empty: false,
    };
    await mock(page, kind, kind === "clicks" ? click : conversion, options);
    await page.goto("/reports/" + kind);
    await expect(table(page, kind)).toContainText("Loading…");
    await expect(table(page, kind).getByRole("button", { name: /View .* details/ })).toHaveCount(0);
    release();
    await expect(page.getByTestId("query-error-log")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    options.error = false;
    options.empty = true;
    await page.getByRole("button", { name: /Refresh|刷新/, exact: true }).click();
    await expect(table(page, kind)).toContainText(kind === "clicks" ? "No clicks" : "No conversions");
    await expect(table(page, kind).getByRole("button", { name: /View .* details/ })).toHaveCount(0);
    options.empty = false;
    await page.getByRole("button", { name: /Refresh|刷新/, exact: true }).click();
    await table(page, kind)
      .getByRole("button", { name: /View .* details/ })
      .click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });
}

for (const state of ["pending", "not_linked", "expired", "unavailable", "legacy_unknown", undefined] as const) {
  test("conversion context " + state + " never presents stale visitor facts as captured", async ({ page }) => {
    await mock(page, "conversions", { ...conversion, contextState: state });
    await page.goto("/reports/conversions");
    await table(page, "conversions").locator("tbody tr").first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(field(page, "campaignId")).toHaveText("#campaign-a");
    await expect(page.getByRole("dialog")).not.toContainText("203.0.113.10");
    await expect(page.getByRole("dialog").getByRole("button", { name: /Copy (IP|User agent)/ })).toHaveCount(0);
    await page.getByTestId("log-missing-fields-toggle").click();
    await expect(field(page, "ip")).toHaveText("Unavailable");
    await expect(field(page, "contextState")).not.toHaveText("Linked to original click");
  });
}

// #1538: every log timestamp follows the Settings → Main report timezone (the old `(UTC)` labels
// lied whenever the display timezone was not UTC). Browser timezone rotates across three zones to
// prove it never leaks into the rendered values; the displayed zone is varied independently, and
// the conversion fixture crosses midnight between UTC and Shanghai.
const DISPLAYED_TIME = {
  UTC: {
    clicks: ["2026-01-01 00:30:00", "2026", "01", "01", "00"],
    conversions: ["2025-12-31 16:30:00", "2025", "12", "31", "16"],
  },
  "Asia/Shanghai": {
    clicks: ["2026-01-01 08:30:00", "2026", "01", "01", "08"],
    conversions: ["2026-01-01 00:30:00", "2026", "01", "01", "00"],
  },
  "America/Los_Angeles": {
    clicks: ["2025-12-31 16:30:00", "2025", "12", "31", "16"],
    conversions: ["2025-12-31 08:30:00", "2025", "12", "31", "08"],
  },
} as const;

for (const browserTimezone of ["UTC", "Asia/Shanghai", "America/Los_Angeles"]) {
  test.describe("browser " + browserTimezone, () => {
    test.use({ timezoneId: browserTimezone });
    for (const [displayTimezone, expected] of Object.entries(DISPLAYED_TIME)) {
      for (const kind of ["clicks", "conversions"] as const) {
        test(kind + ": full time and date parts agree in " + displayTimezone, async ({ page }) => {
          await pinReportTimezone(page, displayTimezone);
          await page.addInitScript((kind) => {
            localStorage.setItem(
              kind === "clicks" ? "clicklog.columns.v2" : "conversionlog.columns.v2",
              JSON.stringify([kind === "clicks" ? "ts" : "createdAt", "year", "month", "day", "hour"]),
            );
          }, kind);
          await mock(page, kind, kind === "clicks" ? click : conversion, { timezone: displayTimezone });
          const [full, year, month, day, hour] = expected[kind];
          await page.goto("/reports/" + kind);
          await expect(table(page, kind)).toContainText(full);
          await table(page, kind).locator("tbody tr").first().click();
          await expect(page.getByRole("dialog")).toBeVisible();
          await expect(field(page, kind === "clicks" ? "ts" : "createdAt")).toHaveText(full);
          await expect(field(page, "year")).toHaveText(year);
          await expect(field(page, "month")).toHaveText(month);
          await expect(field(page, "day")).toHaveText(day);
          await expect(field(page, "hour")).toHaveText(hour);
          await page.keyboard.press("Escape");
          const downloaded = page.waitForEvent("download");
          await page.getByTestId("export").click();
          const stream = await (await downloaded).createReadStream();
          const chunks: Buffer[] = [];
          for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
          const csv = Buffer.concat(chunks).toString("utf8");
          expect(csv).toContain(`${full},${year},${month},${day},${hour}`);
        });
      }
    }
  });
}
