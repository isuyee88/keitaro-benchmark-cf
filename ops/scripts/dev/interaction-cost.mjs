#!/usr/bin/env node
// ops/scripts/dev/interaction-cost.mjs —— 交互成本基线（点击次数 + 鼠标移动距离）。
// 目标（用户验收口径）：同一业务逻辑的点击次数与鼠标移动范围要可测量、可回归，并逐步低于行业平均。
// 用法：
//   node ops/scripts/dev/interaction-cost.mjs --cdp http://127.0.0.1:9222 --base https://p.isuyee.com
//   （--cdp 指向已登录的浏览器调试端口；未登录时任务会停在 /login 并如实报失败）
// 输出：每任务 JSON + 汇总行（clicks / travelPx / 耗时）。阈值在拿到基线后再定，脚本本身不设通过线。
/* global window, addEventListener -- INSTRUMENT 经 page.addInitScript 在浏览器上下文执行 */
import { chromium } from "playwright";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const CDP = arg("cdp", "http://127.0.0.1:9222");
const BASE = arg("base", "https://p.isuyee.com");

// 只读任务：不改任何远端数据，只做导航 + 打开列表首行。
// 用 href 定位而不是可见文案：界面语言可切换（zh-CN/en-US），href 稳定。
const TASKS = [
  { name: "open-offers-from-campaigns", start: "/campaigns", target: "/offers" },
  // 报表是分组导航：需先展开分组再点子项，正好度量「同一业务逻辑的点击次数」。
  { name: "open-clicks-log-from-campaigns", start: "/campaigns", target: "/reports/clicks", group: "reports" },
  { name: "open-campaigns-from-offers", start: "/offers", target: "/campaigns" },
];

const INSTRUMENT = () => {
  window.__ic = { clicks: 0, travel: 0, last: null };
  addEventListener(
    "click",
    (event) => {
      if (event.isTrusted) window.__ic.clicks += 1;
    },
    true,
  );
  addEventListener("mousemove", (event) => {
    if (!event.isTrusted) return;
    const p = { x: event.clientX, y: event.clientY };
    const last = window.__ic.last;
    if (last) window.__ic.travel += Math.hypot(p.x - last.x, p.y - last.y);
    window.__ic.last = p;
  });
};

/** 用真实鼠标事件从 viewport 中心移动到元素中心，模拟人手路径（直线 + 少量抖动）。 */
async function travelTo(page, box) {
  const vp = page.viewportSize() ?? { width: 1280, height: 800 };
  const from = { x: vp.width / 2, y: vp.height / 2 };
  const to = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const steps = 24;
  await page.mouse.move(from.x, from.y);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const wobble = Math.sin(t * Math.PI) * 6;
    await page.mouse.move(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t + wobble);
  }
  return Math.hypot(to.x - from.x, to.y - from.y);
}

const browser = await chromium.connectOverCDP(CDP);
const context = browser.contexts()[0] ?? (await browser.newContext());
const results = [];

for (const task of TASKS) {
  const page = await context.newPage();
  await page.addInitScript(INSTRUMENT);
  await page.goto(`${BASE}${task.start}`, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForTimeout(1200);
  const started = Date.now();
  try {
    const link = page.locator(`a[href="${task.target}"]`).first();
    if (!(await link.isVisible().catch(() => false)) && task.group) {
      const toggle = page.locator(`[data-testid="app-nav-${task.group}"]`).first();
      const tb = await toggle.boundingBox();
      if (tb) await travelTo(page, tb);
      await toggle.click();
      await page.waitForTimeout(250);
    }
    await link.waitFor({ state: "visible", timeout: 15000 });
    const box = await link.boundingBox();
    const straight = box ? await travelTo(page, box) : 0;
    await link.click();
    await page.waitForURL(`**${task.target}**`, { timeout: 15000 });
    await page.waitForTimeout(600);
    const ic = await page.evaluate(() => window.__ic ?? { clicks: 0, travel: 0 });
    results.push({
      task: task.name,
      clicks: ic.clicks,
      travelPx: Math.round(ic.travel),
      straightPx: Math.round(straight),
      ms: Date.now() - started,
      ok: true,
    });
  } catch (error) {
    results.push({ task: task.name, ok: false, error: String(error.message ?? error).slice(0, 200) });
  }
  await page.close();
}

await browser.close().catch(() => {});
console.log(JSON.stringify({ base: BASE, tasks: results }, null, 1));
const ok = results.filter((r) => r.ok);
if (ok.length) {
  const clicks = ok.reduce((n, r) => n + r.clicks, 0);
  const travel = ok.reduce((n, r) => n + r.travelPx, 0);
  console.log(
    `summary: tasks=${ok.length}/${results.length} clicks=${clicks} travelPx=${travel} avgTravelPx=${Math.round(travel / ok.length)}`,
  );
}
process.exit(results.every((r) => r.ok) ? 0 : 1);
