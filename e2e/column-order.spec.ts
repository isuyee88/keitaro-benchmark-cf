import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { seedLocale } from "./helpers";

test.beforeEach(async ({ page }) => {
  await seedLocale(page);
});

async function dragColumn(page: Page, from: Locator, to: Locator) {
  const start = (await from.boundingBox())!;
  const end = (await to.boundingBox())!;
  // Start on the header label itself, not the drag handle.
  await page.mouse.move(start.x + 12, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 10 });
  await page.mouse.up();
}

async function mockApis(page: Page) {
  await page.addInitScript(() => localStorage.setItem("offers.ui", "legacy"));
  const requests: URL[] = [];
  await page.route("**/api/**", (route) => {
    if (new URL(route.request().url()).pathname === "/api/admin/notifications")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
      });
    const url = new URL(route.request().url());
    requests.push(url);
    return route.fulfill({ json: { ok: true, rows: [], items: [], total: 0, currency: "USD" } });
  });
  return requests;
}

test("Escape cancels a header drag without sorting and preserves the next intentional click", async ({ page }) => {
  const requests = await mockApis(page);
  await page.goto("/reports/clicks");
  const header = page.getByTestId("click-table").locator('th:has([data-col-key="clickId"])');
  const sortable = header.getByRole("button", { name: "按 Click UUID 排序", exact: true });
  await expect(sortable).toBeVisible();
  const before = await page.getByTestId("click-table").locator("thead th").allTextContents();
  const box = (await sortable.boundingBox())!;
  await page.mouse.move(box.x + 8, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 28, box.y + box.height / 2);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  await page.mouse.up();
  await page.waitForTimeout(150);
  expect(
    requests.filter((url) => url.pathname === "/api/admin/logs/clicks").some((url) => url.searchParams.has("sort")),
  ).toBe(false);
  await expect(page.getByTestId("click-table").locator("thead th")).toHaveText(before);
  await page.waitForTimeout(300);
  await sortable.click();
  await expect.poll(() => requests.at(-1)?.searchParams.get("sort")).toBe("clickId");
});

for (const [path, table] of [
  ["/reports/clicks", "click-table"],
  ["/reports/conversions", "conversion-table"],
  ["/trends", "trends-table"],
  ["/reports/create", "report-table"],
] as const) {
  test(`${path}: whole header drag and picker keyboard order agree and persist`, async ({ page }) => {
    const requests = await mockApis(page);
    await page.goto(path);
    const headers = page.getByTestId(table).locator("thead [data-col-key]");
    await expect(headers.first()).toBeVisible();
    const original = await headers.allTextContents();
    expect(original.length).toBeGreaterThan(2);
    // Keep the fixed date/dimension key in place on Trends; move two selectable metrics.
    const first = path === "/trends" ? 1 : 0;
    const before = requests.length;
    await dragColumn(page, headers.nth(first + 1), headers.nth(first));
    await expect(headers.nth(first)).toHaveText(original[first + 1]);
    expect(requests.slice(before).some((url) => url.searchParams.has("sort"))).toBe(false);

    await page.getByTestId("column-picker").click();
    const firstPicker = page.locator('[data-testid="column-order-list"] [data-column-key]').first();
    await expect(firstPicker).toContainText(original[first + 1]!.replace(/⇅$/, ""));
    await firstPicker.getByRole("button", { name: /调整列序/ }).focus();
    await page.keyboard.press("Alt+ArrowDown");
    await expect(headers.nth(first)).toHaveText(original[first]!);
    await page.getByTestId("column-picker").click();
    await dragColumn(page, headers.nth(first + 1), headers.nth(first));
    await page.reload();
    await expect(headers.nth(first)).toHaveText(original[first + 1]!);
    await page.getByTestId("column-picker").click();
    const selectedBefore = await page.getByTestId("column-order-list").locator("input:checked").count();
    const pickerLabels = page
      .getByTestId("column-order-list")
      .locator("[data-column-key] > label > span:first-of-type");
    await dragColumn(page, pickerLabels.nth(1), pickerLabels.first());
    await expect(headers.nth(first)).toHaveText(original[first]!);
    await expect(page.getByTestId("column-order-list").locator("input:checked")).toHaveCount(selectedBefore);
    await page.getByRole("button", { name: "Reset", exact: true }).click();
    await page.reload();
    await expect(headers).toHaveText(original);
  });
}

test("Escape outside the picker preserves the next intentional checkbox click", async ({ page }) => {
  await mockApis(page);
  await page.goto("/reports/clicks");
  await page.getByTestId("column-picker").click();
  const row = page.getByTestId("column-order-list").locator('[data-column-key="clickId"]');
  const checkbox = row.getByRole("checkbox");
  await expect(checkbox).toBeChecked();
  const label = await row.locator("label span").first().boundingBox();
  if (!label) throw new Error("Missing picker label");
  const x = label.x + label.width / 2;
  const y = label.y + label.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 20, y, { steps: 4 });
  await page.keyboard.press("Escape");
  await page.mouse.move(10, 10);
  await page.mouse.up();
  await checkbox.click();
  await expect(checkbox).not.toBeChecked();
});

test("object tables accept dragging the header label and share picker order", async ({ page }) => {
  await mockApis(page);
  await page.goto("/offers");
  const table = page.getByTestId("entity-table").first();
  const headers = table.locator("thead [data-col-key]");
  await expect(headers.first()).toBeVisible();
  const original = await headers.allTextContents();
  await dragColumn(page, headers.nth(1), headers.nth(0));
  await expect(headers.first()).toHaveText(original[1]!);
  await page.getByTestId("column-picker").click();
  const list = page.getByTestId("column-order-list");
  await expect(list.locator("[data-column-key]").first()).toContainText(original[1]!);
  await list
    .locator("[data-column-key]")
    .first()
    .getByRole("button", { name: /调整列序/ })
    .focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(headers.first()).toHaveText(original[0]!);
  await page.reload();
  await expect(headers.first()).toHaveText(original[0]!);
});

for (const [path, table] of [
  ["/reports/clicks", "click-table"],
  ["/reports/conversions", "conversion-table"],
  ["/trends", "trends-table"],
  ["/reports/create", "report-table"],
] as const) {
  test(`${path}: header, cells, totals and CSV retain the same order after dragging`, async ({ page }) => {
    await mockApis(page);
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
    await page.goto(path);
    if (path === "/reports/create") {
      await page.getByLabel("Grouping 1").selectOption("offerId");
      await page.getByRole("button", { name: "Create", exact: true }).click();
    }
    const grid = page.getByTestId(table);
    const headers = grid.locator("thead [data-col-key]");
    await expect(grid.locator("tbody tr").first()).not.toContainText("No data");
    const before = await headers.allTextContents();
    // Move the date/grouping key too, ensuring CSV does not hard-code it in column one.
    await dragColumn(page, headers.first(), headers.nth(1));
    await expect(headers.nth(1)).toHaveText(before[0]!);
    const headerText = (await headers.allTextContents()).map((text) => text.replace(/⇅$/, "").trim());
    const downloadPromise = page.waitForEvent("download");
    await page.getByTestId("export").click();
    const download = await downloadPromise;
    const csv = await readFile((await download.path())!, "utf8");
    const expectedCsvHeaders = path === "/reports/create" ? headerText.filter((h) => h !== "Action") : headerText;
    expect(
      csv
        .split(/\r?\n/)[0]!
        .replace(/^\uFEFF/, "")
        .split(","),
    ).toEqual(expectedCsvHeaders);
    expect(csv.split(/\r?\n/)[1]!.split(",")).toHaveLength(expectedCsvHeaders.length);
    if (path === "/reports/create") {
      const totalCells = grid.getByTestId("report-totals").locator("td");
      await expect(totalCells.nth(headerText.indexOf("Offer"))).toHaveText("Σ");
      await expect(totalCells.nth(headerText.indexOf("Clicks"))).toHaveText("10");
    }
  });
}
