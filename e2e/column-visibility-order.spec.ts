import { expect, test, type Page } from "@playwright/test";
import { seedLocale } from "./helpers";
import { readFile } from "node:fs/promises";

test.beforeEach(async ({ page }) => {
  await seedLocale(page);
});

async function mockApis(page: Page) {
  await page.route("**/api/**", (route) =>
    route.fulfill({ json: { ok: true, rows: [], items: [], total: 0, currency: "USD" } }),
  );
  const row = {
    id: 1,
    clickId: "click-1",
    conversionId: "conversion-1",
    createdAt: "2026-11-10T20:20:00Z",
    ts: "2026-11-10T20:20:00Z",
    campaignId: "campaign-a",
    offerId: "offer-a",
    conversionType: "sale",
    status: "approved",
    revenue: 12,
    payout: 2,
    cost: 1,
    currency: "USD",
    clicks: 10,
    uniques: 8,
    conversions: 1,
    profit: 11,
    roi: 11,
    values: ["offer-a"],
    bucket: "2026-11-10 00:00:00",
  };
  await page.route(/\/api\/(admin\/(clicks|conversions)|report\/(over|group))(\?|$)/, (route) =>
    route.fulfill({ json: { ok: true, rows: [row], has_more: false, dims: ["offerId"], next_before: null } }),
  );
}

for (const [path, tableId, target, targetKey] of [
  ["/reports/clicks", "click-table", "Date and time", "ts"],
  ["/reports/conversions", "conversion-table", "Click UUID", "clickId"],
  ["/trends", "trends-table", "UC (campaign)", "uniques"],
  ["/reports/create", "report-table", "UC (campaign)", "uniques"],
] as const) {
  test(`${path}: hidden columns retain their full order across reload and CSV export`, async ({ page }) => {
    await mockApis(page);
    if (path === "/reports/create") await seedLocale(page);
    await page.goto(path);
    if (path === "/reports/create") {
      await page.getByLabel("Grouping 1").selectOption("offerId");
      await page.getByRole("button", { name: "Create", exact: true }).click();
    }
    const table = page.getByTestId(tableId);
    const headers = table.locator("thead th");
    await expect(headers.first()).toBeVisible();
    const defaults = await headers.allTextContents();
    const handle = table.getByRole("button", { name: `Reorder ${target}`, exact: true });
    await handle.focus();
    await page.keyboard.press("Alt+ArrowLeft");
    const ordered = await headers.allTextContents();
    expect(ordered).not.toEqual(defaults);
    await page.getByTestId("column-picker").click();
    await page.getByTestId(`col-toggle-${targetKey}`).uncheck();
    await expect(table.getByRole("columnheader", { name: target, exact: true })).toHaveCount(0);
    await page.reload();
    if (path === "/reports/create") {
      await page.getByLabel("Grouping 1").selectOption("offerId");
      await page.getByRole("button", { name: "Create", exact: true }).click();
    }
    await page.getByTestId("column-picker").click();
    await page.getByTestId(`col-toggle-${targetKey}`).check();
    await expect(headers).toHaveText(ordered);
    await page.getByTestId(`col-toggle-${targetKey}`).uncheck();
    await page.getByTestId("column-picker").click();
    await headers
      .first()
      .getByRole("button", { name: /调整列序/ })
      .focus();
    await page.keyboard.press("Alt+ArrowRight");
    const otherColumns = ordered.filter((label) => label.trim() !== target);
    const reorderedOthers = [otherColumns[1]!, otherColumns[0]!, ...otherColumns.slice(2)];
    let next = 0;
    const restored = ordered.map((label) => (label.trim() === target ? label : reorderedOthers[next++]!));
    await page.getByTestId("column-picker").click();
    await page.getByTestId(`col-toggle-${targetKey}`).check();
    await expect(headers).toHaveText(restored);
    await page.getByTestId("column-picker").click();
    const downloaded = page.waitForEvent("download");
    await page.getByTestId("export").click();
    const csv = await readFile((await (await downloaded).path())!, "utf8");
    expect(
      csv
        .split(/\r?\n/)[0]!
        .replace(/^\uFEFF/, "")
        .split(","),
    ).toEqual(restored.map((text) => text.trim()));
    await page.getByTestId("column-picker").click();
    await page.getByRole("button", { name: "Reset", exact: true }).click();
    await expect(headers).toHaveText(defaults);
  });
}

test("existing report grid and selector preferences migrate once without losing either order", async ({ page }) => {
  await mockApis(page);
  await page.addInitScript(() => {
    if (sessionStorage.getItem("column-migration-seeded")) return;
    localStorage.setItem("reportgrid.trends-table.order.v1", JSON.stringify(["cost", "day", "clicks"]));
    localStorage.setItem("trends.columns.v1", JSON.stringify(["clicks", "cost"]));
    sessionStorage.setItem("column-migration-seeded", "1");
  });
  await page.goto("/trends");
  const headers = page.getByTestId("trends-table").locator("thead th");
  await expect(headers).toHaveText(["Clicks", "Day", "Cost"]);
  await page.getByTestId("column-picker").click();
  await page.getByTestId("col-toggle-clicks").uncheck();
  await page.reload();
  await page.getByTestId("column-picker").click();
  await page.getByTestId("col-toggle-clicks").check();
  await expect(headers).toHaveText(["Clicks", "Day", "Cost"]);
});

test("legacy Click UUID selection keeps its position through the full-order migration", async ({ page }) => {
  await mockApis(page);
  await page.addInitScript(() => {
    if (sessionStorage.getItem("column-migration-seeded")) return;
    localStorage.setItem("clicklog.columns.v2", JSON.stringify(["subId", "ip", "ts"]));
    sessionStorage.setItem("column-migration-seeded", "1");
  });
  await page.goto("/reports/clicks");
  const headers = page.getByTestId("click-table").locator("thead th");
  await expect(headers).toHaveText(["Click UUID", "IP", "Date and time"]);
  await page.getByTestId("column-picker").click();
  await page.getByTestId("col-toggle-clickId").uncheck();
  await page.reload();
  await page.getByTestId("column-picker").click();
  await page.getByTestId("col-toggle-clickId").check();
  await expect(headers).toHaveText(["Click UUID", "IP", "Date and time"]);
});
