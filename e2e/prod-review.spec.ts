import { test, expect, type Page, type Browser } from "@playwright/test";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

// 生产浏览器评审 —— 对标 Keitaro 参考基线，逐页/弹窗/导航走查真实 prod。
//
// 结果分层（#580「结果说明区分层」）：
//   1. smoke        —— 路由身份 + 关键内容 + 无 JS 崩溃（本套件 route 测试）
//   2. interaction  —— 真实动作：弹窗挂载/加载成功态/关闭恢复（本套件 action 测试）
//   3. real-business-loop —— 真实点击 302/归因/回传闭环：不在本套件，由
//      ops/scripts/dev/latency-probe.mjs（严格 302 P95）与各业务 stage 负责。
// 负向对照（negative:* 测试）：注入「标题缺失/弹窗阻断/chunk 崩溃/未知路由」，
// 断言正向验收 helper 必须红灯——防止断言退化成「页面存在即通过」。
//
// 原理：
//   - 真实 token 由 login 动态签发并写入 tmp/prod-storage.json（不落盘任何 secret 值）。
//   - 导航一律用绝对 https://p.isuyee.com，不依赖本地 preview。
//   - 每条路由断言：① 精确 pathname（SPA 重定向/NotFound 不会错误通过）；
//     ② document.title 等于该路由的 zh-CN 导航标签（会话 locale=zh-CN，AppShell 设标题）；
//     ③ 页面关键内容 marker 可见（h1 / 列表容器，非 AppShell 空壳）；④ 无崩溃文本、无 pageerror。
//   - pageerror 永不进入资源噪音白名单；console 资源错误只按「favicon 404」精确放行，
//     Loading chunk 之类崩溃不再被 broad 正则吞掉。
//   - 每个页面落 tmp/prod-review/<slug>.png 截图；运行结束汇总 smoke/interaction/negative
//     计数与通过率到 tmp/prod-review/summary.json，供对标 Keitaro 参考 png 逐项走查。

const BASE = "https://p.isuyee.com";
const TITLE_SUFFIX = " · Traffic Console";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SHOT_DIR = path.join(__dirname, "..", "tmp", "prod-review");
const SUMMARY_PATH = path.join(SHOT_DIR, "summary.json");

// 与会话隔离：token 从 storage 文件读入，由本套件自己的 browser context 注入，
// 不污染其他 spec（本文件不 import 全局 storageState）。
let STORAGE:
  | { cookies: Record<string, unknown>[]; origins: Array<{ localStorage: Array<{ name: string; value?: string }> }> }
  | undefined;

function sessionOrFail(): NonNullable<typeof STORAGE> {
  if (!STORAGE) {
    try {
      STORAGE = JSON.parse(readFileSync(path.join(__dirname, "..", "tmp", "prod-storage.json"), "utf8"));
    } catch {
      throw new Error("缺 tmp/prod-storage.json：先跑 `node ops/scripts/dev/mk-prod-storage.mjs` 取真实 token");
    }
    if (
      !STORAGE ||
      !STORAGE.origins?.[0]?.localStorage?.some?.((o) => o.name === "admin.token" && (o.value?.length ?? 0) > 32)
    ) {
      throw new Error("tmp/prod-storage.json 无有效 admin.token");
    }
  }
  return STORAGE;
}

/** 每个用例新 context，注入 prod 会话；收集 console error + pageerror。 */
async function openAuthenticated(browser: Browser): Promise<{ page: Page; errors: string[] }> {
  const ctx = await browser.newContext({
    storageState: sessionOrFail(),
  } as unknown as Parameters<Browser["newContext"]>[0]);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  return { page, errors };
}

// ---------------------------------------------------------------------------
// 正向验收 helper（negative:* 测试复用，断言其必须红灯）
// ---------------------------------------------------------------------------

const MANTINE_TABLE = '[data-testid="entity-table"], [data-testid="campaigns-table"]';

interface RouteReview {
  path: string;
  slug: string;
  /** document.title 必须包含（zh-CN 会话的导航标签）。 */
  titleZh: string;
  /** 关键内容 marker：CSS selector，可见即证明目标页真实渲染。 */
  content: string;
}

// content 全部来自源码硬编码（zh/en 无关）：h1.page-title / [data-testid] / aria-label。
const ROUTES: RouteReview[] = [
  { path: "/", slug: "dashboard", titleZh: "仪表盘", content: 'h1.page-title:has-text("Dashboard")' },
  { path: "/trends", slug: "trends", titleZh: "趋势", content: 'h1:has-text("Trends")' },
  { path: "/reports/create", slug: "reports-create", titleZh: "创建报表", content: 'h1.page-title:has-text("Report")' },
  {
    path: "/reports/clicks",
    slug: "reports-clicks",
    titleZh: "点击日志",
    content: 'h1.page-title:has-text("Clicks log")',
  },
  {
    path: "/reports/conversions",
    slug: "reports-conversions",
    titleZh: "转化日志",
    content: 'h1.page-title:has-text("Conversions log")',
  },
  {
    path: "/reports/exported",
    slug: "reports-exported",
    titleZh: "导出报表",
    content: 'h1.page-title:has-text("Exported reports")',
  },
  { path: "/campaigns", slug: "campaigns", titleZh: "广告活动", content: MANTINE_TABLE },
  { path: "/flows", slug: "flows", titleZh: "流程", content: MANTINE_TABLE },
  { path: "/offers", slug: "offers", titleZh: "推广产品", content: MANTINE_TABLE },
  { path: "/landings", slug: "landings", titleZh: "落地页", content: MANTINE_TABLE },
  { path: "/sources", slug: "sources", titleZh: "流量来源", content: MANTINE_TABLE },
  { path: "/networks", slug: "networks", titleZh: "联盟平台", content: MANTINE_TABLE },
  { path: "/domains", slug: "domains", titleZh: "域名", content: MANTINE_TABLE },
  { path: "/users", slug: "users", titleZh: "用户", content: 'h1.page-title:has-text("Users")' },
  { path: "/integrations", slug: "integrations", titleZh: "集成", content: 'h1.page-title:has-text("Integrations")' },
  { path: "/settings/main", slug: "settings-main", titleZh: "常规", content: "h1.page-title" },
  { path: "/settings/bots", slug: "settings-bots", titleZh: "机器人名单", content: "h1.page-title" },
  { path: "/settings/system", slug: "settings-system", titleZh: "系统", content: "h1.page-title" },
  { path: "/settings/privacy", slug: "settings-privacy", titleZh: "隐私", content: "h1.page-title" },
  { path: "/settings/branding", slug: "settings-branding", titleZh: "品牌", content: "h1.page-title" },
  {
    path: "/settings/custom-metrics",
    slug: "settings-custom-metrics",
    titleZh: "自定义指标",
    content: "h1.page-title",
  },
  {
    path: "/settings/conversion-types",
    slug: "settings-conversion-types",
    titleZh: "转化类型",
    content: "h1.page-title",
  },
  { path: "/settings/geo-dbs", slug: "settings-geo-dbs", titleZh: "地理数据库", content: "h1.page-title" },
  {
    path: "/maintenance/geo-profiles",
    slug: "maintenance-geo-profiles",
    titleZh: "地理配置",
    content: "h1.page-title",
  },
  { path: "/maintenance/logs", slug: "maintenance-logs", titleZh: "日志", content: 'h1.page-title:has-text("Logs")' },
  {
    path: "/maintenance/archive",
    slug: "maintenance-archive",
    titleZh: "归档",
    content: 'h1.page-title:has-text("Archive")',
  },
  {
    path: "/maintenance/import",
    slug: "maintenance-import",
    titleZh: "导入转化",
    content: 'h1.page-title:has-text("Import conversions")',
  },
];

interface ActionReview {
  label: string;
  labelZh: string;
  group: string;
  groupZh: string;
  slug: string;
  title: string;
  /** 加载成功态 marker：弹窗查询返回后稳定出现的 testid。 */
  loaded: string;
}

// 弹窗/浮层：不是独立路由，通过 AppShell 动作触发；断言真实 dialog 挂载、
// 成功加载态与「Load failed 不算成功」、关闭后恢复。
const ACTIONS: ActionReview[] = [
  {
    label: "Postback URL",
    labelZh: "回传链接",
    group: "Settings",
    groupZh: "设置",
    slug: "modal-postback",
    title: "Postback URL",
    loaded: '[data-testid="postback-panel"]',
  },
  {
    label: "Status",
    labelZh: "状态",
    group: "Maintenance",
    groupZh: "维护",
    slug: "modal-status",
    title: "Status",
    loaded: '[data-testid="status-panel"]',
  },
  {
    label: "Click filtering lists",
    labelZh: "点击过滤名单",
    group: "Reports",
    groupZh: "报表",
    slug: "modal-blacklist",
    title: "Click filtering lists",
    loaded: '[data-testid="black-white-lists-panel"]',
  },
];

// RouteErrorBoundary 的崩溃标题（硬编码英文）。出现即判定页面未真实渲染。
const CRASH_TEXTS = ["This page could not be loaded", "Unable to display this page"];

/** console/pageerror 噪音精确放行：只有 pageerror 永不豁免；console 仅放行 favicon 404。 */
function allowedConsoleNoise(message: string): boolean {
  if (message.startsWith("pageerror:")) return false; // pageerror 不进入资源噪音白名单
  return /favicon/i.test(message); // 资源错误按来源（favicon）精确放行
}

function unexpectedErrors(errors: string[]): string[] {
  return errors.filter((e) => !allowedConsoleNoise(e));
}

/** 路由身份 + 关键内容 + 无崩溃/无 pageerror。任一不满足即抛错（供负例断言红灯）。 */
async function expectRouteContent(page: Page, route: RouteReview, errors: string[]): Promise<void> {
  // ① 精确 pathname：SPA 假 NotFound / 401 跳 /login 都不会满足。
  await page.waitForURL((u) => u.pathname === route.path, { timeout: 20_000 });
  // ② 页面身份：document.title 由 AppShell 按路由设置；嵌套路由含祖先组名
  //    （如「导入转化 · 维护 · Traffic Console」），叶子 zh 标签 + 应用后缀即身份。
  await expect.poll(() => page.title(), { timeout: 20_000 }).toContain(route.titleZh);
  await expect.poll(() => page.title(), { timeout: 20_000 }).toContain(TITLE_SUFFIX);
  // ③ 关键内容：目标页真实渲染（非 AppShell 空壳）。
  await expect(page.locator(route.content).first()).toBeVisible({ timeout: 20_000 });
  // ④ 崩溃边界不出现。
  for (const text of CRASH_TEXTS) {
    await expect(page.getByText(text, { exact: false })).toHaveCount(0);
  }
  // ⑤ pageerror 一律红灯（chunk 崩溃等不再被 whitelist 吞掉）。
  if (errors.some((e) => e.startsWith("pageerror:"))) {
    throw new Error(`pageerror 未豁免: ${unexpectedErrors(errors).join(" | ")}`);
  }
}

/** 动作弹窗：真实 dialog（标题 aria）+ 成功加载态 + 无 Load failed + 关闭恢复。 */
async function expectActionDialog(page: Page, action: ActionReview, errors: string[]): Promise<void> {
  const dialog = page.getByRole("dialog", { name: action.title, exact: true });
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  // 弹窗内标题（h2）确认身份。
  await expect(dialog.locator("h2").first()).toHaveText(action.title);
  // 成功加载态（查询返回后的固定 marker）；Loading 中不算成功。
  await expect(dialog.locator(action.loaded)).toBeVisible({ timeout: 20_000 });
  // Load failed 不能算成功。
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  if (errors.some((e) => e.startsWith("pageerror:"))) {
    throw new Error(`pageerror 未豁免: ${unexpectedErrors(errors).join(" | ")}`);
  }
  // 关闭（aria-label=关闭 按钮）后弹窗恢复（detached）。
  await dialog.getByRole("button", { name: "关闭" }).click();
  await expect(dialog).toBeHidden({ timeout: 10_000 });
}

// ---------------------------------------------------------------------------
// 结果汇总：smoke / interaction / negative 分别计数（#580 分层说明）
// ---------------------------------------------------------------------------
const summary = {
  smoke: { total: 0, failed: 0 },
  interaction: { total: 0, failed: 0 },
  negative: { total: 0, failed: 0 },
};

function annotate(testInfo: Parameters<Parameters<typeof test>[0]>[1], level: "smoke" | "interaction" | "negative") {
  testInfo.annotations.push({ type: "evidence-level", description: level });
}

function record(level: "smoke" | "interaction" | "negative", ok: boolean) {
  summary[level].total += 1;
  if (!ok) summary[level].failed += 1;
}

test.beforeEach(async ({ baseURL: _ }, testInfo) => {
  testInfo.setTimeout(60_000);
});

test.afterAll(() => {
  // 结果说明区分 smoke、交互、真实业务闭环；真实业务闭环不在本套件（见文件头）。
  const flat = Object.entries(summary).map(([level, v]) => ({
    level,
    ...v,
    passRate: v.total ? (v.total - v.failed) / v.total : null,
  }));
  const payload = {
    generatedAt: new Date().toISOString(),
    base: BASE,
    levels: flat,
    notes:
      "smoke=路由身份+关键内容+无崩溃; interaction=真实弹窗动作; negative=注入故障必须红灯; real-business-loop 由 latency-probe.mjs/业务 stage 承担，不在此套件。",
  };
  mkdirSync(SHOT_DIR, { recursive: true });
  writeFileSync(SUMMARY_PATH, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  console.log(`[prod-review] summary -> ${SUMMARY_PATH}`);
});

// ---------------------------------------------------------------------------
// smoke：逐路由身份 + 关键内容 + 无 JS 崩溃
// ---------------------------------------------------------------------------
for (const route of ROUTES) {
  test(`prod: ${route.slug} 身份/内容/无崩溃`, async ({ browser }, testInfo) => {
    annotate(testInfo, "smoke");
    const { page, errors } = await openAuthenticated(browser);
    try {
      const res = await page.goto(BASE + route.path, { waitUntil: "domcontentloaded" });
      expect(res?.status()).toBe(200);
      await expectRouteContent(page, route, errors);
      await page.screenshot({ path: path.join(SHOT_DIR, `${route.slug}.png`), fullPage: false });
      // console 资源噪音按精确白名单放行，其余一律红灯。
      expect(unexpectedErrors(errors), `console errors: ${errors.join(" | ")}`).toEqual([]);
      record("smoke", true);
    } catch (e) {
      record("smoke", false);
      throw e;
    }
  });
}

// ---------------------------------------------------------------------------
// interaction：真实动作弹窗（挂载 / 成功加载态 / 关闭恢复）
// ---------------------------------------------------------------------------
for (const action of ACTIONS) {
  test(`prod: 动作弹窗 "${action.label}" 挂载/加载/恢复`, async ({ browser }, testInfo) => {
    annotate(testInfo, "interaction");
    const { page, errors } = await openAuthenticated(browser);
    try {
      await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
      await expectRouteContent(page, ROUTES[0], errors);
      // 展开父组：侧栏标签 zh-CN，兼顾 en 兜底；折叠时子项不可见。
      const groupBtn = page
        .getByRole("button", { name: action.groupZh, exact: true })
        .or(page.getByRole("button", { name: action.group, exact: true }));
      if (await groupBtn.count()) await groupBtn.first().click();
      const child = page
        .getByRole("button", { name: action.labelZh, exact: true })
        .or(page.getByRole("button", { name: action.label, exact: true }))
        .first();
      await child.click();
      await expectActionDialog(page, action, errors);
      // 关闭后已恢复：回到可继续交互的页面（无残留弹窗）。
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page.screenshot({ path: path.join(SHOT_DIR, `${action.slug}.png`) });
      expect(unexpectedErrors(errors), `console errors: ${errors.join(" | ")}`).toEqual([]);
      record("interaction", true);
    } catch (e) {
      record("interaction", false);
      throw e;
    }
  });
}

// ---------------------------------------------------------------------------
// negative：注入故障后，正向验收 helper 必须红灯（#580 负向对照）
// ---------------------------------------------------------------------------
test("prod: negative 未知路由必须被身份断言拒收", async ({ browser }, testInfo) => {
  annotate(testInfo, "negative");
  const { page, errors } = await openAuthenticated(browser);
  await page.goto(BASE + "/reports/definitely-not-a-route", { waitUntil: "domcontentloaded" });
  // 正向 helper 以 /reports/clicks 为目标：精确 pathname 永不满足 → 必须抛错。
  const bogusTarget = ROUTES.find((r) => r.path === "/reports/clicks")!;
  await expect(expectRouteContent(page, bogusTarget, errors)).rejects.toThrow();
  record("negative", true);
});

test("prod: negative 移除标题必须红灯", async ({ browser }, testInfo) => {
  annotate(testInfo, "negative");
  const dashboard = ROUTES[0];
  const ctx = await browser.newContext({ storageState: sessionOrFail() } as never);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  // 注入：任何 h1（含 sr-only/动态渲染）一出现就移除 —— 模拟「标题缺失」。
  await page.addInitScript(() => {
    const remove = () => document.querySelectorAll("h1").forEach((el) => el.remove());
    remove();
    new MutationObserver(remove).observe(document.documentElement, { childList: true, subtree: true });
  });
  await page.goto(BASE + dashboard.path, { waitUntil: "domcontentloaded" });
  await expect(expectRouteContent(page, dashboard, errors)).rejects.toThrow();
  record("negative", true);
});

test("prod: negative 阻断弹窗挂载必须红灯", async ({ browser }, testInfo) => {
  annotate(testInfo, "negative");
  const action = ACTIONS[1]; // Status
  const { page, errors } = await openAuthenticated(browser);
  await page.addInitScript(() => {
    const inject = () => {
      if (document.querySelector("style#pr-modal-block")) return true;
      const host = document.head ?? document.documentElement;
      if (!host) return false; // head/documentElement 尚未出现：等 MutationObserver
      const style = document.createElement("style");
      style.id = "pr-modal-block";
      style.textContent = '[role="dialog"]{display:none !important}';
      host.appendChild(style);
      return true;
    };
    if (!inject()) new MutationObserver(inject).observe(document, { childList: true, subtree: true });
  });
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await expectRouteContent(page, ROUTES[0], errors);
  await page.getByRole("button", { name: action.groupZh, exact: true }).first().click();
  await page
    .getByRole("button", { name: action.labelZh, exact: true })
    .or(page.getByRole("button", { name: action.label, exact: true }))
    .first()
    .click();
  await expect(expectActionDialog(page, action, errors)).rejects.toThrow();
  record("negative", true);
});

test("prod: negative 注入 chunk 崩溃必须红灯（pageerror 不再被白名单吞掉）", async ({ browser }, testInfo) => {
  annotate(testInfo, "negative");
  const { page, errors } = await openAuthenticated(browser);
  await page.goto(BASE + "/campaigns", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    setTimeout(() => {
      throw new Error("Loading chunk 123 failed");
    }, 150);
  });
  const campaigns = ROUTES.find((r) => r.path === "/campaigns")!;
  await expect(expectRouteContent(page, campaigns, errors)).rejects.toThrow(/pageerror/);
  record("negative", true);
});

// ---------------------------------------------------------------------------
// 登录页（未鉴权）：应以登录表单渲染，不是 500/404。
// ---------------------------------------------------------------------------
test("prod: /login 渲染登录表单", async ({ browser }) => {
  const ctx = await browser.newContext({}); // 无会话 → 未登录
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  const res = await page.goto(BASE + "/login", { waitUntil: "domcontentloaded" });
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "管理员登录", exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('input[type="password"]')).toBeVisible();
  expect(errors).toEqual([]); // pageerror 也适用于登录页
  await page.screenshot({ path: path.join(SHOT_DIR, "login.png") });
});
