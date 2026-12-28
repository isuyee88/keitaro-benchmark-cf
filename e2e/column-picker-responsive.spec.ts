import { expect, test, type Page } from "@playwright/test";
import { seedLocale } from "./helpers";

async function closeSidebar(page: Page) {
  // 语言无关：创建页用例固定 en-US，其余用例默认 zh；两种侧栏开关文案都匹配。
  const toggle = page.getByRole("button", { name: /^(切换侧栏|Toggle sidebar)$/ });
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
      let prevBox: { x: number; y: number; width: number; height: number } | null = null;
      await expect
        .poll(async () => {
          const box = await panel.boundingBox();
          if (!box || box.x < 15 || box.x + box.width > width - 15) {
            prevBox = null;
            return false;
          }
          const settled =
            prevBox !== null &&
            Math.abs(box.x - prevBox.x) < 1 &&
            Math.abs(box.y - prevBox.y) < 1 &&
            Math.abs(box.width - prevBox.width) < 1 &&
            Math.abs(box.height - prevBox.height) < 1;
          prevBox = box;
          return settled;
        })
        .toBe(true);
      const wasChecked = await checkbox.isChecked();
      await checkbox.click();
      await expect(checkbox).toBeChecked({ checked: !wasChecked });
      await checkbox.click();
    }
    await panel.getByRole("button", { name: /^(Reset|重置)$/ }).click();
    await page.getByTestId("column-picker").click();
    await expect(panel).not.toBeVisible();
  });
}

test("create report grouping controls wrap without widening the document", async ({ page }) => {
  // 创建页双语后固定英文（Grouping N 锚点）。
  await seedLocale(page);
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

// #1545：ColumnPicker 收敛到 Mantine Popover（withinPortal/外点/Esc/焦点归还/ARIA 触发关系），
// 列搜索/全选/拖拽排序能力与现有 data-testid 契约保持不变。
test("column picker closes on Escape and outside click, returns focus and exposes ARIA state", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/reports/clicks");
  await closeSidebar(page);
  const trigger = page.getByTestId("column-picker");
  const panel = page.getByTestId("column-picker-panel");
  await expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");

  // Esc：只关面板，焦点归还触发按钮。
  await trigger.click();
  await expect(panel).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  const controls = await trigger.getAttribute("aria-controls");
  expect(controls).toBeTruthy();
  await expect(page.locator(`[id="${controls}"]`)).toHaveCount(1);
  // Portal：面板在 #root 之外，不被表格 overflow 容器裁剪。
  await expect.poll(() => panel.evaluate((el) => !document.getElementById("root")?.contains(el))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(trigger).toBeFocused();

  // 外点：关闭面板（点击非交互标题区不抢焦点回触发按钮，焦点留在用户点击的上下文）。
  await trigger.click();
  await expect(panel).toBeVisible();
  await page.locator("h1.page-title").click();
  await expect(panel).toHaveCount(0);
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
});

// #1535/F-ENTITY-04：实体列表列面板同样收敛到 Mantine Popover（Portal/ARIA/Esc/外点/焦点归还），
// 并保留列搜索/全选/拖拽/重置与既有 data-testid 契约；320 视口仍不溢出。
test("entity column panel is a portal dialog with search, select-all and focus return", async ({ page }) => {
  await seedLocale(page, "en-US");
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto("/campaigns");
  await closeSidebar(page);

  const trigger = page.getByTestId("campaigns-columns");
  const panel = page.getByTestId("column-picker-panel");
  await expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");

  await trigger.click();
  await expect(panel).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  const controls = await trigger.getAttribute("aria-controls");
  expect(controls).toBeTruthy();
  await expect(page.locator(`[id="${controls}"]`)).toHaveCount(1);
  await expect(panel).toHaveAttribute("role", "dialog");
  // Portal：面板在 #root 之外，不被页头/表格 overflow 容器裁剪。
  await expect.poll(() => panel.evaluate((el) => !document.getElementById("root")?.contains(el))).toBe(true);
  await expect
    .poll(async () => {
      const box = await panel.boundingBox();
      return Boolean(box && box.x >= 0 && box.x + box.width <= 320);
    })
    .toBe(true);

  // 列搜索 + 全选/取消全选：只作用于当前过滤结果。
  const search = panel.getByTestId("campaigns-column-search");
  const flowsOption = panel.getByTestId("campaigns-column-option-flows");
  const nameOption = panel.getByTestId("campaigns-column-option-name");
  await expect(search).toBeVisible();
  await expect(nameOption).toBeVisible();
  await expect(flowsOption).not.toBeChecked();
  await search.fill("Flows");
  await expect(flowsOption).toBeVisible();
  await expect(nameOption).toHaveCount(0);
  await expect(flowsOption).not.toBeChecked();
  const selectAll = panel.getByTestId("campaigns-column-select-all");
  await selectAll.check();
  await expect(flowsOption).toBeChecked();
  await selectAll.uncheck();
  await expect(flowsOption).not.toBeChecked();
  await search.fill("");
  await expect(nameOption).toBeVisible();

  // Reset 仍可用，面板保持打开。
  await panel.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(panel).toBeVisible();

  // 列重排（触摸端走面板左右移按钮）保留并同步表头顺序。
  await panel.getByTestId("campaigns-column-right-name").click();
  await expect
    .poll(() =>
      page
        .getByTestId("campaigns-table")
        .locator("thead th [data-col-key]")
        .evaluateAll((els) => els.map((el) => el.getAttribute("data-col-key"))),
    )
    .toContain("name");
  const reordered = await page
    .getByTestId("campaigns-table")
    .locator("thead th [data-col-key]")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-col-key")));
  expect(reordered[0]).toBe("id");
  expect(reordered[1]).toBe("name");
  await panel.getByRole("button", { name: "Reset", exact: true }).click();

  // Esc：关闭并从 Portal 归还焦点；不误关下层页面。
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(trigger).toBeFocused();

  // 外点关闭。
  await trigger.click();
  await expect(panel).toBeVisible();
  await page.getByTestId("object-list-campaigns").locator("h1").click();
  await expect(panel).toHaveCount(0);
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
});
