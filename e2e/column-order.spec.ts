import { expect, test, type Locator, type Page } from "@playwright/test";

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
  const requests: URL[] = [];
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    return route.fulfill({ json: { ok: true, rows: [], items: [], total: 0, currency: "USD" } });
  });
  return requests;
}

for (const [path, table] of [
  ["/reports/clicks", "click-table"],
  ["/reports/conversions", "conversion-table"],
  ["/trends", "trends-table"],
  ["/reports/create", "report-table"],
] as const) {
  test(`${path}: whole header drag and picker keyboard order agree and persist`, async ({ page }) => {
    const requests = await mockApis(page);
    await page.goto(path);
    const headers = page.getByTestId(table).locator("thead th");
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
    await expect(firstPicker).toContainText(original[first + 1]!);
    await firstPicker.getByRole("button", { name: /调整列序/ }).focus();
    await page.keyboard.press("Alt+ArrowDown");
    await expect(headers.nth(first)).toHaveText(original[first]!);
    await page.getByTestId("column-picker").click();
    await dragColumn(page, headers.nth(first + 1), headers.nth(first));
    await page.reload();
    await expect(headers.nth(first)).toHaveText(original[first + 1]!);
  });
}

test("object tables accept dragging the header label and share picker order", async ({ page }) => {
  await mockApis(page);
  await page.goto("/campaigns");
  const table = page.locator("table.tc-table").first();
  const headers = table.locator("thead th[data-col-key]");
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
