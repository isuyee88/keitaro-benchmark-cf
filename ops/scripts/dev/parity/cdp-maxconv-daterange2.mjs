// cdp-maxconv-daterange2.mjs — 用 JS 定位非 search 的日期输入，点击打开日历并截帧（只读）
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const SHOTS = "tmp/parity-maxconv/shots";
const DOM = "tmp/parity-maxconv/dom";
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(DOM, { recursive: true });

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const pages = browser.contexts().flatMap((c) => c.pages());
const page = pages.find((p) => p.url().includes("app.maxconv.com"));
if (!page) {
  console.log("NO_APP_TAB");
  await browser.close();
  process.exit(1);
}
await page.bringToFront();
await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
const log = [];

await page.goto("https://app.maxconv.com/app/campaigns", { waitUntil: "domcontentloaded", timeout: 30000 });
for (let i = 0; i < 14; i++) {
  if ((await page.locator("table th").count()) > 0) break;
  await page.waitForTimeout(1000);
}
await page.waitForTimeout(800);

try {
  // JS 找到 value 含 " - " 的日期输入并返回其 DOM 位置
  const target = await page.evaluate(() => {
    const ins = Array.from(document.querySelectorAll("input"));
    const date = ins.find((i) => /^\d{4}-\d{2}-\d{2}/.test(i.value || ""));
    if (!date) return null;
    const r = date.getBoundingClientRect();
    return {
      x: Math.round(r.x + r.width / 2),
      y: Math.round(r.y + r.height / 2),
      w: Math.round(r.width),
      val: date.value,
    };
  });
  log.push({ target });
  console.log("TARGET:", JSON.stringify(target));
  if (target) {
    await page.mouse.click(target.x, target.y);
    await page.waitForTimeout(900);
    await page.screenshot({ path: path.join(SHOTS, "f04-campaigns-daterange-calendar.png") });
    log.push({ frame: "f04-campaigns-daterange-calendar", url: page.url() });
    console.log("SHOT f04-campaigns-daterange-calendar");
    const cal = await page.evaluate(() => {
      const panels = Array.from(document.querySelectorAll("[class*=picker],[class*=calendar]"))
        .filter((e) => {
          const r = e.getBoundingClientRect();
          return r.width > 150 && r.height > 150 && getComputedStyle(e).visibility !== "hidden";
        })
        .slice(0, 3)
        .map((e) => {
          const r = e.getBoundingClientRect();
          const months = Array.from(e.querySelectorAll("[class*=header-view],[class*=month]"))
            .map((m) => (m.innerText || "").trim().replace(/\s+/g, " "))
            .filter(Boolean)
            .slice(0, 3);
          const weekdays = Array.from(e.querySelectorAll("[class*=weekday],thead th"))
            .map((m) => (m.innerText || "").trim())
            .filter(Boolean)
            .slice(0, 8);
          return {
            cls: (e.className || "").toString().slice(0, 90),
            box: `${Math.round(r.width)}x${Math.round(r.height)}`,
            months,
            weekdays,
            today: e.querySelectorAll("[class*=today]").length,
          };
        });
      const presets = Array.from(document.querySelectorAll("button,a,[class*=preset],[class*=quick]"))
        .map((e) => (e.innerText || "").trim().replace(/\s+/g, " "))
        .filter((t) => t && t.length < 28 && /day|week|month|today|yesterday|custom|range|周|月|日/i.test(t))
        .slice(0, 30);
      const footBtns = Array.from(document.querySelectorAll("[class*=footer] button,[class*=picker] button"))
        .map((b) => (b.innerText || "").trim())
        .filter(Boolean)
        .slice(0, 10);
      return { panels, presets, footBtns };
    });
    fs.writeFileSync(path.join(DOM, "campaigns-daterange-calendar.json"), JSON.stringify(cal, null, 1));
    console.log("CAL:", JSON.stringify(cal).slice(0, 1200));
  }
} catch (e) {
  log.push({ step: "daterange", err: e.message.slice(0, 200) });
}

fs.writeFileSync(path.join(DOM, "daterange2-log.json"), JSON.stringify(log, null, 1));
console.log("--err--", JSON.stringify(log.filter((x) => x.err)));
await browser.close();
