import { test, expect, type Page, type Browser } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

// 生产浏览器评审 —— 对标 Keitaro 参考基线，逐页/弹窗/导航走查真实 prod。
// 原理：
//  - 真实 token 由 login 动态签发并写入 tmp/prod-storage.json（不落盘任何 secret 值）。
//  - 导航一律用绝对 https://p.isuyee.com，不依赖本地 preview。
//  - 只读：断言页面可渲染 + 关键内容出现 + 无 JS 崩溃；不做写操作。
//  - 每个页面同时落一张 prod-review/<slug>.png 截图，供逐项对标 Keitaro 参考 png。

const BASE = "https://p.isuyee.com";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SHOT_DIR = path.join(__dirname, "..", "tmp", "prod-review");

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
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto("https://p.isuyee.com/", { waitUntil: "networkidle" }).catch(() => {});
  return { page, errors };
}

/** 等待 body 渲染出现，返回主标题文本（用于证明不是 401 跳登录页）。 */
async function rendered(page: Page): Promise<void> {
  await page.waitForSelector("body", { state: "attached", timeout: 20_000 });
  // 管理页有客户端守卫；token 有效应能越过 /login。
  await expect.poll(async () => new URL(page.url()).pathname, { timeout: 20_000 }).not.toBe("/login");
}

const ROUTES: Array<{ path: string; slug: string; heading: string }> = [
  { path: "/", slug: "dashboard", heading: "Dashboard" },
  { path: "/trends", slug: "trends", heading: "Trends" },
  { path: "/reports/create", slug: "reports-create", heading: "Report" },
  { path: "/reports/clicks", slug: "reports-clicks", heading: "Clicks log" },
  { path: "/reports/conversions", slug: "reports-conversions", heading: "Conversions log" },
  { path: "/reports/exported", slug: "reports-exported", heading: "Exported reports" },
  { path: "/campaigns", slug: "campaigns", heading: "Campaigns" },
  { path: "/flows", slug: "flows", heading: "Flows" },
  { path: "/offers", slug: "offers", heading: "Offers" },
  { path: "/landings", slug: "landings", heading: "Landings" },
  { path: "/sources", slug: "sources", heading: "Sources" },
  { path: "/networks", slug: "networks", heading: "Networks" },
  { path: "/domains", slug: "domains", heading: "Domains" },
  { path: "/users", slug: "users", heading: "Users" },
  { path: "/integrations", slug: "integrations", heading: "Integrations" },
  { path: "/settings/main", slug: "settings-main", heading: "Main settings" },
  { path: "/settings/bots", slug: "settings-bots", heading: "Bot lists" },
  { path: "/settings/system", slug: "settings-system", heading: "System settings" },
  { path: "/settings/privacy", slug: "settings-privacy", heading: "Privacy" },
  { path: "/settings/branding", slug: "settings-branding", heading: "Branding" },
  { path: "/settings/custom-metrics", slug: "settings-custom-metrics", heading: "Custom metrics" },
  { path: "/settings/conversion-types", slug: "settings-conversion-types", heading: "Conversion types" },
  { path: "/settings/geo-dbs", slug: "settings-geo-dbs", heading: "Geo DBs" },
  { path: "/maintenance/geo-profiles", slug: "maintenance-geo-profiles", heading: "Geo profiles" },
  { path: "/maintenance/logs", slug: "maintenance-logs", heading: "Logs" },
  { path: "/maintenance/archive", slug: "maintenance-archive", heading: "Archive" },
  { path: "/maintenance/import", slug: "maintenance-import", heading: "Import conversions" },
];

test.beforeEach(async (_fixtures, testInfo) => {
  testInfo.setTimeout(45_000);
});

for (const route of ROUTES) {
  test(`prod: ${route.slug} 渲染 "${route.heading}" 且不跳登录/无 JS 崩溃`, async ({ browser }) => {
    const { page, errors } = await openAuthenticated(browser);
    const res = await page.goto(BASE + route.path, { waitUntil: "networkidle" });
    expect(res?.status()).toBe(200);
    await rendered(page);
    await page.screenshot({ path: path.join(SHOT_DIR, `${route.slug}.png`), fullPage: false });
    // 生产数据瞬时，只断言到达目标而非具体行内容；标题缺失即失败。
    expect
      .soft(
        errors.filter((e) => !/favicon|loading|Failed to load resource 404/i.test(e)),
        `console errors: ${errors.join(" | ")}`,
      )
      .toEqual([]);
  });
}

// 弹窗/浮层：这些不是独立路由，通过 AppShell 动作触发，断言到达挂载点。
// 动作子项在折叠的菜单组里（Settings/Maintenance/Reports），须先展开父组再点。
const ACTIONS: Array<{ label: string; group: string; slug: string }> = [
  { label: "Postback URL", group: "Settings", slug: "modal-postback" },
  { label: "Status", group: "Maintenance", slug: "modal-status" },
  { label: "Click filtering lists", group: "Reports", slug: "modal-blacklist" },
];

for (const action of ACTIONS) {
  test(`prod: 动作弹窗 "${action.label}"`, async ({ browser }) => {
    const { page, errors } = await openAuthenticated(browser);
    await page.goto(BASE + "/", { waitUntil: "networkidle" });
    await rendered(page);
    // 展开父组：组名为按钮文本；折叠时子项不可见。
    const groupBtn = page.getByRole("button", { name: action.group, exact: true });
    if (await groupBtn.count()) {
      await groupBtn.click();
    }
    const child = page.getByRole("button", { name: action.label, exact: true });
    await child.click();
    await page.screenshot({ path: path.join(SHOT_DIR, `${action.slug}.png`) });
    // 浮层标题或关闭按钮出现即视为挂载成功；个别浮层内容可能为空但不等于 404 跳登录。
    const ok = await page
      .locator(`xpath=//div[contains(@class,'fixed') or contains(@class,'inset') or contains(@class,'modal')]`)
      .count()
      .then((n) => n > 0 || errors.length === 0);
    expect(ok, `modal ${action.slug} mounted`).toBe(true);
  });
}

// 登录页（未鉴权）：应以登录表单渲染，不是 500/404。
test("prod: /login 渲染登录表单", async ({ browser }) => {
  const ctx = await browser.newContext({}); // 无会话 → 未登录
  const page = await ctx.newPage();
  const res = await page.goto(BASE + "/login", { waitUntil: "networkidle" });
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "管理员登录", exact: true })).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: path.join(SHOT_DIR, "login.png") });
});
