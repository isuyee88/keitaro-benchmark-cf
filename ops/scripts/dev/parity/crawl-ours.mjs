// crawl-ours.mjs —— 逐页采集我方站点（p.isuyee.com）全路由语料。
// 关键：p.isuyee.com 走代理会冲突（ERR_CONNECTION_CLOSED），故用 Playwright 无代理直连；
//       登录态从现有已登录 Edge 标签的 localStorage(admin.token) 注入。
// 用法：node ops/scripts/dev/parity/crawl-ours.mjs   （需 Edge --remote-debugging-port=9222 且已登录，用于取 token）
// 输出：tmp/parity-corpus/ours/<slug>.{png,json,txt,console.json} + index.json
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { COLLECT } from "./parity-crawl-lib.mjs";

const CDP = process.env.CDP_URL || "http://127.0.0.1:9222";
const OUT = process.env.OURS_OUT || "tmp/parity-corpus/ours";
const BASE = "https://p.isuyee.com";
// 路由源自 AppShell.tsx NAV 权威菜单树（含分组子项），不猜路径。
const ROUTES = [
  ["dashboard", "/"],
  ["campaigns", "/campaigns"],
  ["campaign-new", "/campaigns/new"],
  ["flows", "/flows"],
  ["landings", "/landings"],
  ["landing-new", "/landings/new"],
  ["sources", "/sources"],
  ["source-new", "/sources/new"],
  ["networks", "/networks"],
  ["network-new", "/networks/new"],
  ["offers", "/offers"],
  ["offer-new", "/offers/new"],
  ["domains", "/domains"],
  ["groups", "/groups"],
  ["reports-create", "/reports/create"],
  ["reports-clicks", "/reports/clicks"],
  ["reports-conversions", "/reports/conversions"],
  ["reports-exported", "/reports/exported"],
  ["trends", "/trends"],
  ["users", "/users"],
  ["user-new", "/users/new"],
  ["settings-main", "/settings/main"],
  ["settings-bots", "/settings/bots"],
  ["settings-system", "/settings/system"],
  ["settings-privacy", "/settings/privacy"],
  ["settings-branding", "/settings/branding"],
  ["settings-appearance", "/settings/appearance"],
  ["settings-custom-metrics", "/settings/custom-metrics"],
  ["settings-conversion-types", "/settings/conversion-types"],
  ["settings-geo-dbs", "/settings/geo-dbs"],
  ["maintenance-geo-profiles", "/maintenance/geo-profiles"],
  ["maintenance-logs", "/maintenance/logs"],
  ["maintenance-archive", "/maintenance/archive"],
  ["maintenance-import", "/maintenance/import"],
  ["integrations", "/integrations"],
];
// 侧栏弹窗动作（NAV action 子项）：展开父组后点 data-testid=app-nav-action-*。
const MODALS = [
  ["modal-blacklist", "reports", "blacklist"],
  ["modal-postback", "settings", "postback"],
  ["modal-status", "maintenance", "status"],
  ["modal-simulate", "maintenance", "simulate"],
  ["modal-delete", "maintenance", "delete"],
];

async function readToken() {
  try {
    const tabs = await (await fetch(`${CDP}/json`)).json();
    const t = tabs.find((x) => x.type === "page" && (x.url || "").startsWith(BASE));
    if (!t) return null;
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener("open", r, { once: true }));
    const val = await new Promise((res) => {
      const h = ({ data }) => {
        const m = JSON.parse(data.toString());
        if (m.id === 1) {
          ws.removeEventListener("message", h);
          res(m.result?.result?.value ?? null);
        }
      };
      ws.addEventListener("message", h);
      ws.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: { expression: "localStorage.getItem('admin.token')", returnByValue: true },
        }),
      );
    });
    ws.close();
    return val;
  } catch {
    return null;
  }
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const token = await readToken();
  console.log(`[ours] token ${token ? "acquired" : "MISSING（需先登录 Edge）"}`);
  // 无代理直连，规避 p.isuyee.com 代理冲突。
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  await ctx.addInitScript((t) => {
    if (t) localStorage.setItem("admin.token", t);
  }, token);
  // 屏蔽 analytics beacon（CF Insights）减噪提速；保留图片/字体以保证截图布局真实。
  await ctx.route("**/*", (route) => {
    if (route.request().url().includes("cloudflareinsights.com")) return route.abort();
    return route.continue();
  });
  const page = await ctx.newPage();
  const consoleMsgs = [];
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning")
      consoleMsgs.push({ type: m.type(), text: m.text().slice(0, 300) });
  });
  const index = [];
  for (const [slug, route] of ROUTES) {
    consoleMsgs.length = 0;
    // 可断点续跑：已采过的页跳过（FORCE=1 强制重采）。
    if (!process.env.FORCE && existsSync(path.join(OUT, `${slug}.json`))) {
      index.push({ slug, route, cached: true });
      console.log(`[ours] ${slug} skip(cached)`);
      continue;
    }
    try {
      await page.goto(BASE + route, { waitUntil: "domcontentloaded", timeout: 45000 });
      await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
      await page
        .waitForFunction(() => (document.body.innerText || "").trim().length > 200, null, { timeout: 20000 })
        .catch(() => {});
      await page.waitForTimeout(2500);
      const data = await page.evaluate(COLLECT);
      // DOM 静默护栏：防 i18n 异步重渲染被早截（混语假阳性教训）。
      await page
        .evaluate(
          `new Promise(res=>{let t=setTimeout(done,900);const mo=new MutationObserver(()=>{clearTimeout(t);t=setTimeout(done,900)});function done(){try{mo.disconnect()}catch(e){}res(true)}mo.observe(document.documentElement,{childList:true,subtree:true,characterData:true})})`,
        )
        .catch(() => {});
      await page.screenshot({ path: path.join(OUT, `${slug}.png`), fullPage: true });
      writeFileSync(path.join(OUT, `${slug}.json`), JSON.stringify(data, null, 2));
      writeFileSync(path.join(OUT, `${slug}.txt`), (data?.bodyText || "") + "\n");
      writeFileSync(path.join(OUT, `${slug}.console.json`), JSON.stringify(consoleMsgs.slice(0, 50), null, 2));
      const row = {
        slug,
        route,
        title: data?.title,
        bodyLen: (data?.bodyText || "").length,
        tables: (data?.tables || []).length,
        errors: consoleMsgs.filter((m) => m.type === "error").length,
      };
      index.push(row);
      console.log(`[ours] ${slug} | ${row.title} | body=${row.bodyLen} tables=${row.tables} err=${row.errors}`);
    } catch (e) {
      index.push({ slug, route, error: String(e.message).slice(0, 200) });
      console.log(`[ours] ${slug} ERR ${e.message}`);
    }
  }
  // 弹窗动作采集（NAV action 子项）：展开父组 → 点动作 → 采弹窗 → Escape。
  for (const [slug, group, action] of MODALS) {
    consoleMsgs.length = 0;
    try {
      const grp = page.locator(`button[data-testid="app-nav-${group}"]`);
      if ((await grp.getAttribute("aria-expanded")) !== "true") await grp.click();
      await page.waitForTimeout(400);
      await page.locator(`button[data-testid="app-nav-action-${action}"]`).click({ timeout: 5000 });
      await page.waitForSelector("[role=dialog], .modal, [class*=modal]", { timeout: 8000 }).catch(() => {});
      await page.waitForTimeout(1200);
      const data = await page.evaluate(COLLECT);
      await page.screenshot({ path: path.join(OUT, `${slug}.png`), fullPage: true });
      writeFileSync(path.join(OUT, `${slug}.json`), JSON.stringify(data, null, 2));
      writeFileSync(path.join(OUT, `${slug}.txt`), (data?.bodyText || "") + "\n");
      index.push({
        slug,
        route: `action:${action}`,
        title: data?.title,
        dialogs: (data?.dialogs || []).length,
        bodyLen: (data?.bodyText || "").length,
      });
      console.log(`[ours] ${slug} | dialogs=${(data?.dialogs || []).length}`);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(500);
    } catch (e) {
      index.push({ slug, route: `action:${action}`, error: String(e.message).slice(0, 150) });
      console.log(`[ours] ${slug} ERR ${e.message}`);
    }
  }
  writeFileSync(
    path.join(OUT, "index.json"),
    JSON.stringify({ name: "ours", capturedAt: new Date().toISOString(), index }, null, 2),
  );
  await browser.close();
  console.log(`[ours] done → ${OUT} (${index.length} routes)`);
}
main().catch((e) => {
  console.error("[ours] fatal", e.message);
  process.exit(1);
});
