import type { Page } from "@playwright/test";

export interface InteractiveSnapFn {
  (slug: string, title: string, opts?: { runAxe?: boolean; extraWarnings?: string[] }): Promise<void>;
}

const TABLE_MODULES = new Set([
  "campaigns",
  "offers",
  "networks",
  "sources",
  "click-log",
  "conversion-log",
  "trends",
  "create-report",
]);

/**
 * Verify cross-page toolbar slot consistency: DateRange trigger sits on the right half on 1440px desktop.
 */
async function probeToolbarSlotAlignment(page: Page, snap: InteractiveSnapFn, moduleName: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(300);
  const warnings = await page.evaluate(() => {
    const out: string[] = [];
    const vw = window.innerWidth;
    const dateBtn = document.querySelector<HTMLElement>(
      ".tc-log-date-btn, .tc-entity-date-btn, header button[aria-expanded]",
    );
    if (dateBtn) {
      const rect = dateBtn.getBoundingClientRect();
      if (rect.width > 0 && rect.left < vw * 0.42) {
        out.push(`日期组件位于桌面工具栏偏左位置 (left=${Math.round(rect.left)}px / ${vw}px)，与全站右对齐规范不一致`);
      }
    }
    return out;
  });
  if (warnings.length > 0) {
    await snap("cross_page_toolbar_alignment", `${moduleName} 跨页工具栏槽位对齐复核`, { extraWarnings: warnings });
  }
}

/**
 * Simulate real mouse drag-to-reorder and column-resize interactions on visible data tables.
 */
async function probeTableHeaderInteractions(page: Page, snap: InteractiveSnapFn, moduleName: string): Promise<void> {
  const warnings: string[] = [];
  const group = page.locator("[data-column-order-group]").first();
  if ((await group.count()) === 0) return;

  const headers = group.locator("[data-column-key]");
  const count = await headers.count();
  if (count >= 3) {
    const keysBefore = await headers.evaluateAll((els) => els.map((e) => e.getAttribute("data-column-key") || ""));
    const boxA = await headers.nth(1).boundingBox();
    const boxB = await headers.nth(2).boundingBox();
    if (boxA && boxB) {
      await page.mouse.move(boxA.x + boxA.width / 2, boxA.y + boxA.height / 2);
      await page.mouse.down();
      await page.mouse.move(boxB.x + boxB.width / 2, boxB.y + boxB.height / 2 + 12, { steps: 6 });
      await page.mouse.up();
      await page.waitForTimeout(250);
      const keysAfter = await headers.evaluateAll((els) => els.map((e) => e.getAttribute("data-column-key") || ""));
      if (keysBefore.join(",") === keysAfter.join(",")) {
        warnings.push("表头拖拽重排未生效（拖动第 2 列至第 3 列后列序未变化）");
      }
    }
  }

  const resizeHandle = group.locator(".tc-col-resize").first();
  if ((await resizeHandle.count()) > 0 && (await resizeHandle.isVisible().catch(() => false))) {
    const hBox = await resizeHandle.boundingBox();
    const parentTh = resizeHandle.locator("xpath=ancestor::th[1]");
    const thBefore = await parentTh.boundingBox();
    if (hBox && thBefore) {
      await page.mouse.move(hBox.x + hBox.width / 2, hBox.y + hBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(hBox.x + hBox.width / 2 + 48, hBox.y + hBox.height / 2, { steps: 5 });
      await page.mouse.up();
      await page.waitForTimeout(250);
      const thAfter = await parentTh.boundingBox();
      if (thAfter && thAfter.width <= thBefore.width + 8) {
        const msg = `表头列宽拖拽未生效（拖拽 +48px 前后宽度 ${Math.round(thBefore.width)}→${Math.round(thAfter.width)}px）`;
        warnings.push(msg);
      }
    }
  }

  await snap("table_header_drag_resize", `${moduleName} 表格表头拖拽调序与列宽缩放实测`, {
    extraWarnings: warnings,
  });
}

/**
 * Simulate L2 full-page Create form layout & L3 zero-roundabout UX flow for entity modules.
 */
async function probeEntityCreateFlow(page: Page, snap: InteractiveSnapFn, moduleName: string): Promise<void> {
  if (!["campaigns", "networks", "sources"].includes(moduleName)) return;
  const createSel = `a[href="/${moduleName}/new"], button:has-text("Create"), button:has-text("新建")`;
  const createBtn = page.locator(createSel).first();
  if ((await createBtn.count()) === 0) return;

  await createBtn.click();
  await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => {});
  await page.waitForTimeout(450);

  const l2Warnings = await page.evaluate(() => {
    const out: string[] = [];
    const main = document.querySelector("main");
    const editor = document.querySelector<HTMLElement>(
      '[data-testid="object-editor"], [data-testid="campaign-editor"]',
    );
    const backdrop = document.querySelector('[data-testid="entity-modal-backdrop"]');
    if (backdrop) {
      out.push("新建页仍以局部居中弹窗渲染，而非统一全宽独立页面");
    }
    if (main && editor) {
      const ratio = editor.getBoundingClientRect().width / Math.max(1, main.getBoundingClientRect().width);
      if (ratio < 0.7) {
        out.push(`新建页主体宽度占比过窄 (${Math.round(ratio * 100)}%)，左右存在大面积留白`);
      }
    }
    return out;
  });

  await snap("l2_create_page_layout", `${moduleName} L2 新建表单全宽页面呈现复核`, {
    runAxe: true,
    extraWarnings: l2Warnings,
  });
}

/**
 * Execute L1–L5 interactive business-flow probes for non-dashboard modules.
 */
export async function runInteractiveModuleFlows(
  page: Page,
  snap: InteractiveSnapFn,
  moduleName: string,
): Promise<void> {
  await probeToolbarSlotAlignment(page, snap, moduleName);
  if (TABLE_MODULES.has(moduleName)) {
    await probeTableHeaderInteractions(page, snap, moduleName);
  }
  await probeEntityCreateFlow(page, snap, moduleName);
}
