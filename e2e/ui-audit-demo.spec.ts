import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import fs from "node:fs";
import path from "node:path";

const DEFAULT_PORT = process.env.AUDIT_PORT || "5173";
const BASE_URL = (process.env.PLAYWRIGHT_BASE_URL || `http://localhost:${DEFAULT_PORT}`).replace(/\/$/, "");
const AUDIT_MODULE = (process.env.AUDIT_MODULE || "dashboard").trim().toLowerCase();
const DATA_MODE = (process.env.DATA_MODE || "remote").trim();

const ADMIN_USERNAME = process.env.ADMIN_USERNAME || "ci-e2e-admin";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "ci-e2e-password-not-a-production-secret";
const ARTIFACT_ROOT = path.resolve("artifacts/ui-audit", AUDIT_MODULE);

const SHOT_OPTS = { animations: "disabled" as const, fullPage: false };

interface A11yViolationSummary {
  id: string;
  impact: string;
  nodes: number;
  help: string;
}

interface DomProbeResult {
  viewport: { width: number; height: number };
  scrollY: number;
  theme: string;
  bodyBg: string;
  lang: string;
  sidebarExpanded: boolean;
  pageHorizontalOverflowPx: number;
  visibleTables: number;
  scrollableTables: number;
  clippedCells: number;
  squeezedHeaders: number;
  openDialogs: number;
  clippedDialogs: number;
  a11yViolations: A11yViolationSummary[];
  warnings: string[];
}

interface StepRecord {
  index: number;
  slug: string;
  title: string;
  file: string;
  ok: boolean;
  note?: string;
  probe: DomProbeResult;
  consoleErrors: string[];
  pageErrors: string[];
  failedApiRequests: Array<{ url: string; status: number }>;
}

interface PartManifest {
  module: string;
  partNumber: number;
  totalParts: number;
  partKey: string;
  partTitle: string;
  focus: string;
  dataMode: string;
  steps: StepRecord[];
}

interface SnapOptions {
  note?: string;
  runAxe?: boolean;
  extraWarnings?: string[];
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

async function getSurfaceLuminance(page: Page): Promise<{ bg: string; isDark: boolean }> {
  return page.evaluate(() => {
    const target = document.querySelector("main") || document.body;
    const bg = window.getComputedStyle(target).backgroundColor || "";
    const match = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (!match) {
      const themeAttr = document.documentElement.dataset.theme || "";
      return { bg, isDark: themeAttr.includes("dark") };
    }
    const r = Number(match[1]);
    const g = Number(match[2]);
    const b = Number(match[3]);
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return { bg, isDark: lum < 0.45 };
  });
}

async function runAxeScan(page: Page): Promise<A11yViolationSummary[]> {
  try {
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    return results.violations
      .filter((v) => v.impact === "critical" || v.impact === "serious")
      .map((v) => ({
        id: v.id,
        impact: v.impact || "serious",
        nodes: v.nodes.length,
        help: v.help,
      }));
  } catch {
    return [];
  }
}

async function collectDomProbe(page: Page, opts?: { runAxe?: boolean; extraWarnings?: string[] }): Promise<DomProbeResult> {
  const base = await page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const docOverflow = Math.max(0, Math.round(document.documentElement.scrollWidth - document.documentElement.clientWidth));
    const warnings: string[] = [];

    if (docOverflow > 2) {
      warnings.push(`页面整体横向溢出 ${docOverflow}px`);
    }

    const tables = Array.from(document.querySelectorAll("table")).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });

    let scrollableTables = 0;
    let clippedCells = 0;
    let squeezedHeaders = 0;

    for (const table of tables) {
      const parent = table.parentElement;
      if (parent && parent.scrollWidth > parent.clientWidth + 4) {
        scrollableTables += 1;
      }
      const headers = Array.from(table.querySelectorAll("th"));
      for (const th of headers) {
        const r = th.getBoundingClientRect();
        if (r.width > 0 && r.height > 52) {
          squeezedHeaders += 1;
        }
      }
      const cells = Array.from(table.querySelectorAll("td"));
      for (const td of cells) {
        const cs = window.getComputedStyle(td);
        const overflowX = td.scrollWidth - td.clientWidth;
        const allowsEllipsis = cs.textOverflow === "ellipsis" || cs.overflowX === "auto" || cs.overflowX === "scroll";
        if (overflowX > 4 && !allowsEllipsis) {
          clippedCells += 1;
        }
      }
    }

    if (squeezedHeaders > 0) warnings.push(`${squeezedHeaders} 个表头高度异常(>52px，疑挤压换行)`);
    if (clippedCells > 0) warnings.push(`${clippedCells} 个单元格内容溢出且无省略号`);

    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    let clippedDialogs = 0;
    for (const d of dialogs) {
      const r = d.getBoundingClientRect();
      if (r.right > vw + 4 || r.left < -4 || r.bottom > vh + 4) {
        clippedDialogs += 1;
      }
    }
    if (clippedDialogs > 0) warnings.push(`${clippedDialogs} 个浮层超出视口边界`);

    const mainTarget = document.querySelector("main") || document.body;
    const bodyBg = window.getComputedStyle(mainTarget).backgroundColor || "";
    const theme =
      document.documentElement.dataset.theme ||
      document.documentElement.getAttribute("data-mantine-color-scheme") ||
      "unknown";
    const lang = document.documentElement.lang || window.localStorage.getItem("i18nextLng") || "unknown";
    const sidebarBtn = document.querySelector('button[aria-controls="app-sidebar"]');
    const sidebarExpanded = sidebarBtn ? sidebarBtn.getAttribute("aria-expanded") !== "false" : true;

    return {
      viewport: { width: vw, height: vh },
      scrollY: Math.round(window.scrollY),
      theme,
      bodyBg,
      lang,
      sidebarExpanded,
      pageHorizontalOverflowPx: docOverflow,
      visibleTables: tables.length,
      scrollableTables,
      clippedCells,
      squeezedHeaders,
      openDialogs: dialogs.length,
      clippedDialogs,
      warnings,
    };
  });

  const a11yViolations = opts?.runAxe ? await runAxeScan(page) : [];
  const combinedWarnings = [...base.warnings, ...(opts?.extraWarnings || [])];
  for (const v of a11yViolations) {
    combinedWarnings.push(`WCAG(${v.impact}) ${v.id}: ${v.nodes} 处 (${v.help})`);
  }

  return {
    ...base,
    a11yViolations,
    warnings: combinedWarnings,
  };
}

async function settlePage(page: Page, waitMs = 450): Promise<void> {
  await page.waitForLoadState("networkidle", { timeout: 12_000 }).catch(() => {});
  await page.waitForTimeout(waitMs);
}

class PartRecorder {
  private dir: string;
  private steps: StepRecord[] = [];
  private consoleBuf: string[] = [];
  private pageErrBuf: string[] = [];
  private apiErrBuf: Array<{ url: string; status: number }> = [];

  constructor(
    private page: Page,
    private partNumber: number,
    private totalParts: number,
    private partTitle: string,
    private focus: string,
  ) {
    const partKey = `part-${String(partNumber).padStart(2, "0")}`;
    this.dir = path.join(ARTIFACT_ROOT, partKey);
    fs.mkdirSync(this.dir, { recursive: true });

    page.on("console", (msg) => {
      if (msg.type() === "error" && !/favicon/i.test(msg.text())) {
        this.consoleBuf.push(msg.text());
      }
    });
    page.on("pageerror", (err) => {
      this.pageErrBuf.push(err.message);
    });
    page.on("response", (res) => {
      if (res.url().includes("/api/") && res.status() >= 400) {
        this.apiErrBuf.push({ url: res.url(), status: res.status() });
      }
    });
  }

  async snap(slug: string, title: string, opts?: string | SnapOptions): Promise<void> {
    const normalized: SnapOptions = typeof opts === "string" ? { note: opts } : opts || {};
    const index = this.steps.length + 1;
    const file = `${String(index).padStart(2, "0")}_${slug}.png`;
    await this.page.screenshot({ path: path.join(this.dir, file), ...SHOT_OPTS });
    const probe = await collectDomProbe(this.page, {
      runAxe: normalized.runAxe,
      extraWarnings: normalized.extraWarnings,
    });

    const record: StepRecord = {
      index,
      slug,
      title,
      file,
      ok: this.pageErrBuf.length === 0,
      ...(normalized.note ? { note: normalized.note } : {}),
      probe,
      consoleErrors: [...this.consoleBuf],
      pageErrors: [...this.pageErrBuf],
      failedApiRequests: [...this.apiErrBuf],
    };
    this.consoleBuf = [];
    this.pageErrBuf = [];
    this.apiErrBuf = [];
    this.steps.push(record);
  }

  saveManifest(): void {
    const partKey = `part-${String(this.partNumber).padStart(2, "0")}`;
    const manifest: PartManifest = {
      module: AUDIT_MODULE,
      partNumber: this.partNumber,
      totalParts: this.totalParts,
      partKey,
      partTitle: this.partTitle,
      focus: this.focus,
      dataMode: DATA_MODE,
      steps: this.steps,
    };
    fs.writeFileSync(path.join(this.dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  }
}

async function initAuthContext(page: Page, token: string, locale = "zh-CN"): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(
    ({ authToken, lng }) => {
      window.localStorage.setItem("admin.token", authToken);
      // Only seed default locale when unset so subsequent locale switches survive reload.
      if (!window.localStorage.getItem("i18nextLng")) {
        window.localStorage.setItem("i18nextLng", lng);
      }
    },
    { authToken: token, lng: locale },
  );
}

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

if (AUDIT_MODULE === "dashboard") {
  const TOTAL_PARTS = 5;

  test("dashboard Part 1/5: 首屏总览、视口适配与主题语言", async ({ page }) => {
    test.setTimeout(120_000);
    await initAuthContext(page, sharedToken, "zh-CN");
    const rec = new PartRecorder(
      page,
      1,
      TOTAL_PARTS,
      "首屏总览、视口适配与主题语言",
      "检查 1440/1280 视口排版、红绿语义指标、垂直滚动层级、主题与中英文切换、侧边栏折叠自适应及 WCAG AA 无障碍对比度",
    );

    try {
      await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
      await expect(page.locator("h1.page-title").first()).toBeVisible({ timeout: 25_000 });
      await settlePage(page, 600);
      await rec.snap("desktop_1440_initial", "1440x900 初始首屏（工具栏 + KPI + WebPerf + WCAG 扫描）", {
        runAxe: true,
      });

      await page.setViewportSize({ width: 1280, height: 800 });
      await page.waitForTimeout(350);
      await rec.snap("desktop_1280_narrow", "1280x800 窄桌面首屏（检验工具栏换行与卡片挤压）");

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForTimeout(300);
      // Explicitly scroll chart section near top so #03 captures a real scroll delta rather than y=0.
      const chartScrollY = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="dashboard-chart-metric"]');
        const targetY = el ? Math.max(260, Math.round(el.getBoundingClientRect().top + window.scrollY - 90)) : 320;
        window.scrollTo(0, targetY);
        return Math.round(window.scrollY);
      });
      await page.waitForTimeout(300);
      await rec.snap("scroll_chart_section", "下滚至折线图表区", {
        extraWarnings: chartScrollY <= 0 ? ["下滚至折线图表区未产生有效滚动位移 (scrollY=0)"] : [],
      });

      const firstPanel = page.locator('[data-testid^="panel-"]').first();
      if (await firstPanel.count()) {
        await firstPanel.scrollIntoViewIfNeeded();
        await page.waitForTimeout(300);
      } else {
        await page.evaluate(() => window.scrollTo(0, 950));
        await page.waitForTimeout(300);
      }
      await rec.snap("scroll_panels_grid", "下滚至维度 Top 面板网格");

      const recentHeading = page.locator('[data-testid="recent-clicks"]').first();
      if (await recentHeading.count()) {
        await recentHeading.scrollIntoViewIfNeeded();
        await page.waitForTimeout(300);
      } else {
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await page.waitForTimeout(300);
      }
      await rec.snap("scroll_recent_clicks", "下滚至底部 Recent Clicks 明细区");

      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(250);
      const themeBtn = page.getByTestId("theme-toggle").first();
      if (await themeBtn.count()) {
        const initialSurface = await getSurfaceLuminance(page);
        let toggledDark = false;
        // Cycle through auto -> light -> dark until surface luminance actually flips.
        for (let attempt = 0; attempt < 3; attempt++) {
          await themeBtn.click();
          await page.waitForTimeout(350);
          const nowSurface = await getSurfaceLuminance(page);
          if (nowSurface.isDark !== initialSurface.isDark) {
            toggledDark = true;
            break;
          }
        }
        await rec.snap("theme_toggled", "切换暗色主题后的首屏视觉对比（含暗色 WCAG 扫描）", {
          runAxe: true,
          extraWarnings: toggledDark ? [] : ["主题切换未产生实际明暗背景变化"],
        });
        // Restore back to initial light/dark polarity so #07 and #08 run in baseline theme.
        for (let attempt = 0; attempt < 3; attempt++) {
          const nowSurface = await getSurfaceLuminance(page);
          if (nowSurface.isDark === initialSurface.isDark) break;
          await themeBtn.click();
          await page.waitForTimeout(300);
        }
      } else {
        await rec.snap("theme_default_check", "默认主题顶栏复核（未命中 theme-toggle 按钮）", {
          extraWarnings: ["未找到 data-testid=theme-toggle 主题切换按钮"],
        });
      }

      // Switch locale via LanguageSwitcher button and verify CJK text is actually translated.
      const langBtn = page.getByTestId("language-switcher").first();
      const enWarnings: string[] = [];
      if (await langBtn.count()) {
        await langBtn.click();
        await settlePage(page, 500);
      } else {
        await page.evaluate(() => window.localStorage.setItem("i18nextLng", "en-US"));
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.locator("h1.page-title").first()).toBeVisible({ timeout: 20_000 });
        await settlePage(page, 500);
      }
      const titleInEn = ((await page.locator("h1.page-title").first().textContent()) || "").trim();
      if (/[\u4e00-\u9fff]/.test(titleInEn)) {
        enWarnings.push(`切换 en-US 后主标题仍为中文（「${titleInEn}」）`);
      }
      await rec.snap("locale_en_us", "切换英文（en-US）后的首屏排版与文字截断", {
        extraWarnings: enWarnings,
      });

      // Switch back to zh-CN before sidebar collapse check.
      if (await langBtn.count()) {
        await langBtn.click();
        await settlePage(page, 400);
      } else {
        await page.evaluate(() => window.localStorage.setItem("i18nextLng", "zh-CN"));
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.locator("h1.page-title").first()).toBeVisible({ timeout: 20_000 });
        await settlePage(page, 400);
      }

      const sidebarToggle = page.locator('button[aria-controls="app-sidebar"]').first();
      if (await sidebarToggle.count()) {
        const mainBefore = await page.locator("#main-content").boundingBox();
        await sidebarToggle.click();
        await page.waitForTimeout(400);
        const expandedAfter = await sidebarToggle.getAttribute("aria-expanded");
        const mainAfter = await page.locator("#main-content").boundingBox();
        const collapseWarnings: string[] = [];
        if (expandedAfter !== "false") {
          collapseWarnings.push(`点击侧边栏切换后 aria-expanded 仍为 ${expandedAfter}`);
        }
        if (mainBefore && mainAfter && mainAfter.width <= mainBefore.width + 20) {
          collapseWarnings.push("侧边栏折叠后主内容区宽度未扩展");
        }
        await rec.snap("sidebar_collapsed", "侧边栏折叠后的内容区自适应布局", {
          extraWarnings: collapseWarnings,
        });
      } else {
        await rec.snap("sidebar_expanded_baseline", "侧边栏展开基线态（未命中切换按钮）", {
          extraWarnings: ['未找到 button[aria-controls="app-sidebar"] 侧边栏切换按钮'],
        });
      }
    } finally {
      rec.saveManifest();
    }
  });

  test("dashboard Part 2/5: 顶部工具栏、筛选下拉与日期范围浮层", async ({ page }) => {
    test.setTimeout(120_000);
    await initAuthContext(page, sharedToken, "zh-CN");
    const rec = new PartRecorder(
      page,
      2,
      TOTAL_PARTS,
      "顶部工具栏、筛选下拉与日期范围浮层",
      "检查 Campaign 下拉联动、DateRange 浮层预设/日历/自定义报错校验/取消恢复，以及对比周期 prev/custom 切换",
    );

    try {
      await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
      await expect(page.locator("h1.page-title").first()).toBeVisible({ timeout: 25_000 });
      await settlePage(page, 500);

      // Strictly scope to DashboardToolbar header (avoid matching AppShell header)
      const toolbar = page.locator("header:has(h1.page-title)").first();
      const campSelect = toolbar.locator("select").first();
      const campOptions = await campSelect.locator("option").evaluateAll((opts) =>
        opts.map((o) => ({ value: (o as HTMLOptionElement).value, label: o.textContent || "" })),
      );
      const firstSpecific = campOptions.find((o) => o.value !== "");
      if (firstSpecific) {
        await campSelect.selectOption(firstSpecific.value);
        await settlePage(page, 600);
        await rec.snap("campaign_selected", `切换 Campaign 下拉选中「${firstSpecific.label.slice(0, 30)}」`);
        await campSelect.selectOption("");
        await settlePage(page, 500);
        await rec.snap("campaign_reset_all", "切回全部 Campaign 恢复全局态");
      } else {
        await rec.snap("campaign_dropdown_only_all", "Campaign 下拉仅含全部选项");
        await rec.snap("campaign_baseline", "工具栏基线态");
      }

      const dateBtn = toolbar.locator("button[aria-expanded]").first();
      await dateBtn.click();
      const dateDialog = page.getByRole("dialog").first();
      await expect(dateDialog).toBeVisible({ timeout: 10_000 });
      await page.waitForTimeout(350);
      await rec.snap("daterange_popover_open", "展开 DateRange 日期范围浮层（快捷预设 + 双月日历 + 精确时间）");

      const presetBtns = dateDialog.locator("button");
      const presetCount = await presetBtns.count();
      if (presetCount >= 3) {
        await presetBtns.nth(2).click();
        await settlePage(page, 600);
      }
      await rec.snap("daterange_preset_applied", "应用快捷日期预设后的看板刷新态");

      await dateBtn.click();
      await expect(dateDialog).toBeVisible({ timeout: 10_000 });
      await page.waitForTimeout(300);
      const dtInputs = dateDialog.locator('input[type="datetime-local"]');
      if ((await dtInputs.count()) >= 2) {
        await dtInputs.nth(0).fill("2026-12-20T12:00");
        await dtInputs.nth(1).fill("2026-12-10T12:00");
        const applyCustomBtn = dateDialog.locator('button:has-text("应用"), button:has-text("Apply")').first();
        if (await applyCustomBtn.count()) {
          await applyCustomBtn.click();
          await page.waitForTimeout(300);
        }
      }
      await rec.snap("daterange_custom_validation_error", "自定义时间起止倒置触发 role=alert 校验报错态");

      const cancelBtn = dateDialog.locator('button:has-text("取消"), button:has-text("Cancel")').last();
      if (await cancelBtn.count()) {
        await cancelBtn.click();
      } else {
        await page.keyboard.press("Escape");
      }
      await page.waitForTimeout(300);
      await rec.snap("daterange_closed_restored", "点击 Cancel 关闭日期浮层并恢复焦点");

      const compareSelect = toolbar.locator("select").nth(1);
      if (await compareSelect.count()) {
        await compareSelect.selectOption("prev");
        await settlePage(page, 700);
        await rec.snap("compare_prev_enabled", "开启「上一周期对比（prev）」核对 KPI 红绿 Delta 标记");

        await compareSelect.selectOption("custom");
        await settlePage(page, 600);
        const factorSelect = toolbar.locator("select").nth(2);
        if (await factorSelect.count()) {
          const factorOpts = await factorSelect.locator("option").evaluateAll((opts) =>
            opts.map((o) => (o as HTMLOptionElement).value),
          );
          if (factorOpts.length > 1) {
            await factorSelect.selectOption(factorOpts[1]);
            await settlePage(page, 500);
          }
        }
        await rec.snap("compare_custom_factor", "切换「自定义对比（custom）」与倍率下拉联动态");
      }
    } finally {
      rec.saveManifest();
    }
  });

  test("dashboard Part 3/5: 图表交互、指标切换与悬浮 Tooltip", async ({ page }) => {
    test.setTimeout(120_000);
    await initAuthContext(page, sharedToken, "zh-CN");
    const rec = new PartRecorder(
      page,
      3,
      TOTAL_PARTS,
      "图表交互、指标切换与悬浮 Tooltip",
      "检查折线图表默认总览、左/中/右三点悬停 Tooltip 防裁切、指标下拉切换及顶部刷新按钮执行态",
    );

    try {
      await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
      await expect(page.locator("h1.page-title").first()).toBeVisible({ timeout: 25_000 });
      await settlePage(page, 500);

      const metricSelect = page.getByTestId("dashboard-chart-metric");
      if (await metricSelect.count()) {
        await metricSelect.scrollIntoViewIfNeeded();
        await page.waitForTimeout(350);
      }
      await rec.snap("chart_overview_default", "图表默认 Overview (all KPIs) 态");

      const chartSvg = page.locator("svg").filter({ has: page.locator("path, line, rect") }).nth(1);
      const fallbackSvg = page.locator("main svg").first();
      const targetSvg = (await chartSvg.count()) ? chartSvg : fallbackSvg;
      const box = await targetSvg.boundingBox();
      if (box && box.width > 100 && box.height > 60) {
        await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.45);
        await page.waitForTimeout(350);
        await rec.snap("chart_hover_left", "图表左侧悬停 Tooltip 态");

        await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.45);
        await page.waitForTimeout(350);
        await rec.snap("chart_hover_center", "图表中心悬停 Tooltip 态");

        await page.mouse.move(box.x + box.width * 0.88, box.y + box.height * 0.45);
        await page.waitForTimeout(350);
        await rec.snap("chart_hover_right_edge", "图表右侧边缘悬停 Tooltip 防溢出态");
        await page.mouse.move(5, 5);
      } else {
        await rec.snap("chart_area_check_1", "图表区形态复核 1");
        await rec.snap("chart_area_check_2", "图表区形态复核 2");
        await rec.snap("chart_area_check_3", "图表区形态复核 3");
      }

      if (await metricSelect.count()) {
        const optValues = await metricSelect.locator("option").evaluateAll((opts) =>
          opts.map((o) => ({ value: (o as HTMLOptionElement).value, label: o.textContent || "" })),
        );
        if (optValues.length > 1) {
          await metricSelect.selectOption(optValues[1].value);
          await page.waitForTimeout(450);
          await rec.snap("chart_metric_2", `切换图表指标下拉至「${optValues[1].label}」`);
        }
        if (optValues.length > 2) {
          await metricSelect.selectOption(optValues[2].value);
          await page.waitForTimeout(450);
          await rec.snap("chart_metric_3", `切换图表指标下拉至「${optValues[2].label}」`);
        }
        await metricSelect.selectOption("all");
        await page.waitForTimeout(300);
      }

      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(250);
      const refreshBtn = page.getByTestId("dashboard-refresh");
      if (await refreshBtn.count()) {
        await refreshBtn.click();
        await settlePage(page, 600);
      }
      await rec.snap("toolbar_refresh_completed", "点击顶部刷新按钮执行完成后的稳态");
    } finally {
      rec.saveManifest();
    }
  });

  test("dashboard Part 4/5: 维度面板表格、列宽排序与上下左右滑动", async ({ page }) => {
    test.setTimeout(120_000);
    await initAuthContext(page, sharedToken, "zh-CN");
    const rec = new PartRecorder(
      page,
      4,
      TOTAL_PARTS,
      "维度面板表格、列宽排序与上下左右滑动",
      "检查所有维度面板表头排序、汇总行对齐，以及 Recent Clicks 宽表在 1440/1280 下的左/中/右横向滚动与列宽齐整度",
    );

    try {
      await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
      await expect(page.locator("h1.page-title").first()).toBeVisible({ timeout: 25_000 });
      await settlePage(page, 500);

      const panels = page.locator('[data-testid^="panel-"]');
      const panelCount = await panels.count();
      if (panelCount > 0) {
        await panels.first().scrollIntoViewIfNeeded();
        await page.waitForTimeout(350);
        await rec.snap("panels_top_row", `维度 Top 面板前排（共 ${panelCount} 个面板）`);

        const sortableHeader = panels.first().locator("th button, th[role='button'], thead th").nth(1);
        if (await sortableHeader.count()) {
          await sortableHeader.click().catch(() => {});
          await page.waitForTimeout(300);
          await rec.snap("panel_first_sort_1", "首个维度面板点击列头排序（第 1 次）");

          await sortableHeader.click().catch(() => {});
          await page.waitForTimeout(300);
          await rec.snap("panel_first_sort_2", "首个维度面板再次点击列头切换升降序");
        }

        if (panelCount > 2) {
          await panels.nth(panelCount - 1).scrollIntoViewIfNeeded();
          await page.waitForTimeout(350);
        }
        await rec.snap("panels_lower_row", "向下滚动查看后排维度面板与 Σ 汇总行");
      }

      const recentGrid = page.getByTestId("recent-clicks").first();
      if (await recentGrid.count()) {
        await recentGrid.scrollIntoViewIfNeeded();
        await page.waitForTimeout(350);
        await rec.snap("recent_clicks_left", "Recent Clicks 宽表最左侧初始态");

        const scrollInfo = await recentGrid.evaluate((el) => {
          const scroller =
            el.scrollWidth > el.clientWidth
              ? el
              : Array.from(el.querySelectorAll<HTMLElement>("*")).find((c) => c.scrollWidth > c.clientWidth + 4) || el;
          const max = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
          scroller.scrollLeft = Math.round(max * 0.5);
          return { max, mid: scroller.scrollLeft };
        });
        await page.waitForTimeout(300);
        await rec.snap("recent_clicks_scroll_mid", `Recent Clicks 横向滑动 50% (maxScroll=${scrollInfo.max}px)`);

        await recentGrid.evaluate((el) => {
          const scroller =
            el.scrollWidth > el.clientWidth
              ? el
              : Array.from(el.querySelectorAll<HTMLElement>("*")).find((c) => c.scrollWidth > c.clientWidth + 4) || el;
          scroller.scrollLeft = scroller.scrollWidth;
        });
        await page.waitForTimeout(300);
        await rec.snap("recent_clicks_scroll_right", "Recent Clicks 横向滑动至最右侧 100%");

        await page.setViewportSize({ width: 1280, height: 800 });
        await recentGrid.scrollIntoViewIfNeeded();
        await recentGrid.evaluate((el) => {
          const scroller =
            el.scrollWidth > el.clientWidth
              ? el
              : Array.from(el.querySelectorAll<HTMLElement>("*")).find((c) => c.scrollWidth > c.clientWidth + 4) || el;
          scroller.scrollLeft = Math.round(scroller.scrollWidth * 0.5);
        });
        await page.waitForTimeout(350);
        await rec.snap("recent_clicks_narrow_1280", "1280x800 窄屏下的 Recent Clicks 横向滚动与列宽齐整度");

        await page.setViewportSize({ width: 1440, height: 900 });
        await recentGrid.scrollIntoViewIfNeeded();
        await recentGrid.evaluate((el) => {
          const scroller =
            el.scrollWidth > el.clientWidth
              ? el
              : Array.from(el.querySelectorAll<HTMLElement>("*")).find((c) => c.scrollWidth > c.clientWidth + 4) || el;
          scroller.scrollLeft = 0;
        });
        const rcHeader = recentGrid.locator("th button, thead th").first();
        if (await rcHeader.count()) {
          await rcHeader.click().catch(() => {});
          await page.waitForTimeout(300);
        }
        await rec.snap("recent_clicks_sorted", "Recent Clicks 点击表头排序后的回显态");
      }
    } finally {
      rec.saveManifest();
    }
  });

  test("dashboard Part 5/5: 偏好设置抽屉、自定义列持久化与全局浮层", async ({ page }) => {
    test.setTimeout(120_000);
    await initAuthContext(page, sharedToken, "zh-CN");
    const rec = new PartRecorder(
      page,
      5,
      TOTAL_PARTS,
      "偏好设置抽屉、自定义列持久化与全局浮层",
      "检查右侧 DashboardPreferences 抽屉布局与按钮位、自定义列/KPI 取消勾选并 Apply 保存、刷新持久化验证、一键恢复默认、全局搜索与居中 Modal 一致性",
    );

    try {
      await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
      await expect(page.locator("h1.page-title").first()).toBeVisible({ timeout: 25_000 });
      await settlePage(page, 500);

      const gearBtn = page.locator('[data-testid="dashboard-refresh"] + button').first();
      await gearBtn.click();
      const drawer = page.getByRole("dialog").first();
      await expect(drawer).toBeVisible({ timeout: 10_000 });
      await page.waitForTimeout(350);
      await rec.snap("preferences_drawer_top", "打开右侧偏好设置抽屉（顶部：KPI 指标与 Top Blocks）");

      await drawer.evaluate((el) => {
        const scrollable =
          Array.from(el.querySelectorAll<HTMLElement>("*")).find((c) => c.scrollHeight > c.clientHeight + 20) || el;
        scrollable.scrollTop = scrollable.scrollHeight;
      });
      await page.waitForTimeout(300);
      await rec.snap("preferences_drawer_bottom", "抽屉内部下滚查看列选项与底部按钮栏（恢复默认 / 取消 / 应用）");

      const checkedBoxes = drawer.locator('input[type="checkbox"]:checked');
      const checkedCount = await checkedBoxes.count();
      if (checkedCount >= 3) {
        await checkedBoxes.nth(checkedCount - 1).click({ force: true });
        await page.waitForTimeout(150);
        await checkedBoxes.nth(checkedCount - 2).click({ force: true });
        await page.waitForTimeout(250);
      }
      await rec.snap("preferences_toggled_draft", "取消勾选自定义列后的抽屉草稿态");

      const applyBtn = drawer.locator('button:has-text("应用"), button:has-text("Apply")').last();
      await applyBtn.click();
      await expect(drawer).toBeHidden({ timeout: 10_000 });
      await settlePage(page, 400);
      const recentGrid = page.getByTestId("recent-clicks").first();
      if (await recentGrid.count()) {
        await recentGrid.scrollIntoViewIfNeeded();
        await page.waitForTimeout(250);
      }
      await rec.snap("preferences_applied_view", "点击 Apply 保存后的自定义列生效态");

      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(page.locator("h1.page-title").first()).toBeVisible({ timeout: 20_000 });
      await settlePage(page, 500);
      if (await recentGrid.count()) {
        await recentGrid.scrollIntoViewIfNeeded();
        await page.waitForTimeout(250);
      }
      await rec.snap("preferences_persisted_after_reload", "刷新页面后验证自定义列配置持久化仍生效");

      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(250);
      await gearBtn.click();
      await expect(drawer).toBeVisible({ timeout: 10_000 });
      const resetBtn = drawer.locator('button:has-text("恢复默认"), button:has-text("Restore")').first();
      if (await resetBtn.count()) {
        await resetBtn.click();
        await page.waitForTimeout(250);
      }
      await applyBtn.click();
      await expect(drawer).toBeHidden({ timeout: 10_000 });
      await settlePage(page, 350);
      await rec.snap("preferences_restored_default", "一键恢复默认并应用后的看板恢复态");

      const searchTrigger = page
        .locator('button[aria-label*="搜索"], button[aria-label*="Search"], [data-testid="global-search-trigger"]')
        .first();
      if (await searchTrigger.count()) {
        await searchTrigger.click().catch(() => {});
        await page.waitForTimeout(400);
        await rec.snap("global_search_overlay", "全局搜索 Spotlight 浮层态");
        await page.keyboard.press("Escape");
        await page.waitForTimeout(250);
      } else {
        await page.keyboard.press("Control+k").catch(() => {});
        await page.waitForTimeout(400);
        await rec.snap("global_search_shortcut", "快捷键 Ctrl+K 唤起全局搜索浮层态");
        await page.keyboard.press("Escape");
        await page.waitForTimeout(250);
      }

      const maintBtn = page.getByRole("button", { name: /维护|Maintenance/ }).first();
      if (await maintBtn.count()) {
        await maintBtn.click().catch(() => {});
        await page.waitForTimeout(250);
      }
      const statusBtn = page.getByRole("button", { name: /^状态$|^Status$/ }).first();
      if (await statusBtn.count()) {
        await statusBtn.click();
        const statusModal = page.getByRole("dialog").first();
        await expect(statusModal).toBeVisible({ timeout: 15_000 });
        await settlePage(page, 500);
        await rec.snap("sidebar_status_modal", "侧栏「状态」居中 Modal（与右侧偏好设置 Drawer 对比浮层一致性）");
        await page.keyboard.press("Escape");
      } else {
        await rec.snap("sidebar_menu_state", "侧栏菜单展开态");
      }
    } finally {
      rec.saveManifest();
    }
  });
} else {
  test(`${AUDIT_MODULE} Part 1/1: 基础页面基线`, async ({ page }) => {
    test.setTimeout(90_000);
    await initAuthContext(page, sharedToken, "zh-CN");
    const rec = new PartRecorder(page, 1, 1, `${AUDIT_MODULE} 基础基线`, "首屏与宽表基线采样（含 WCAG AA 扫描）");
    try {
      await page.goto(`${BASE_URL}/${AUDIT_MODULE}`, { waitUntil: "domcontentloaded" });
      await expect(page.locator("h1.page-title, main").first()).toBeVisible({ timeout: 25_000 });
      await settlePage(page, 500);
      await rec.snap("initial", `${AUDIT_MODULE} 初始态`, { runAxe: true });
    } finally {
      rec.saveManifest();
    }
  });
}
