import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const DEFAULT_PORT = process.env.AUDIT_PORT || "5173";
const BASE_URL = (process.env.PLAYWRIGHT_BASE_URL || `http://localhost:${DEFAULT_PORT}`).replace(/\/$/, "");
const RAW_MODULES = (process.env.AUDIT_MODULES || "dashboard").trim();
const MODULES = RAW_MODULES.split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const ADMIN_USERNAME = process.env.ADMIN_USERNAME || "ci-e2e-admin";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "ci-e2e-password-not-a-production-secret";
const ARTIFACT_ROOT = path.resolve("artifacts/ui-audit");
const SHOT_OPTS = { animations: "disabled" as const, fullPage: false };

interface DomProbeResult {
  viewport: { width: number; height: number };
  docOverflowX: number;
  clippedCellsCount: number;
  clippedCellsSample: string[];
  clippedButtonsCount: number;
  clippedButtonsSample: string[];
  tableScrollContainers: Array<{ label: string; scrollWidth: number; clientWidth: number; scrollLeft: number }>;
  dialogs: Array<{ title: string; overflowViewport: boolean; width: number; height: number }>;
}

interface StepRecord {
  partId: string;
  name: string;
  file: string;
  ok: boolean;
  note?: string;
  domProbe: DomProbeResult;
  consoleErrorsDelta: string[];
  pageErrorsDelta: string[];
  failedApiDelta: Array<{ url: string; status: number }>;
}

interface PartManifest {
  partId: string;
  partIndex: number;
  partTitle: string;
  focus: string;
  steps: StepRecord[];
}

interface ModuleManifest {
  module: string;
  baseUrl: string;
  dataMode: string;
  generatedAt: string;
  totalScreenshots: number;
  parts: PartManifest[];
  consoleErrors: string[];
  pageErrors: string[];
  failedApiRequests: Array<{ url: string; status: number }>;
}

async function loginAndGetToken(page: Page): Promise<string> {
  const res = await page.request.post(`${BASE_URL}/api/admin/auth/login`, {
    data: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD },
    headers: { "content-type": "application/json", accept: "application/json" },
  });
  if (!res.ok()) {
    const body = await res.text().catch(() => "");
    throw new Error(`Admin login failed (${res.status()}): ${body.slice(0, 200)}`);
  }
  const json = (await res.json()) as { ok?: boolean; token?: string };
  if (!json.ok || !json.token) {
    throw new Error(`Admin login returned unexpected payload: ${JSON.stringify(json).slice(0, 200)}`);
  }
  return json.token;
}

async function probeDomGeometry(page: Page): Promise<DomProbeResult> {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const docOverflowX = Math.max(0, Math.round(document.documentElement.scrollWidth - vw));

    const clippedCellsSample: string[] = [];
    let clippedCellsCount = 0;
    const cells = document.querySelectorAll("table th, table td");
    for (const el of cells) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const style = window.getComputedStyle(el);
      const allowsEllipsis = style.textOverflow === "ellipsis" || style.overflowX === "auto" || style.overflowX === "scroll";
      if (!allowsEllipsis && el.scrollWidth > el.clientWidth + 3) {
        clippedCellsCount++;
        if (clippedCellsSample.length < 5) {
          clippedCellsSample.push((el.textContent || "").trim().slice(0, 40));
        }
      }
    }

    const clippedButtonsSample: string[] = [];
    let clippedButtonsCount = 0;
    const buttons = document.querySelectorAll("button, [role='button']");
    for (const el of buttons) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const style = window.getComputedStyle(el);
      if (style.overflow === "hidden" && style.textOverflow !== "ellipsis" && el.scrollWidth > el.clientWidth + 3) {
        clippedButtonsCount++;
        if (clippedButtonsSample.length < 5) {
          clippedButtonsSample.push((el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 40));
        }
      }
    }

    const tableScrollContainers: Array<{ label: string; scrollWidth: number; clientWidth: number; scrollLeft: number }> = [];
    const tables = document.querySelectorAll("table");
    for (let i = 0; i < tables.length; i++) {
      let node: HTMLElement | null = tables[i].parentElement;
      while (node && node !== document.body) {
        if (node.scrollWidth > node.clientWidth + 4) {
          const testId = node.getAttribute("data-testid") || tables[i].closest("[data-testid]")?.getAttribute("data-testid") || `table-${i + 1}`;
          tableScrollContainers.push({
            label: testId,
            scrollWidth: Math.round(node.scrollWidth),
            clientWidth: Math.round(node.clientWidth),
            scrollLeft: Math.round(node.scrollLeft),
          });
          break;
        }
        node = node.parentElement;
      }
    }

    const dialogs: Array<{ title: string; overflowViewport: boolean; width: number; height: number }> = [];
    for (const d of document.querySelectorAll('[role="dialog"]')) {
      const rect = d.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const title =
        d.getAttribute("aria-label") ||
        d.querySelector("h1, h2, h3")?.textContent?.trim() ||
        "dialog";
      const overflowViewport = rect.left < -2 || rect.top < -2 || rect.right > vw + 2 || rect.bottom > vh + 2;
      dialogs.push({
        title: title.slice(0, 50),
        overflowViewport,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      });
    }

    return {
      viewport: { width: vw, height: vh },
      docOverflowX,
      clippedCellsCount,
      clippedCellsSample,
      clippedButtonsCount,
      clippedButtonsSample,
      tableScrollContainers: tableScrollContainers.slice(0, 8),
      dialogs,
    };
  });
}

async function settlePage(page: Page, extraMs = 450): Promise<void> {
  await page.waitForLoadState("networkidle", { timeout: 12_000 }).catch(() => {});
  await page.waitForTimeout(extraMs);
}

class AuditRecorder {
  readonly modDir: string;
  readonly manifest: ModuleManifest;
  private currentPart: PartManifest | null = null;
  private stepCounter = 0;
  private lastConsoleIdx = 0;
  private lastPageErrIdx = 0;
  private lastApiIdx = 0;

  constructor(
    private readonly page: Page,
    moduleName: string,
  ) {
    this.modDir = path.join(ARTIFACT_ROOT, moduleName);
    fs.mkdirSync(this.modDir, { recursive: true });
    this.manifest = {
      module: moduleName,
      baseUrl: BASE_URL,
      dataMode: process.env.DATA_MODE || "remote",
      generatedAt: new Date().toISOString(),
      totalScreenshots: 0,
      parts: [],
      consoleErrors: [],
      pageErrors: [],
      failedApiRequests: [],
    };

    page.on("console", (msg) => {
      if (msg.type() === "error" && !/favicon/i.test(msg.text())) {
        this.manifest.consoleErrors.push(msg.text());
      }
    });
    page.on("pageerror", (err) => {
      this.manifest.pageErrors.push(err.message);
    });
    page.on("response", (res) => {
      if (res.url().includes("/api/") && res.status() >= 400) {
        this.manifest.failedApiRequests.push({ url: res.url(), status: res.status() });
      }
    });
  }

  startPart(partIndex: number, slug: string, partTitle: string, focus: string): void {
    const partId = `part-${String(partIndex).padStart(2, "0")}-${slug}`;
    fs.mkdirSync(path.join(this.modDir, partId), { recursive: true });
    this.currentPart = {
      partId,
      partIndex,
      partTitle,
      focus,
      steps: [],
    };
    this.stepCounter = 0;
    this.manifest.parts.push(this.currentPart);
  }

  async capture(name: string, note = ""): Promise<void> {
    if (!this.currentPart) throw new Error("startPart() must be called before capture()");
    this.stepCounter += 1;
    const filename = `${String(this.stepCounter).padStart(2, "0")}_${name}.png`;
    const filePath = path.join(this.modDir, this.currentPart.partId, filename);
    const domProbe = await probeDomGeometry(this.page);
    await this.page.screenshot({ path: filePath, ...SHOT_OPTS });

    const consoleErrorsDelta = this.manifest.consoleErrors.slice(this.lastConsoleIdx);
    const pageErrorsDelta = this.manifest.pageErrors.slice(this.lastPageErrIdx);
    const failedApiDelta = this.manifest.failedApiRequests.slice(this.lastApiIdx);
    this.lastConsoleIdx = this.manifest.consoleErrors.length;
    this.lastPageErrIdx = this.manifest.pageErrors.length;
    this.lastApiIdx = this.manifest.failedApiRequests.length;

    this.currentPart.steps.push({
      partId: this.currentPart.partId,
      name,
      file: filename,
      ok: pageErrorsDelta.length === 0,
      note,
      domProbe,
      consoleErrorsDelta,
      pageErrorsDelta,
      failedApiDelta,
    });
    this.manifest.totalScreenshots += 1;
  }

  save(): void {
    fs.writeFileSync(path.join(this.modDir, "manifest.json"), JSON.stringify(this.manifest, null, 2));
  }
}

async function runDashboardAudit(page: Page, rec: AuditRecorder): Promise<void> {
  // =========================================================================
  // PART 1: 首屏总览、多视口适配与深浅色主题 (7 shots)
  // =========================================================================
  rec.startPart(
    1,
    "overview-viewports",
    "首屏总览、视口适配与主题",
    "1440px 桌面端上中下分段、1280px 窄屏、390px 移动端及深色主题对比度",
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("h1.page-title").first()).toBeVisible({ timeout: 20_000 });
  await settlePage(page, 700);
  await rec.capture("desktop_1440_top", "1440x900 初始首屏（工具栏 + KPI + 性能条 + 图表顶部）");

  // Scroll to mid (chart + dimension panels)
  await page.evaluate(() => window.scrollTo(0, 620));
  await page.waitForTimeout(350);
  await rec.capture("desktop_1440_mid_panels", "1440x900 中段（趋势图表 + 维度排行面板）");

  // Scroll to bottom (recent clicks)
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(350);
  await rec.capture("desktop_1440_bottom_recent", "1440x900 底部（Recent Clicks 表格）");

  // Narrow desktop 1280x800
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(350);
  await rec.capture("narrow_1280_top", "1280x800 窄桌面端顶部（检查工具栏换行与 KPI 排布）");

  await page.evaluate(() => window.scrollTo(0, 680));
  await page.waitForTimeout(350);
  await rec.capture("narrow_1280_mid", "1280x800 窄桌面端中段（检查双列面板挤压情况）");

  // Mobile 390x844
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(400);
  await rec.capture("mobile_390_top", "390x844 移动端首屏（检查响应式折叠与零横向溢出）");

  // Restore 1440x900 & capture dark theme
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    document.documentElement.setAttribute("data-theme", "dark");
    document.documentElement.setAttribute("data-mantine-color-scheme", "dark");
  });
  await page.waitForTimeout(350);
  await rec.capture("dark_theme_1440_top", "1440x900 深色主题首屏（检查文字/卡片/红绿语义对比度）");
  await page.evaluate(() => {
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.setAttribute("data-mantine-color-scheme", "light");
  });
  await page.waitForTimeout(250);

  // =========================================================================
  // PART 2: 筛选栏、日期浮层、对比周期与下拉交互 (8 shots)
  // =========================================================================
  rec.startPart(
    2,
    "filters-daterange",
    "筛选栏、日期浮层与对比周期",
    "日期预设/日历浮层、非法时间校验报错、对比周期(prev/custom)红绿箭头与 Campaign 下拉筛选",
  );
  await page.evaluate(() => window.scrollTo(0, 0));
  const dateBtn = page.locator("header button[aria-expanded]").first();
  if (await dateBtn.count()) {
    await dateBtn.click();
    await page.waitForTimeout(400);
    await rec.capture("daterange_popover_open", "日期选择器浮层展开（快捷预设 + 双月日历 + UTC+8 精确范围）");

    // Pick 7 days preset
    const preset7d = page
      .locator('[role="dialog"] button')
      .filter({ hasText: /7\s*天|7\s*days|Last 7/i })
      .first();
    if (await preset7d.count()) {
      await preset7d.click();
      await settlePage(page, 600);
    } else {
      await page.keyboard.press("Escape");
    }
    await rec.capture("daterange_preset_7d", "切换至近 7 天预设后的数据与图表刷新态");

    // Pick 30 days preset
    await dateBtn.click();
    await page.waitForTimeout(350);
    const preset30d = page
      .locator('[role="dialog"] button')
      .filter({ hasText: /30\s*天|30\s*days|Last 30/i })
      .first();
    if (await preset30d.count()) {
      await preset30d.click();
      await settlePage(page, 600);
    } else {
      await page.keyboard.press("Escape");
    }
    await rec.capture("daterange_preset_30d", "切换至近 30 天预设后的数据密度与 KPI 状态");

    // Custom range validation error (start > end)
    await dateBtn.click();
    await page.waitForTimeout(350);
    const dtInputs = page.locator('[role="dialog"] input[type="datetime-local"]');
    if ((await dtInputs.count()) >= 2) {
      await dtInputs.nth(0).fill("2026-12-20T12:00");
      await dtInputs.nth(1).fill("2026-12-19T12:00");
      const applyCustomBtn = page
        .locator('[role="dialog"] button')
        .filter({ hasText: /应用自定义|Apply custom/i })
        .first();
      if (await applyCustomBtn.count()) {
        await applyCustomBtn.click();
        await page.waitForTimeout(300);
      }
    }
    await rec.capture("daterange_custom_validation_error", "自定义范围 start > end 触发 role=alert 校验报错态");

    // Cancel & restore
    const cancelBtn = page
      .locator('[role="dialog"] button')
      .filter({ hasText: /取消|Cancel/i })
      .first();
    if (await cancelBtn.count()) {
      await cancelBtn.click();
    } else {
      await page.keyboard.press("Escape");
    }
    await page.waitForTimeout(300);
    await rec.capture("daterange_cancel_restore", "点击取消关闭日期浮层后的页面恢复态");
  }

  // Compare selector: prev -> custom -> off
  const headerSelects = page.locator("header select");
  if ((await headerSelects.count()) >= 2) {
    const compareSelect = headerSelects.nth(1);
    await compareSelect.selectOption("prev");
    await settlePage(page, 600);
    await rec.capture("compare_prev_enabled", "开启同比上周期（prev）：检查 KPI 红绿增减箭头与对比折线");

    await compareSelect.selectOption("custom");
    await settlePage(page, 500);
    if ((await headerSelects.count()) >= 3) {
      await headerSelects.nth(2).selectOption("2").catch(() => {});
      await settlePage(page, 500);
    }
    await rec.capture("compare_custom_factor", "开启自定义对比倍数（custom 2x）：检查新增下拉控件对齐与数据");

    await compareSelect.selectOption("off");
    await settlePage(page, 400);
  }

  // Campaign dropdown filter
  if ((await headerSelects.count()) >= 1) {
    const campaignSelect = headerSelects.nth(0);
    const optCount = await campaignSelect.locator("option").count();
    if (optCount > 1) {
      const val = await campaignSelect.locator("option").nth(1).getAttribute("value");
      if (val) {
        await campaignSelect.selectOption(val);
        await settlePage(page, 600);
      }
    }
    await rec.capture("campaign_filter_selected", "下拉选中单个 Campaign 后的看板联动过滤态");
    await campaignSelect.selectOption("").catch(() => {});
    await settlePage(page, 400);
  }

  // =========================================================================
  // PART 3: 趋势图表、悬浮 Tooltip 与指标切换 (7 shots)
  // =========================================================================
  rec.startPart(
    3,
    "chart-and-kpi",
    "趋势图表、Tooltip 与指标切换",
    "图表默认态、左/中/右三点悬浮 Tooltip 边界防裁切、指标下拉切换与刷新按钮",
  );
  const metricSelect = page.getByTestId("dashboard-chart-metric").first();
  if (await metricSelect.count()) {
    await metricSelect.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
  }
  await rec.capture("chart_overview_all", "图表区域默认态（Overview all KPIs）");

  const chartBox = await page.locator("svg").filter({ hasText: /.*/ }).nth(1).boundingBox().catch(() => null);
  const mainChart = page.locator("main svg, section svg").filter({ has: page.locator("path, line, rect") });
  let targetBox = chartBox;
  const svgCount = await mainChart.count();
  for (let i = 0; i < svgCount; i++) {
    const b = await mainChart.nth(i).boundingBox();
    if (b && b.width > 400 && b.height > 140) {
      targetBox = b;
      break;
    }
  }

  if (targetBox) {
    await page.mouse.move(targetBox.x + targetBox.width * 0.25, targetBox.y + targetBox.height * 0.45);
    await page.waitForTimeout(350);
    await rec.capture("chart_hover_left", "图表左侧 25% 处悬浮 Tooltip 展示态");

    await page.mouse.move(targetBox.x + targetBox.width * 0.55, targetBox.y + targetBox.height * 0.45);
    await page.waitForTimeout(350);
    await rec.capture("chart_hover_center", "图表中央 55% 处悬浮 Tooltip 展示态");

    await page.mouse.move(targetBox.x + targetBox.width * 0.88, targetBox.y + targetBox.height * 0.45);
    await page.waitForTimeout(350);
    await rec.capture("chart_hover_right", "图表右侧 88% 处悬浮 Tooltip（检验右边界防溢出）");
    await page.mouse.move(10, 10);
  } else {
    await rec.capture("chart_hover_fallback", "未定位到大尺寸 SVG 图表容器时的兜底截图");
  }

  if (await metricSelect.count()) {
    const opts = await metricSelect.locator("option").all();
    if (opts.length > 1) {
      const v1 = await opts[1].getAttribute("value");
      if (v1) {
        await metricSelect.selectOption(v1);
        await page.waitForTimeout(400);
        await rec.capture("chart_metric_option1", `图表指标下拉切换至 ${v1}`);
      }
    }
    if (opts.length > 2) {
      const v2 = await opts[2].getAttribute("value");
      if (v2) {
        await metricSelect.selectOption(v2);
        await page.waitForTimeout(400);
        await rec.capture("chart_metric_option2", `图表指标下拉切换至 ${v2}`);
      }
    }
    await metricSelect.selectOption("all").catch(() => {});
    await page.waitForTimeout(300);
  }

  const refreshBtn = page.getByTestId("dashboard-refresh").first();
  if (await refreshBtn.count()) {
    await refreshBtn.scrollIntoViewIfNeeded();
    await refreshBtn.click();
    await settlePage(page, 600);
    await rec.capture("refresh_button_clicked", "点击工具栏刷新按钮后的重拉数据态");
  }

  // =========================================================================
  // PART 4: 维度面板与 Recent Clicks 表格列宽、排序与左右滑动 (8 shots)
  // =========================================================================
  rec.startPart(
    4,
    "tables-scroll-sort",
    "表格列宽、排序与左右滑动",
    "维度面板排序(升/降序)、横向滚动及 Recent Clicks 宽表 0%/50%/100% 滑动齐整度",
  );
  const firstPanel = page.locator('[data-testid^="panel-"]').first();
  if (await firstPanel.count()) {
    await firstPanel.scrollIntoViewIfNeeded();
    await page.waitForTimeout(350);
    await rec.capture("panels_grid_top", "维度排行面板网格初始态（检查列宽与 Σ 汇总行）");

    const panelSortBtn = firstPanel.locator("thead th button, thead th[role='columnheader']").nth(1);
    if (await panelSortBtn.count()) {
      await panelSortBtn.click().catch(() => {});
      await page.waitForTimeout(300);
      await rec.capture("panel_first_sort_asc", "首个维度面板点击第 2 列表头排序（升序/首次点击）");

      await panelSortBtn.click().catch(() => {});
      await page.waitForTimeout(300);
      await rec.capture("panel_first_sort_desc", "首个维度面板再次点击第 2 列表头排序（降序）");
    }

    await firstPanel.evaluate((el) => {
      const scroller = el.querySelector<HTMLElement>(".overflow-x-auto, [style*='overflow']") || el;
      scroller.scrollLeft = scroller.scrollWidth;
    });
    await page.waitForTimeout(250);
    await rec.capture("panel_horizontal_scroll_right", "首个维度面板横向滑到最右侧（检验列对齐与边框）");
  }

  const recentSection = page.getByTestId("recent-clicks").first();
  if (await recentSection.count()) {
    await recentSection.scrollIntoViewIfNeeded();
    await page.waitForTimeout(350);
    await rec.capture("recent_clicks_scroll_left", "Recent Clicks 表格最左侧（scrollLeft=0）");

    await recentSection.evaluate((el) => {
      const scroller = el.scrollWidth > el.clientWidth ? el : el.querySelector<HTMLElement>("*") || el;
      const candidates = [el, ...Array.from(el.querySelectorAll<HTMLElement>("div"))];
      const target = candidates.find((c) => c.scrollWidth > c.clientWidth + 4) || scroller;
      target.scrollLeft = Math.round((target.scrollWidth - target.clientWidth) * 0.5);
    });
    await page.waitForTimeout(250);
    await rec.capture("recent_clicks_scroll_mid", "Recent Clicks 表格横向滑动 50% 中段列检查");

    await recentSection.evaluate((el) => {
      const candidates = [el, ...Array.from(el.querySelectorAll<HTMLElement>("div"))];
      const target = candidates.find((c) => c.scrollWidth > c.clientWidth + 4) || el;
      target.scrollLeft = target.scrollWidth;
    });
    await page.waitForTimeout(250);
    await rec.capture("recent_clicks_scroll_right", "Recent Clicks 表格横向滑动 100% 最右侧列检查");

    await recentSection.evaluate((el) => {
      const candidates = [el, ...Array.from(el.querySelectorAll<HTMLElement>("div"))];
      const target = candidates.find((c) => c.scrollWidth > c.clientWidth + 4) || el;
      target.scrollLeft = 0;
    });
    const recentSort = recentSection.locator("thead th button").first();
    if (await recentSort.count()) {
      await recentSort.click().catch(() => {});
      await page.waitForTimeout(300);
    }
    await rec.capture("recent_clicks_sorted", "Recent Clicks 重置左滑并点击表头排序态");
  }

  // =========================================================================
  // PART 5: 偏好设置右侧抽屉（保存/持久化/恢复默认）与全局弹窗一致性 (8 shots)
  // =========================================================================
  rec.startPart(
    5,
    "drawer-persistence-modals",
    "偏好设置抽屉、保存持久化与弹窗一致性",
    "右侧抽屉内滚、勾选保存、刷新持久化、恢复默认，以及侧栏 Status/Postback 弹窗浮层风格对比",
  );
  await page.evaluate(() => window.scrollTo(0, 0));
  const gearBtn = page.locator('[data-testid="dashboard-refresh"] + button').first();
  if (await gearBtn.count()) {
    await gearBtn.click();
    const drawer = page.getByRole("dialog").first();
    await expect(drawer).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(350);
    await rec.capture("preferences_drawer_top", "Dashboard Preferences 右侧抽屉顶部（Metrics + Top Blocks）");

    // Scroll inside drawer body
    await drawer.evaluate((el) => {
      const scrollables = Array.from(el.querySelectorAll<HTMLElement>("div")).filter(
        (d) => d.scrollHeight > d.clientHeight + 20,
      );
      if (scrollables[0]) scrollables[0].scrollTop = scrollables[0].scrollHeight;
    });
    await page.waitForTimeout(300);
    await rec.capture(
      "preferences_drawer_bottom",
      "Dashboard Preferences 抽屉底部（检查 Recent Clicks 复选框及底部 Restore/Cancel/Apply 按钮位）",
    );

    // Toggle two checkboxes & apply
    const checkboxes = drawer.locator('input[type="checkbox"]');
    if ((await checkboxes.count()) >= 2) {
      await checkboxes.nth(0).click();
      await checkboxes.nth(1).click();
      await page.waitForTimeout(250);
    }
    await rec.capture("preferences_toggled_before_apply", "取消勾选 2 项指标后的抽屉待保存态");

    const applyBtn = drawer.getByRole("button", { name: /应用|Apply/i }).first();
    if (await applyBtn.count()) {
      await applyBtn.click();
      await expect(drawer).toBeHidden({ timeout: 10_000 });
      await settlePage(page, 400);
    }
    await rec.capture("preferences_applied_state", "点击应用保存后，首页即时隐藏所选指标态");

    // Reload to verify persistence
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("h1.page-title").first()).toBeVisible({ timeout: 20_000 });
    await settlePage(page, 600);
    await rec.capture("preferences_persisted_after_reload", "刷新页面后验证偏好设置 localStorage 持久化态");

    // Reopen drawer -> Restore default -> Apply
    await gearBtn.click();
    const drawer2 = page.getByRole("dialog").first();
    await expect(drawer2).toBeVisible({ timeout: 10_000 });
    const resetBtn = drawer2.getByRole("button", { name: /恢复默认|Restore to default/i }).first();
    if (await resetBtn.count()) {
      await resetBtn.click();
      await page.waitForTimeout(250);
    }
    const applyBtn2 = drawer2.getByRole("button", { name: /应用|Apply/i }).first();
    if (await applyBtn2.count()) {
      await applyBtn2.click();
      await expect(drawer2).toBeHidden({ timeout: 10_000 });
      await settlePage(page, 400);
    }
    await rec.capture("preferences_restored_default", "点击恢复默认并应用后的首页还原态");
  }

  // Sidebar Modal 1: Status
  const maintGroup = page.getByRole("button", { name: /^维护$|^Maintenance$/ }).first();
  if (await maintGroup.count()) {
    await maintGroup.click().catch(() => {});
    await page.waitForTimeout(200);
  }
  const statusBtn = page.getByRole("button", { name: /^状态$|^Status$/ }).first();
  if (await statusBtn.count()) {
    await statusBtn.click();
    const statusDialog = page.getByRole("dialog").first();
    await expect(statusDialog).toBeVisible({ timeout: 15_000 });
    await settlePage(page, 500);
    await rec.capture("sidebar_status_modal", "侧栏「状态」居中 Modal 浮层（对比抽屉与弹窗风格一致性）");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  }

  // Sidebar Modal 2: Postback URL
  const settingsGroup = page.getByRole("button", { name: /^设置$|^Settings$/ }).first();
  if (await settingsGroup.count()) {
    await settingsGroup.click().catch(() => {});
    await page.waitForTimeout(200);
  }
  const postbackBtn = page.getByRole("button", { name: /回传链接|Postback URL/i }).first();
  if (await postbackBtn.count()) {
    await postbackBtn.click();
    const pbDialog = page.getByRole("dialog").first();
    await expect(pbDialog).toBeVisible({ timeout: 15_000 });
    await settlePage(page, 500);
    await rec.capture("sidebar_postback_modal", "侧栏「回传链接」居中 Modal 浮层（检验按钮位与关闭恢复）");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
  }
}

async function runGenericEntityAudit(page: Page, rec: AuditRecorder, mod: string): Promise<void> {
  rec.startPart(1, "overview", `${mod} 首屏与基础交互`, "列表初始态、列选择器与搜索过滤");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${BASE_URL}/${mod}`, { waitUntil: "domcontentloaded" });
  await expect(
    page.locator('[data-testid="entity-table"], [data-testid="campaigns-table"], h1.page-title').first(),
  ).toBeVisible({ timeout: 20_000 });
  await settlePage(page, 600);
  await rec.capture("initial", `${mod} 初始列表态`);

  const colPicker = page.getByTestId("column-picker").first();
  if (await colPicker.count()) {
    await colPicker.click();
    await page.waitForTimeout(350);
    await rec.capture("column_picker", `${mod} 自定义列菜单展开态`);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
  }

  const searchBox = page.getByRole("textbox", { name: /Search|搜索/ }).first();
  if (await searchBox.count()) {
    await searchBox.fill("test");
    await settlePage(page, 500);
    await rec.capture("search_filter", `${mod} 搜索过滤态`);
  }
}

test.describe.configure({ mode: "serial" });

let sharedToken = "";

test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
    sharedToken = await loginAndGetToken(page);
  } finally {
    await ctx.close();
  }
});

for (const mod of MODULES) {
  test(`ui-audit-deep: ${mod}`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.addInitScript(
      ({ authToken }) => {
        window.localStorage.setItem("admin.token", authToken);
        window.localStorage.setItem("i18nextLng", "zh-CN");
      },
      { authToken: sharedToken },
    );

    const rec = new AuditRecorder(page, mod);
    try {
      if (mod === "dashboard") {
        await runDashboardAudit(page, rec);
      } else {
        await runGenericEntityAudit(page, rec, mod);
      }
    } finally {
      rec.save();
    }

    expect(rec.manifest.pageErrors, `pageErrors in ${mod}: ${rec.manifest.pageErrors.join(" | ")}`).toEqual([]);
  });
}
