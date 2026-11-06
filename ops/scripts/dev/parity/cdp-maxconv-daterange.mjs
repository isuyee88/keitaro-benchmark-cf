// cdp-maxconv-daterange.mjs — 补 daterange 日历帧 + 预设枚举（目标：MM对MM的时间/日历组件 A1）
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
const shot = async (n) => {
  await page.screenshot({ path: path.join(SHOTS, `${n}.png`) });
  log.push({ frame: n, url: page.url() });
  console.log("SHOT", n);
};

await page.goto("https://app.maxconv.com/app/campaigns", { waitUntil: "domcontentloaded", timeout: 30000 });
for (let i = 0; i < 14; i++) {
  if ((await page.locator("table th").count()) > 0) break;
  await page.waitForTimeout(1000);
}
await page.waitForTimeout(800);

try {
  // Ant RangePicker 输入框 value 形如 "2026-11-05 00:00 - 2026-11-05 23:59"
  const dp = page
    .locator("input")
    .filter({ hasValue: / \d{2}:\d{2}/ })
    .first();
  if (await dp.count()) {
    await dp.click({ timeout: 6000 });
    await page.waitForTimeout(900);
    await shot("f04-campaigns-daterange-calendar");
    const cal = await page.evaluate(() => {
      // 打开状态下，面板容器
      const panels = Array.from(document.querySelectorAll("[class*=picker], [class*=calendar]"))
        .filter((e) => {
          const r = e.getBoundingClientRect();
          return r.width > 150 && r.height > 150;
        })
        .slice(0, 3)
        .map((e) => {
          const r = e.getBoundingClientRect();
          const months = Array.from(e.querySelectorAll("[class*=header-view], [class*=is-mode], [class*=month-text]"))
            .map((m) => (m.innerText || "").trim().replace(/\s+/g, " "))
            .filter(Boolean)
            .slice(0, 4);
          const todayCells = Array.from(e.querySelectorAll("[class*=today]")).length;
          const cells = Array.from(e.querySelectorAll("[class*=cell]"))
            .slice(0, 14)
            .map((c) => ({ t: (c.innerText || "").trim(), cls: (c.className || "").toString().slice(0, 60) }));
          return {
            cls: (e.className || "").toString().slice(0, 90),
            box: `${Math.round(r.width)}x${Math.round(r.height)}`,
            months,
            todayCells,
            cells,
          };
        });
      // 快捷预设(RangePicker 常见有 bottom panel 或顶部 may have presets)
      const presets = Array.from(
        document.querySelectorAll("button, a, [class*=preset], [class*=quick], [role=tab], li"),
      )
        .map((e) => ({
          t: (e.innerText || "").trim().replace(/\s+/g, " "),
          cls: (e.className || "").toString().slice(0, 50),
        }))
        .filter(
          (x) => x.t && x.t.length < 26 && /day|week|month|today|yesterday|custom|range|周|月|日|自定义|近/i.test(x.t),
        )
        .slice(0, 30);
      const head = Array.from(document.querySelectorAll(".mcui-picker-input, [class*=picker-input]")).map((e) =>
        (e.innerText || "").trim().replace(/\s+/g, " "),
      );
      return {
        panels,
        presets,
        head,
        rangeTabs: Array.from(document.querySelectorAll("[class*=range]")).map((e) =>
          (e.className || "").toString().slice(0, 60),
        ),
      };
    });
    fs.writeFileSync(path.join(DOM, "campaigns-daterange-calendar.json"), JSON.stringify(cal, null, 1));
    console.log("CAL:", JSON.stringify(cal).slice(0, 1600));
  } else {
    log.push({ step: "daterange-input", found: false });
  }
} catch (e) {
  log.push({ step: "daterange", err: e.message.slice(0, 200) });
}

fs.writeFileSync(path.join(DOM, "daterange-log.json"), JSON.stringify(log, null, 1));
console.log("--err--", JSON.stringify(log.filter((x) => x.err)));
await browser.close();
