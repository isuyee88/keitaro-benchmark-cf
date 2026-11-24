import { expect, test, type Page } from "@playwright/test";

async function closeSidebar(page: Page) {
  const toggle = page.getByRole("button", { name: "切换侧栏", exact: true });
  if ((await toggle.getAttribute("aria-expanded")) === "true") await toggle.click();
}

test.beforeEach(async ({ page }) => {
  // Layout regression only; production API/data acceptance is recorded separately.
  await page.route("**/api/**", (route) =>
    route.fulfill({ json: { ok: true, rows: [], items: [], total: 0, currency: "USD" } }),
  );
});

for (const path of [
  "/reports/clicks",
  "/reports/conversions",
  "/reports/create",
  "/trends",
  "/campaigns",
  "/offers",
  "/landings",
  "/sources",
  "/flows",
  "/networks",
  "/domains",
]) {
  test(`${path}: column selector stays usable after narrow viewport resize`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(path);
    await closeSidebar(page);
    const panel = page.getByTestId("column-picker-panel");
    // 面板可能已默认展开；无条件点击开关会把它关掉。
    if (!(await panel.isVisible().catch(() => false))) await page.getByTestId("column-picker").click();
    const checkbox = panel.getByRole("checkbox").first();
    for (const width of [390, 768, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await expect
        .poll(async () => {
          const box = await panel.boundingBox();
          return Boolean(box && box.x >= 15 && box.x + box.width <= width - 15);
        })
        .toBe(true);
      const wasChecked = await checkbox.isChecked();
      await checkbox.click();
      await expect(checkbox).toBeChecked({ checked: !wasChecked });
      await checkbox.click();
    }
    await panel.getByRole("button", { name: "Reset", exact: true }).click();
    await page.getByTestId("column-picker").click();
    await expect(panel).not.toBeVisible();
  });
}

test("create report grouping controls wrap without widening the document", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/reports/create");
  await closeSidebar(page);
  for (const width of [390, 320, 768]) {
    await page.setViewportSize({ width, height: 844 });
    for (let index = 1; index <= 5; index++) {
      const control = page.getByLabel(`Grouping ${index}`, { exact: true });
      await expect(control).toBeVisible();
      const box = await control.boundingBox();
      expect(box?.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
  }
});
