import { expect, test } from "@playwright/test";

import { mockParityApi, stabilize } from "./parity/fixtures";
import { seedLocale } from "./helpers";

test.beforeEach(async ({ page }) => {
  await seedLocale(page);
});

// #609/B02：Trends 窄屏工具栏几何验收。
// 视口均为 CSS px；768/800 侧栏默认展开（AppShell innerWidth>=768），320/390 为抽屉态。
// 验收：页面级 scrollWidth ≤ innerWidth+1；4 个粒度按钮各自位于粒度组（overflow:hidden）容器边界内、
// 两两不重叠、可触达；右侧日期/筛选/刷新/列设置可见可达（click trial，无副作用）；
// 默认 Days 初态（URL 无 segment）真实切换到非默认 Hours 时选中态与 URL 参数值同步；1280 单行作为回归。
// 本 spec 不依赖 FLOW_LOCAL_FIXTURE（不抢 8811 槽），由协调器分配浏览器槽后运行。
const VIEWPORTS = [320, 390, 768, 800, 1280];

function withinViewport(box: { x: number; width: number }, viewportWidth: number): boolean {
  return box.x >= 0 && box.x + box.width <= viewportWidth + 1;
}

test.describe("Trends 工具栏窄屏可用性 (#609/B02)", () => {
  for (const width of VIEWPORTS) {
    test(`${width}px：无页面横溢，粒度/日期/筛选/刷新可见可触达`, async ({ page }) => {
      const mock = await mockParityApi(page);
      await stabilize(page, width, 720);
      await page.goto("/trends");
      // 证明在目标页（sr-only 标题仍可被 Playwright 判定 visible），且未落进错误态。
      await expect(page.getByRole("heading", { name: "Trends", exact: true })).toBeVisible();
      await expect(page.getByTestId("trends-table")).toBeVisible();
      expect(mock.unmocked, `unmocked admin APIs: ${mock.unmocked.join(", ")}`).toEqual([]);

      // 页面级不横溢
      const dims = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(dims.scrollWidth).toBeLessThanOrEqual(dims.innerWidth + 1);

      // 4 个粒度按钮各自完全可见且两两不重叠
      const group = page.getByRole("group", { name: /Time granularity|时间粒度/i });
      await expect(group).toBeVisible();
      const buttons = group.getByRole("button");
      await expect(buttons).toHaveCount(4);
      const boxes = await buttons.evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height };
        }),
      );
      for (const b of boxes) {
        expect(withinViewport(b, dims.innerWidth), `粒度按钮越界：${JSON.stringify(b)}`).toBe(true);
      }
      // 负控：粒度组 .tc-seg 带 overflow:hidden（styles.css），布局越出组 border box 的按钮会被裁剪；
      // 各按钮必须完整落在粒度组容器边界内。
      const seg = await group.boundingBox();
      expect(seg).not.toBeNull();
      for (const b of boxes) {
        expect(
          b.x >= seg!.x &&
            b.x + b.width <= seg!.x + seg!.width &&
            b.y >= seg!.y &&
            b.y + b.height <= seg!.y + seg!.height,
          `粒度按钮越出粒度组（会被 overflow:hidden 裁剪）：${JSON.stringify(b)} vs 组 ${JSON.stringify(seg!)}`,
        ).toBe(true);
      }
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i];
          const b = boxes[j];
          const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
          expect(overlap, `粒度按钮重叠：${JSON.stringify(a)} 与 ${JSON.stringify(b)}`).toBe(false);
        }
      }

      // 可触达性：粒度按钮全部经 Playwright actionability（可见/稳定/不被遮挡/可接收事件）trial 验证。
      for (const name of ["Months", "Weekdays", "Days", "Hours"]) {
        await group.getByRole("button", { name, exact: true }).click({ trial: true });
      }

      // 右侧日期/筛选/刷新/列设置：可见、在视口内且真实可点击（trial 无副作用，不开弹层）
      const rightControls = [
        page.getByRole("button", { name: /^(?:Date range|Time Range|Time range|时间范围)/ }),
        page.getByRole("button", { name: /^Filters/ }),
        page.getByRole("button", { name: /Refresh|刷新/ }),
        page.getByTestId("column-picker"),
      ];
      for (const control of rightControls) {
        await expect(control).toBeVisible();
        const box = await control.boundingBox();
        expect(box, `boundingBox 为空：${await control.evaluate((el) => el.outerHTML)}`).not.toBeNull();
        expect(withinViewport(box!, dims.innerWidth), `右侧控件越界：${JSON.stringify(box)}`).toBe(true);
        await control.click({ trial: true });
      }

      // 交互与 URL（#141/产品契约，report-url-state.ts:56）：默认 Days 被规范省略、URL 无 segment；
      // 从该明确初态真实切换到非默认 Hours，选中态与 URL 参数值同步。
      expect(new URL(page.url()).searchParams.has("segment")).toBe(false);
      const hours = group.getByRole("button", { name: "Hours", exact: true });
      await hours.click();
      await expect(hours).toHaveAttribute("aria-pressed", "true");
      await expect.poll(() => new URL(page.url()).searchParams.get("segment")).toBe("hours");
    });
  }

  test("1280px 单行回归：粒度组与右侧日期按钮同一行", async ({ page }) => {
    const mock = await mockParityApi(page);
    await stabilize(page, 1280, 720);
    await page.goto("/trends");
    await expect(page.getByTestId("trends-table")).toBeVisible();
    expect(mock.unmocked, `unmocked admin APIs: ${mock.unmocked.join(", ")}`).toEqual([]);

    const group = page.getByRole("group", { name: /Time granularity|时间粒度/i });
    await expect(group).toBeVisible();
    const g = await group.boundingBox();
    const d = await page.getByRole("button", { name: /^(?:Date range|Time Range|Time range|时间范围)/ }).boundingBox();
    expect(g).not.toBeNull();
    expect(d).not.toBeNull();
    expect(Math.abs(g!.y - d!.y)).toBeLessThanOrEqual(2);
  });
});
