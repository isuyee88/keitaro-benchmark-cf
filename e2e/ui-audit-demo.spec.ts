import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import fs from "node:fs";
import path from "node:path";
import { runInteractiveModuleFlows } from "./ui-audit-interactive-flows";

const DEFAULT_PORT = process.env.AUDIT_PORT || "5173";
const BASE_URL = (process.env.PLAYWRIGHT_BASE_URL || `http://localhost:${DEFAULT_PORT}`).replace(/\/$/, "");
const AUDIT_MODULE = (process.env.AUDIT_MODULE || "dashboard").trim().toLowerCase();
const DATA_MODE = (process.env.DATA_MODE || "remote").trim();

const ADMIN_USERNAME = process.env.ADMIN_USERNAME || "ci-e2e-admin";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "ci-e2e-password-not-a-production-secret";
const ARTIFACT_ROOT = path.resolve("artifacts/ui-audit", AUDIT_MODULE);

const SHOT_OPTS = { animations: "disabled" as const, fullPage: false };

const MODULE_ROUTES: Record<string, string> = {
  dashboard: "/",
  campaigns: "/campaigns",
  offers: "/offers",
  networks: "/networks",
  flows: "/flows",
  sources: "/sources",
  landings: "/landings",
  domains: "/domains",
  trends: "/trends",
  "create-report": "/reports/create",
  "click-log": "/reports/clicks",
  "conversion-log": "/reports/conversions",
  settings: "/settings/main",
  maintenance: "/maintenance/geo-profiles",
};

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
  darkModeWhitePatches: number;
  undersizedTouchTargets: number;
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

async function collectDomProbe(
  page: Page,
  opts?: { runAxe?: boolean; extraWarnings?: string[] },
): Promise<DomProbeResult> {
  const base = await page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const docOverflow = Math.max(
      0,
      Math.round(document.documentElement.scrollWidth - document.documentElement.clientWidth),
    );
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

    // Check dialogs, menus, listboxes, and Mantine popovers for viewport clipping (#1545).
    const overlays = Array.from(
      document.querySelectorAll(
        '[role="dialog"], [role="menu"], [role="listbox"], .mantine-Popover-dropdown, .mantine-Menu-dropdown',
      ),
    ).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    let clippedDialogs = 0;
    for (const d of overlays) {
      const r = d.getBoundingClientRect();
      if (r.right > vw + 4 || r.left < -4 || r.bottom > vh + 4) {
        clippedDialogs += 1;
      }
    }
    if (clippedDialogs > 0) warnings.push(`${clippedDialogs} 个浮层/菜单超出视口边界`);

    const mainTarget = document.querySelector("main") || document.body;
    const bodyBg = window.getComputedStyle(mainTarget).backgroundColor || "";
    const theme =
      document.documentElement.dataset.theme ||
      document.documentElement.getAttribute("data-mantine-color-scheme") ||
      "unknown";
    const lang = document.documentElement.lang || window.localStorage.getItem("i18nextLng") || "unknown";
    const sidebarBtn = document.querySelector('button[aria-controls="app-sidebar"]');
    const sidebarExpanded = sidebarBtn ? sidebarBtn.getAttribute("aria-expanded") !== "false" : true;

    // Detect un-themed glaring white patches inside Dark Mode (#1676 regression probe).
    let darkModeWhitePatches = 0;
    const bgMatch = bodyBg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    const mainIsDark = bgMatch
      ? (0.299 * Number(bgMatch[1]) + 0.587 * Number(bgMatch[2]) + 0.114 * Number(bgMatch[3])) / 255 < 0.45
      : theme.includes("dark");
    if (mainIsDark) {
      const blocks = Array.from(document.querySelectorAll("main div, main section, main article, main iframe"));
      for (const el of blocks) {
        const r = el.getBoundingClientRect();
        if (r.width < 200 || r.height < 160 || r.bottom < 0 || r.top > vh) continue;
        const c = window.getComputedStyle(el).backgroundColor || "";
        const m = c.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
        if (!m) continue;
        const alpha = m[4] === undefined ? 1 : Number(m[4]);
        const lum = (0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3])) / 255;
        if (alpha > 0.8 && lum > 0.88) {
          darkModeWhitePatches += 1;
          break;
        }
      }
      if (darkModeWhitePatches > 0) {
        warnings.push(`暗黑模式下检测到 ${darkModeWhitePatches} 处大面积纯白未适配容器（疑似 #1676 回归）`);
      }
    }

    // Detect undersized mobile touch targets below WCAG 2.2 2.5.8 AA (24px) (#1541 regression probe).
    let undersizedTouchTargets = 0;
    if (vw <= 480) {
      const controls = Array.from(
        document.querySelectorAll('button, a[href], input:not([type="hidden"]), select, [role="button"]'),
      );
      for (const el of controls) {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0 || r.bottom < 0 || r.top > vh) continue;
        const cs = window.getComputedStyle(el);
        const isSrOnly =
          el.classList.contains("sr-only") ||
          (r.width <= 1 && r.height <= 1) ||
          cs.clip === "rect(0px, 0px, 0px, 0px)" ||
          cs.clipPath === "inset(50%)";
        if (isSrOnly) continue;
        if (Math.min(r.width, r.height) < 24) {
          undersizedTouchTargets += 1;
        }
      }
      if (undersizedTouchTargets > 0) {
        warnings.push(`移动端检测到 ${undersizedTouchTargets} 个交互控件尺寸 < 24px（低于 WCAG 2.2 AA 触控底线）`);
      }
    }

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
      openDialogs: overlays.length,
      clippedDialogs,
      darkModeWhitePatches,
      undersizedTouchTargets,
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
  await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => {});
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
    const outPath = path.join(this.dir, file);
    try {
      await this.page.screenshot({ path: outPath, ...SHOT_OPTS, timeout: 25_000 });
    } catch {
      try {
        await this.page.screenshot({ path: outPath, fullPage: false, animations: "allow", timeout: 15_000 });
      } catch {
        const cdp = await this.page.context().newCDPSession(this.page);
        try {
          const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
          fs.writeFileSync(outPath, Buffer.from(data, "base64"));
        } finally {
          await cdp.detach().catch(() => {});
        }
      }
    }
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

/**
 * Reusable 6-step baseline audit for any non-dashboard module (Desktop 1440/1280, Mobile 390, Dark Mode + White-Patch/WCAG, en-US i18n, Sidebar Collapse).
 */
async function runStandardModuleBaseline(page: Page, rec: PartRecorder, route: string): Promise<void> {
  await page.goto(`${BASE_URL}${route}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("h1.page-title, main").first()).toBeVisible({ timeout: 25_000 });
  await settlePage(page, 600);
  await rec.snap("desktop_1440_initial", `${AUDIT_MODULE} 1440x900 初始首屏（含 WCAG AA 扫描）`, { runAxe: true });

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(350);
  await rec.snap("desktop_1280_narrow", `${AUDIT_MODULE} 1280x800 窄桌面与工具栏换行复核`);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(400);
  await rec.snap("mobile_390_layout", `${AUDIT_MODULE} 390x844 移动端布局与触控热区复核（#1541）`);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(350);
  const themeBtn = page.getByTestId("theme-toggle").first();
  if (await themeBtn.count()) {
    const initialSurface = await getSurfaceLuminance(page);
    let toggledDark = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      await themeBtn.click();
      await page.waitForTimeout(350);
      const nowSurface = await getSurfaceLuminance(page);
      if (nowSurface.isDark !== initialSurface.isDark) {
        toggledDark = true;
        break;
      }
    }
    await rec.snap("theme_dark_mode", `${AUDIT_MODULE} 暗色模式与白斑/WCAG 对比度检查（#1676）`, {
      runAxe: true,
      extraWarnings: toggledDark ? [] : ["主题切换未产生实际明暗背景变化"],
    });
    for (let attempt = 0; attempt < 3; attempt++) {
      const nowSurface = await getSurfaceLuminance(page);
      if (nowSurface.isDark === initialSurface.isDark) break;
      await themeBtn.click();
      await page.waitForTimeout(300);
    }
  }

  const langBtn = page.getByTestId("language-switcher").first();
  if (await langBtn.count()) {
    await langBtn.click();
    await settlePage(page, 500);
    const heading = (
      (await page
        .locator("main h1, main h2, h1.page-title")
        .first()
        .textContent({ timeout: 3_000 })
        .catch(() => "")) || ""
    ).trim();
    const enWarnings =
      heading && /[\u4e00-\u9fff]/.test(heading) ? [`切换 en-US 后主标题仍为中文（「${heading}」）`] : [];
    await rec.snap("locale_en_us", `${AUDIT_MODULE} 英文（en-US）排版与 i18n 残留复核（#1549）`, {
      extraWarnings: enWarnings,
    });
    await langBtn.click();
    await settlePage(page, 400);
  }

  const sidebarToggle = page.locator('button[aria-controls="app-sidebar"]').first();
  if (await sidebarToggle.count()) {
    await sidebarToggle.click();
    await page.waitForTimeout(400);
    const expandedAfter = await sidebarToggle.getAttribute("aria-expanded");
    await rec.snap("sidebar_collapsed", `${AUDIT_MODULE} 侧边栏折叠自适应布局`, {
      extraWarnings: expandedAfter !== "false" ? [`点击侧边栏切换后 aria-expanded 仍为 ${expandedAfter}`] : [],
    });
  }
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
      "检查 1440/1280/390 视口排版、触控热区、红绿语义指标、暗黑主题白斑与 WCAG 对比度、中英文切换以及侧边栏折叠与互斥",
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

      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(400);
      await rec.snap("mobile_390_initial", "390x844 移动端首屏（检验横向溢出与 WCAG 2.2 触控热区 #1541）");

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForTimeout(300);
      // Explicitly scroll chart section near top so scroll shot captures a real scroll delta rather than y=0.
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
        for (let attempt = 0; attempt < 3; attempt++) {
          await themeBtn.click();
          await page.waitForTimeout(350);
          const nowSurface = await getSurfaceLuminance(page);
          if (nowSurface.isDark !== initialSurface.isDark) {
            toggledDark = true;
            break;
          }
        }
        await rec.snap("theme_toggled", "切换暗色主题后的首屏视觉对比（含暗色白斑与 WCAG 扫描）", {
          runAxe: true,
          extraWarnings: toggledDark ? [] : ["主题切换未产生实际明暗背景变化"],
        });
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

      if (await langBtn.count()) {
        await langBtn.click();
        await settlePage(page, 400);
      } else {
        await page.evaluate(() => window.localStorage.setItem("i18nextLng", "zh-CN"));
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.locator("h1.page-title").first()).toBeVisible({ timeout: 20_000 });
        await settlePage(page, 400);
      }

      // Verify sidebar accordion mutual exclusion (#1651) before collapsing sidebar.
      const sidebarWarnings: string[] = [];
      const reportsGroup = page.getByTestId("app-nav-reports").first();
      const settingsGroup = page.getByTestId("app-nav-settings").first();
      if ((await reportsGroup.count()) && (await settingsGroup.count())) {
        await reportsGroup.click();
        await page.waitForTimeout(150);
        await settingsGroup.click();
        await page.waitForTimeout(150);
        if ((await reportsGroup.getAttribute("aria-expanded")) === "true") {
          sidebarWarnings.push("侧边栏同级菜单组未互斥折叠（展开设置后报表仍展开，疑似 #1651 回归）");
        }
        await settingsGroup.click();
        await page.waitForTimeout(150);
      }

      const sidebarToggle = page.locator('button[aria-controls="app-sidebar"]').first();
      if (await sidebarToggle.count()) {
        const mainBefore = await page.locator("#main-content").boundingBox();
        await sidebarToggle.click();
        await page.waitForTimeout(400);
        const expandedAfter = await sidebarToggle.getAttribute("aria-expanded");
        const mainAfter = await page.locator("#main-content").boundingBox();
        if (expandedAfter !== "false") {
          sidebarWarnings.push(`点击侧边栏切换后 aria-expanded 仍为 ${expandedAfter}`);
        }
        if (mainBefore && mainAfter && mainAfter.width <= mainBefore.width + 20) {
          sidebarWarnings.push("侧边栏折叠后主内容区宽度未扩展");
        }
        await rec.snap("sidebar_collapsed", "侧边栏折叠与互斥检查后的内容区自适应布局", {
          extraWarnings: sidebarWarnings,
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
    test.setTimeout(150_000);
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

      const toolbar = page.locator("header:has(h1.page-title)").first();
      const campSelect = toolbar.locator("select").first();
      const campOptions = await campSelect
        .locator("option")
        .evaluateAll((opts) =>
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
      await rec.snap("daterange_popover_open", "展开 DateRange 日期范围浮层（含 WCAG 与浮层裁切检测）", {
        runAxe: true,
      });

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
      const alertWarnings: string[] = [];
      const dtInputs = dateDialog.locator('input[type="datetime-local"]');
      if ((await dtInputs.count()) >= 2) {
        await dtInputs.nth(0).fill("2026-12-20T12:00");
        await dtInputs.nth(1).fill("2026-12-10T12:00");
        const applyCustomBtn = dateDialog.locator('button:has-text("应用"), button:has-text("Apply")').first();
        if (await applyCustomBtn.count()) {
          await applyCustomBtn.click();
          await page.waitForTimeout(300);
        }
        const alertCount = await dateDialog.locator('[role="alert"]').count();
        if (alertCount === 0) {
          alertWarnings.push("自定义时间起止倒置后未渲染 role=alert 校验提示");
        }
      }
      await rec.snap("daterange_custom_validation_error", "自定义时间起止倒置触发 role=alert 校验报错态", {
        extraWarnings: alertWarnings,
      });

      const cancelBtn = dateDialog.locator('button:has-text("取消"), button:has-text("Cancel")').last();
      if (await cancelBtn.count()) {
        await cancelBtn.click();
      } else {
        await page.keyboard.press("Escape");
      }
      await page.waitForTimeout(300);
      const closeWarnings = (await dateDialog.isVisible().catch(() => false))
        ? ["点击 Cancel 后 DateRange 浮层未关闭"]
        : [];
      await rec.snap("daterange_closed_restored", "点击 Cancel 关闭日期浮层并恢复焦点", {
        extraWarnings: closeWarnings,
      });

      const compareSelect = toolbar.locator("select").nth(1);
      if (await compareSelect.count()) {
        await compareSelect.selectOption("prev");
        await settlePage(page, 700);
        await rec.snap("compare_prev_enabled", "开启「上一周期对比（prev）」核对 KPI 红绿 Delta 标记");

        await compareSelect.selectOption("custom");
        await settlePage(page, 600);
        const factorSelect = toolbar.locator("select").nth(2);
        if (await factorSelect.count()) {
          const factorOpts = await factorSelect
            .locator("option")
            .evaluateAll((opts) => opts.map((o) => (o as HTMLOptionElement).value));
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
      await page.evaluate(() => {
        const el = document.querySelector('[data-testid="dashboard-chart-metric"]');
        const y = el ? Math.max(240, Math.round(el.getBoundingClientRect().top + window.scrollY - 90)) : 280;
        window.scrollTo(0, y);
      });
      await page.waitForTimeout(350);
      await rec.snap("chart_overview_default", "图表默认 Overview (all KPIs) 态");

      // Find the actual main chart SVG by rendered bounding box (> 200x100) rather than fragile nth(1).
      const box = await page.evaluate(() => {
        const svgs = Array.from(document.querySelectorAll("main svg"));
        let best: { x: number; y: number; width: number; height: number } | null = null;
        for (const svg of svgs) {
          const r = svg.getBoundingClientRect();
          if (r.width > 200 && r.height > 100) {
            if (!best || r.width * r.height > best.width * best.height) {
              best = { x: r.x, y: r.y, width: r.width, height: r.height };
            }
          }
        }
        return best;
      });
      if (box) {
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
        await rec.snap("chart_area_missing_svg", "图表区未命中有效主 SVG（>200x100）", {
          extraWarnings: ["主区域未找到宽高 > 200x100 的图表 SVG 元素"],
        });
      }

      if (await metricSelect.count()) {
        const optValues = await metricSelect
          .locator("option")
          .evaluateAll((opts) =>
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
      "检查所有维度面板数值列排序三态与 aria-sort（#1651）、汇总行对齐，以及 Recent Clicks 宽表在真实触发横滚视口下的左/中/右滚动与排序回显",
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

        // Explicitly target a numeric metric column th (clicks or 2nd column) and read aria-sort from th.
        const firstPanel = panels.first();
        const numericTh = firstPanel.locator('thead th[data-col-key="clicks"], thead th:nth-child(2)').first();
        const sortBtn = numericTh.locator("button[data-sort-state]").first();
        if ((await numericTh.count()) && (await sortBtn.count())) {
          const readDataRows = () =>
            firstPanel
              .locator('tbody tr:not([data-testid="report-totals"])')
              .evaluateAll((trs) => trs.map((tr) => (tr.textContent || "").trim()));

          const sortBefore = (await numericTh.getAttribute("aria-sort")) || "";
          await sortBtn.click();
          await page.waitForTimeout(300);
          const rows1 = await readDataRows();
          const sort1 = (await numericTh.getAttribute("aria-sort")) || "";
          const sort1Warnings =
            sort1 !== "ascending"
              ? [`首次点击数值列头后 th[aria-sort] 期望 ascending，实际 ${sort1 || "空"}（原始 ${sortBefore || "空"}）`]
              : [];
          await rec.snap("panel_first_sort_1", "首个维度面板点击数值列头排序（第 1 次：升序）", {
            extraWarnings: sort1Warnings,
          });

          await sortBtn.click();
          await page.waitForTimeout(300);
          const rows2 = await readDataRows();
          const sort2 = (await numericTh.getAttribute("aria-sort")) || "";
          const sort2Warnings: string[] = [];
          if (sort2 !== "descending") {
            sort2Warnings.push(`再次点击数值列头后 th[aria-sort] 期望 descending，实际 ${sort2 || "空"}`);
          }
          if (rows1.length >= 2 && rows1.join("|") === rows2.join("|")) {
            sort2Warnings.push("连续两次点击数值列头后数据行顺序未反转（疑似 #1651 数值排序回归）");
          }
          await rec.snap("panel_first_sort_2", "首个维度面板再次点击数值列头切换降序", {
            extraWarnings: sort2Warnings,
          });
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
        await rec.snap("recent_clicks_left", "Recent Clicks 宽表最左侧初始态（1440）");

        // Only measure the explicit table scroll container (never fall back to truncated td/span cells).
        const measureTableScroll = () =>
          recentGrid.evaluate((el) => {
            const scroller =
              (el.matches("[data-table-scroll-container], .tc-report-scroll")
                ? el
                : el.querySelector<HTMLElement>("[data-table-scroll-container], .tc-report-scroll")) || el;
            return Math.max(0, scroller.scrollWidth - scroller.clientWidth);
          });

        let maxScroll = await measureTableScroll();
        for (const width of [1024, 860]) {
          if (maxScroll > 4) break;
          await page.setViewportSize({ width, height: 800 });
          await recentGrid.scrollIntoViewIfNeeded();
          await page.waitForTimeout(300);
          maxScroll = await measureTableScroll();
        }

        const midInfo = await recentGrid.evaluate((el) => {
          const scroller =
            (el.matches("[data-table-scroll-container], .tc-report-scroll")
              ? el
              : el.querySelector<HTMLElement>("[data-table-scroll-container], .tc-report-scroll")) || el;
          const max = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
          scroller.scrollLeft = Math.round(max * 0.5);
          return { max, mid: Math.round(scroller.scrollLeft) };
        });
        await page.waitForTimeout(300);
        await rec.snap("recent_clicks_scroll_mid", `Recent Clicks 横向滑动 50% (maxScroll=${midInfo.max}px)`, {
          extraWarnings: midInfo.max <= 4 || midInfo.mid <= 0 ? ["Recent Clicks 宽表容器未产生有效横向滚动位移"] : [],
        });

        const rightPos = await recentGrid.evaluate((el) => {
          const scroller =
            (el.matches("[data-table-scroll-container], .tc-report-scroll")
              ? el
              : el.querySelector<HTMLElement>("[data-table-scroll-container], .tc-report-scroll")) || el;
          scroller.scrollLeft = scroller.scrollWidth;
          return Math.round(scroller.scrollLeft);
        });
        await page.waitForTimeout(300);
        await rec.snap("recent_clicks_scroll_right", "Recent Clicks 横向滑动至最右侧 100%", {
          extraWarnings:
            midInfo.max > 4 && rightPos <= midInfo.mid ? ["Recent Clicks 横向滑动至最右侧未产生增量位移"] : [],
        });

        await page.setViewportSize({ width: 1440, height: 900 });
        await recentGrid.scrollIntoViewIfNeeded();
        await recentGrid.evaluate((el) => {
          const scroller =
            (el.matches("[data-table-scroll-container], .tc-report-scroll")
              ? el
              : el.querySelector<HTMLElement>("[data-table-scroll-container], .tc-report-scroll")) || el;
          scroller.scrollLeft = 0;
        });

        const rcTh = recentGrid.locator("thead th:has(button[data-sort-state])").first();
        const rcBtn = rcTh.locator("button[data-sort-state]").first();
        const rcSortWarnings: string[] = [];
        if ((await rcTh.count()) && (await rcBtn.count())) {
          const sortBefore = (await rcTh.getAttribute("aria-sort")) || "";
          await rcBtn.click();
          await page.waitForTimeout(300);
          const sortAfter = (await rcTh.getAttribute("aria-sort")) || "";
          if (sortAfter === sortBefore || sortAfter === "none" || !sortAfter) {
            rcSortWarnings.push(
              `Recent Clicks 点击表头排序后 aria-sort 未生效（点击前 ${sortBefore || "空"}，点击后 ${sortAfter || "空"}）`,
            );
          }
        } else {
          rcSortWarnings.push("Recent Clicks 未找到可排序表头按钮 button[data-sort-state]");
        }
        await rec.snap("recent_clicks_sorted", "Recent Clicks 点击表头排序后的回显态", {
          extraWarnings: rcSortWarnings,
        });
      }
    } finally {
      rec.saveManifest();
    }
  });

  test("dashboard Part 5/5: 偏好设置抽屉、自定义列持久化与全局浮层", async ({ page }) => {
    test.setTimeout(180_000);
    await initAuthContext(page, sharedToken, "zh-CN");
    const rec = new PartRecorder(
      page,
      5,
      TOTAL_PARTS,
      "偏好设置抽屉、自定义列持久化与全局浮层",
      "检查右侧 DashboardPreferences 抽屉布局与按钮位、自定义列取消勾选并刷新持久化验证、一键恢复默认、全局搜索与居中 Modal 一致性",
    );

    try {
      await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
      await expect(page.locator("h1.page-title").first()).toBeVisible({ timeout: 25_000 });
      await settlePage(page, 500);

      const recentGrid = page.getByTestId("recent-clicks").first();
      const colsBefore = (await recentGrid.count()) ? await recentGrid.locator("thead th").count() : 0;

      const gearBtn = page.locator('[data-testid="dashboard-refresh"] + button').first();
      await gearBtn.click({ timeout: 10_000 });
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
      await applyBtn.click({ timeout: 10_000 });
      await expect(drawer).toBeHidden({ timeout: 10_000 });
      await settlePage(page, 400);
      if (await recentGrid.count()) {
        await recentGrid.scrollIntoViewIfNeeded();
        await page.waitForTimeout(250);
      }
      const colsApplied = (await recentGrid.count()) ? await recentGrid.locator("thead th").count() : 0;
      await rec.snap("preferences_applied_view", "点击 Apply 保存后的自定义列生效态", {
        extraWarnings: colsBefore > 0 && colsApplied >= colsBefore ? ["取消勾选列并 Apply 后表头列数未减少"] : [],
      });

      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(page.locator("h1.page-title").first()).toBeVisible({ timeout: 20_000 });
      await settlePage(page, 500);
      if (await recentGrid.count()) {
        await recentGrid.scrollIntoViewIfNeeded();
        await page.waitForTimeout(250);
      }
      const colsAfterReload = (await recentGrid.count()) ? await recentGrid.locator("thead th").count() : 0;
      await rec.snap("preferences_persisted_after_reload", "刷新页面后验证自定义列配置持久化仍生效", {
        extraWarnings:
          colsApplied > 0 && colsAfterReload !== colsApplied
            ? [`刷新后自定义列数回退（期望 ${colsApplied}，实际 ${colsAfterReload}）`]
            : [],
      });

      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(250);
      await gearBtn.click({ timeout: 10_000 });
      await expect(drawer).toBeVisible({ timeout: 10_000 });
      const resetBtn = drawer.locator('button:has-text("恢复默认"), button:has-text("Restore")').first();
      if (await resetBtn.count()) {
        await resetBtn.click({ timeout: 5_000 });
        await page.waitForTimeout(250);
      }
      await applyBtn.click({ timeout: 10_000 });
      await expect(drawer).toBeHidden({ timeout: 10_000 });
      await settlePage(page, 350);
      await rec.snap("preferences_restored_default", "一键恢复默认并应用后的看板恢复态");

      const searchTrigger = page
        .locator('button[aria-label*="搜索"], button[aria-label*="Search"], [data-testid="global-search-trigger"]')
        .first();
      if (await searchTrigger.isVisible().catch(() => false)) {
        await searchTrigger.click({ timeout: 5_000 }).catch(() => {});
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

      // Open a genuine centered Modal from Maintenance -> Simulate traffic (only click maintGroup if collapsed).
      const maintGroup = page.getByTestId("app-nav-maintenance").first();
      if (await maintGroup.count()) {
        const expanded = await maintGroup.getAttribute("aria-expanded");
        if (expanded !== "true") {
          await maintGroup.click({ timeout: 5_000 }).catch(() => {});
          await page.waitForTimeout(250);
        }
      }
      const simulateAction = page.getByTestId("app-nav-action-simulate").first();
      if (await simulateAction.isVisible().catch(() => false)) {
        await simulateAction.click({ timeout: 8_000 });
        const modal = page.getByRole("dialog").first();
        await expect(modal).toBeVisible({ timeout: 12_000 });
        await settlePage(page, 400);
        await rec.snap("sidebar_simulate_modal", "侧栏「模拟流量」居中 Modal（与右侧偏好设置 Drawer 对比浮层一致性）", {
          runAxe: true,
        });
        await page.keyboard.press("Escape");
      } else {
        await rec.snap("sidebar_menu_state", "侧栏菜单展开态（模拟流量按钮未处于可见态）", {
          extraWarnings: ["侧栏展开后 data-testid=app-nav-action-simulate 仍不可见"],
        });
      }
    } finally {
      rec.saveManifest();
    }
  });
} else {
  test(`${AUDIT_MODULE} Part 1/1: 通用六步基线 + L1-L5 全交互业务流复核`, async ({ page }) => {
    test.setTimeout(180_000);
    await initAuthContext(page, sharedToken, "zh-CN");
    const route = MODULE_ROUTES[AUDIT_MODULE] || `/${AUDIT_MODULE}`;
    const rec = new PartRecorder(
      page,
      1,
      1,
      `${AUDIT_MODULE} 全维基线与交互流（1440/1280/390/暗黑/en-US/侧栏/表头拖拽/L2新建）`,
      `核查 ${route} 的桌面/移动响应式、WCAG AA、暗黑模式白斑、en-US 本地化、跨页工具栏槽位对齐、表头拖拽排序/调宽及 L2 新建表单全宽布局`,
    );
    try {
      await runStandardModuleBaseline(page, rec, route);
      await runInteractiveModuleFlows(page, (slug, title, opts) => rec.snap(slug, title, opts), AUDIT_MODULE);
    } finally {
      rec.saveManifest();
    }
  });
}
