import { expect, test, type Locator, type Page } from "@playwright/test";

import { seedLocale } from "./helpers";

test.beforeEach(async ({ page }) => {
  await seedLocale(page, "en-US");
});
import AxeBuilder from "@axe-core/playwright";

const CURRENT_SINCE = "2026-11-10T16:00:00.000Z";
const WINDOW = "since=2026-11-11&until=2026-11-14";

async function mockChartApi(page: Page, conversionsAvailable = true): Promise<void> {
  await page.route("**/api/**", (route) => {
    if (new URL(route.request().url()).pathname === "/api/admin/notifications")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
      });
    const url = new URL(route.request().url());
    if (url.pathname === "/api/dashboard/bootstrap") {
      return route.fulfill({ status: 404, json: { ok: false } });
    }
    if (url.pathname === "/api/report/over" && url.searchParams.has("bucket")) {
      const since = url.searchParams.get("since_iso")!;
      const previous = since < CURRENT_SINCE;
      const day = Date.parse(since.slice(0, 10));
      return route.fulfill({
        json: {
          ok: true,
          conversion_metrics_available: conversionsAvailable,
          rows: [0, 1].map((index) => ({
            bucket: new Date(day + index * 86_400_000).toISOString().slice(0, 10),
            clicks: (index === 0 ? 2 : 3) * (previous ? 10 : 1),
            uniques: index === 0 ? 1 : 2,
            conversions: 1,
            cr: 1 / ((index === 0 ? 2 : 3) * (previous ? 10 : 1)),
            cost: index === 0 ? 0.0035 : 7,
            revenue: previous ? 99.5 : index === 0 ? 12.5 : 100,
            profit: previous ? -1.25 : index === 0 ? -3.5 : 10,
            roi: previous ? -0.5 : index === 0 ? -0.25 : 2,
          })),
        },
      });
    }
    return route.fulfill({
      json: {
        ok: true,
        rows: [],
        items: [],
        total: 0,
        has_more: false,
        currency: "USD",
        clicks: 5,
        uniques: 3,
        conversions: 2,
        cost: 7.0035,
        revenue: 112.5,
        payout: 0,
        profit: 6.5,
        roi: 0,
        conversionRate: 0.4,
      },
    });
  });
}

async function mockWideChartApi(page: Page): Promise<void> {
  const rows = Array.from({ length: 7 }, (_, index) => ({
    bucket: `2026-11-${String(8 + index).padStart(2, "0")}`,
    clicks: 10 + index,
    uniques: 5 + index,
    conversions: 1,
    cr: 0.1,
    cost: 1 + index,
    revenue: 20 + index,
    profit: 10 + index,
    roi: 0.5,
  }));
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/admin/notifications")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
      });
    if (url.pathname === "/api/dashboard/bootstrap") return route.fulfill({ status: 404, json: { ok: false } });
    if (url.pathname === "/api/report/over" && url.searchParams.has("bucket")) {
      return route.fulfill({
        json: { ok: true, conversion_metrics_available: true, rows },
      });
    }
    return route.fulfill({
      json: {
        ok: true,
        rows: [],
        items: [],
        total: 0,
        has_more: false,
        currency: "USD",
        clicks: 0,
        uniques: 0,
        conversions: 0,
        cost: 0,
        revenue: 0,
        payout: 0,
        profit: 0,
        roi: 0,
        conversionRate: 0,
      },
    });
  });
}

async function hoverFirstBucket(page: Page): Promise<Locator> {
  const chart = page.getByTestId("dashboard-chart");
  const curve = chart.locator(".tc-chart-line").first();
  await expect(curve).toBeVisible();
  const position = await curve.evaluate((element) => {
    const path = element as SVGPathElement;
    const first = path.getPointAtLength(0);
    const matrix = path.getScreenCTM();
    if (!matrix) throw new Error("Chart curve has no screen coordinates");
    const screen = new DOMPoint(first.x, first.y).matrixTransform(matrix);
    return { x: screen.x, y: screen.y };
  });
  await page.mouse.move(position.x, position.y);
  const tooltip = chart.locator(".tc-chart-tooltip");
  await expect(tooltip).toBeVisible();
  return tooltip;
}

function value(page: Page, tooltip: Locator, label: string): Locator {
  return tooltip
    .locator(".tc-chart-tooltip-item")
    .filter({ has: page.getByText(label, { exact: true }) })
    .locator(".tc-chart-tooltip-item-value");
}

async function expectUncovered(tooltipValue: Locator): Promise<void> {
  const uncovered = await tooltipValue.evaluate((element) => {
    const wrapper = element.closest<HTMLElement>(".tc-chart-tooltip")!;
    const bounds = element.getBoundingClientRect();
    // Chart tooltips ignore pointer events; temporarily enable them to inspect actual stacking.
    const previous = wrapper.style.pointerEvents;
    wrapper.style.pointerEvents = "auto";
    try {
      const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      return !!hit && wrapper.contains(hit);
    } finally {
      wrapper.style.pointerEvents = previous;
    }
  });
  expect(uncovered, "Tooltip values should remain above adjacent report rows").toBe(true);
}

test("Dashboard tooltip shows current and comparison business values on normalized curves", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await mockChartApi(page);
  await page.goto(`/?${WINDOW}&compare=prev`);
  await expect(page.getByTestId("dashboard-chart").locator(".tc-chart-legend-item")).toHaveCount(14);
  const tooltip = await hoverFirstBucket(page);

  await expect(value(page, tooltip, "Clicks")).toHaveText("2");
  await expect(value(page, tooltip, "Comparison · Clicks")).toHaveText("20");
  await expect(value(page, tooltip, "Cost")).toHaveText("$0.0035");
  await expect(value(page, tooltip, "Revenue (confirmed)")).toHaveText("$12.50");
  await expect(value(page, tooltip, "Profit/Loss (confirmed)")).toHaveText("$-3.50");
  await expect(value(page, tooltip, "ROI (confirmed)")).toHaveText("-25.00%");
  await expect(value(page, tooltip, "CR")).toHaveText("50.00%");
  expect(["transparent", "rgba(0, 0, 0, 0)"]).not.toContain(
    await value(page, tooltip, "CR").evaluate((element) => getComputedStyle(element).color),
  );
  await expect(value(page, tooltip, "Comparison · Revenue (confirmed)")).toHaveText("$99.50");
  await expect(value(page, tooltip, "Comparison · ROI (confirmed)")).toHaveText("-50.00%");
  await expectUncovered(value(page, tooltip, "UC (campaign)"));
  await page.screenshot({ path: testInfo.outputPath("dashboard-raw-tooltip.png"), fullPage: true });
});

for (const available of [true, false]) {
  test(`Trends tooltip retains raw counts with conversion metrics ${available ? "available" : "unavailable"}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await mockChartApi(page, available);
    await page.goto(`/reports/trends?${WINDOW}`);
    const chart = page.getByTestId("dashboard-chart");
    await expect(chart.locator(".tc-chart-legend-item")).toHaveCount(available ? 7 : 3);
    const tooltip = await hoverFirstBucket(page);

    await expect(value(page, tooltip, "Clicks")).toHaveText("2");
    await expect(value(page, tooltip, "Cost")).toHaveText("$0.0035");
    if (available) {
      // #498：Trends 图例/提示为 all 口径（Revenue 无 confirmed 后缀）；Dashboard 仍为 confirmed。
      await expect(value(page, tooltip, "Revenue")).toHaveText("$12.50");
      await expect(value(page, tooltip, "CR")).toHaveText("50.00%");
      await expectUncovered(value(page, tooltip, "UC (campaign)"));
    } else {
      await expect(tooltip.locator(".tc-chart-tooltip-item")).toHaveCount(3);
      await expect(tooltip).not.toContainText("Conv.");
      await expect(tooltip).not.toContainText("Revenue");
      await expect(tooltip).not.toContainText("ROI");
      await expect(tooltip).not.toContainText("CR");
    }
    await page.screenshot({ path: testInfo.outputPath(`trends-tooltip-${available}.png`), fullPage: true });
  });
}

// #1542 / F-DASH-14：图表可聚焦，方向键/Home/End/Escape 遍历桶并更新 tooltip；SVG 有 role=img + 摘要，
// 另有 visually-hidden 数据替代。鼠标 hover 不启用 live 播报（避免打扰），键盘操作才 announce。
test("Dashboard chart keyboard navigation, ARIA summary and data fallback", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await mockChartApi(page);
  await page.goto(`/?${WINDOW}`);
  const chart = page.getByTestId("dashboard-chart");
  await expect(chart).toHaveAttribute("role", "group");
  const svg = chart.locator("svg");
  await expect(svg).toHaveAttribute("role", "img");
  await expect(svg).toHaveAttribute("aria-label", /Chart from/);
  const summary = chart.getByTestId("chart-data-summary");
  await expect(summary.locator("li").first()).toBeVisible();
  const bucketCount = await summary.locator("li").count();
  expect(bucketCount).toBeGreaterThanOrEqual(2);
  await expect(summary.locator("li").first()).toContainText("Clicks 2");
  await expect(summary.locator("li").first()).toContainText("Cost $0.0035");
  const firstBucket = (await summary.locator("li").first().locator("span").first().textContent()) ?? "";
  const lastBucket = (await summary.locator("li").last().locator("span").first().textContent()) ?? "";

  await chart.focus();
  const tooltip = chart.locator(".tc-chart-tooltip");
  await page.keyboard.press("ArrowRight");
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveAttribute("role", "status");
  await expect(tooltip).toHaveAttribute("aria-live", "polite");
  await expect(tooltip).toContainText(firstBucket);
  await expect(value(page, tooltip, "Clicks")).toHaveText("2");
  await page.keyboard.press("ArrowRight");
  await expect(value(page, tooltip, "Clicks")).toHaveText("3");
  await page.keyboard.press("ArrowLeft");
  await expect(value(page, tooltip, "Clicks")).toHaveText("2");
  await page.keyboard.press("End");
  await expect(tooltip).toContainText(lastBucket);
  await page.keyboard.press("Home");
  await expect(tooltip).toContainText(firstBucket);
  await expect(value(page, tooltip, "Clicks")).toHaveText("2");
  await page.keyboard.press("Escape");
  await expect(tooltip).toHaveCount(0);

  // 纯鼠标 hover 不切到 live 播报。
  await chart.scrollIntoViewIfNeeded();
  await hoverFirstBucket(page);
  await expect(tooltip).toBeVisible();
  await expect(tooltip).not.toHaveAttribute("role", "status");

  const violations = (await new AxeBuilder({ page }).include('[data-testid="dashboard-chart"]').analyze()).violations;
  expect(violations.filter((v) => ["critical", "serious"].includes(v.impact ?? ""))).toEqual([]);
});

test.describe("Dashboard chart touch (390)", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("tap shows the tooltip and touch scrolling is not blocked", async ({ page }) => {
    await mockChartApi(page);
    await page.goto(`/?${WINDOW}`);
    const chart = page.getByTestId("dashboard-chart");
    const curve = chart.locator(".tc-chart-line").first();
    await expect(curve).toBeVisible();
    await chart.scrollIntoViewIfNeeded();
    const position = await curve.evaluate((element) => {
      const path = element as SVGPathElement;
      const first = path.getPointAtLength(0);
      const matrix = path.getScreenCTM();
      if (!matrix) throw new Error("Chart curve has no screen coordinates");
      const screen = new DOMPoint(first.x, first.y).matrixTransform(matrix);
      return { x: screen.x, y: screen.y };
    });
    await page.touchscreen.tap(position.x, position.y);
    const tooltip = chart.locator(".tc-chart-tooltip");
    await expect(tooltip).toBeVisible();
    await expect(value(page, tooltip, "Clicks")).toHaveText("2");
    // 不阻断触屏滚动：不设 touch-action:none。
    const touchAction = await chart.locator("svg").evaluate((element) => getComputedStyle(element).touchAction);
    expect(touchAction).not.toBe("none");
  });
});

// F-DASH-15：窄屏中段桶位 tooltip 不再按 55% 阈值左右切换而溢出；按实际宽度夹在图表容器内。
test.describe("Chart tooltip bounds (390)", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("keyboard and touch tooltip stays within the chart container and viewport for every bucket", async ({
    page,
  }) => {
    await mockWideChartApi(page);
    await page.goto("/?since=2026-11-08&until=2026-11-15&compare=prev");
    const chart = page.getByTestId("dashboard-chart");
    const tooltip = chart.locator(".tc-chart-tooltip");
    const rectOf = (locator: Locator) =>
      locator.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
      });
    const expectInside = async (label: string) => {
      await expect
        .poll(
          async () => {
            const [box, container] = await Promise.all([rectOf(tooltip), rectOf(chart)]);
            return box.left >= container.left - 0.5 && box.right <= container.right + 0.5;
          },
          { message: `${label}: tooltip should stay inside the chart container` },
        )
        .toBe(true);
      const [box, container] = await Promise.all([rectOf(tooltip), rectOf(chart)]);
      expect(box.left, `${label}: left within viewport`).toBeGreaterThanOrEqual(0);
      expect(box.right, `${label}: right within viewport`).toBeLessThanOrEqual(391);
      expect(container.left).toBeGreaterThanOrEqual(0);
      expect(container.right).toBeLessThanOrEqual(391);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
    };

    await chart.scrollIntoViewIfNeeded();
    await chart.focus();
    // 7 buckets + compare=prev → 14 legend/tooltip series, tooltip reaches its max width.
    for (const key of [
      "ArrowRight",
      "ArrowRight",
      "ArrowRight",
      "ArrowRight",
      "ArrowRight",
      "ArrowRight",
      "ArrowRight",
      "End",
      "Home",
    ]) {
      await page.keyboard.press(key);
      await expect(tooltip).toBeVisible();
      await expectInside(`keyboard ${key}`);
    }
    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);

    // Touch tap at the middle bucket also clamps the tooltip.
    const curve = chart.locator(".tc-chart-line").first();
    const middle = await curve.evaluate((element) => {
      const path = element as SVGPathElement;
      const mid = path.getPointAtLength(path.getTotalLength() / 2);
      const matrix = path.getScreenCTM();
      if (!matrix) throw new Error("Chart curve has no screen coordinates");
      const screen = new DOMPoint(mid.x, mid.y).matrixTransform(matrix);
      return { x: screen.x, y: screen.y };
    });
    await page.touchscreen.tap(middle.x, middle.y);
    await expect(tooltip).toBeVisible();
    await expectInside("touch middle");
  });
});
