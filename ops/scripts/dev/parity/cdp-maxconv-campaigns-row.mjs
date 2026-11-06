// cdp-maxconv-campaigns-row.mjs — 补 f08 hover / f09 选中 / f10 双击，跳过零高行；并抓 daterange 日历结构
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

// ---- 抓 daterange 日历（打开） ----
try {
  // 每个可用 th 列的 set，定位 picker 输入
  await page.locator("input").filter({ hasValue: / - / }).first().click({ timeout: 5000 });
  await page.waitForTimeout(1000);
  const cal = await page.evaluate(() => {
    const panels = Array.from(document.querySelectorAll("[class*=picker-panel], [class*=calendar], [class*=picker]"))
      .filter((e) => {
        const r = e.getBoundingClientRect();
        return r.height > 100 && r.width > 100;
      })
      .slice(0, 4)
      .map((e) => {
        const r = e.getBoundingClientRect();
        const months = Array.from(
          document.querySelectorAll(".ant-picker-header-view, [class*=header-view], .mcui-picker-header-view"),
        )
          .map((m) => (m.innerText || "").trim().replace(/\s+/g, " "))
          .slice(0, 2);
        const cells = Array.from(document.querySelectorAll("[class*=cell], td"))
          .filter((c) => c.getBoundingClientRect().height > 10)
          .slice(0, 8)
          .map((c) => (c.innerText || "").trim())
          .filter(Boolean);
        return {
          cls: (e.className || "").toString().slice(0, 80),
          box: `${Math.round(r.width)}x${Math.round(r.height)}`,
          months,
          cells,
        };
      });
    const body = {
      todayBtn: !!document.querySelector("[class*=today]"),
      footerBtns: Array.from(document.querySelectorAll("[class*=picker] button, [class*=footer] button"))
        .map((b) => (b.innerText || "").trim())
        .filter(Boolean)
        .slice(0, 8),
      inputs: Array.from(document.querySelectorAll("input"))
        .map((i) => ({ ph: i.placeholder || "", v: i.value, cls: (i.className || "").toString().slice(0, 40) }))
        .filter((x) => x.cls.includes("picker") || x.v)
        .slice(0, 4),
    };
    return { panels, body };
  });
  fs.writeFileSync(path.join(DOM, "campaigns-daterange-calendar.json"), JSON.stringify(cal, null, 1));
  await shot("f04b-campaigns-daterange-calendar");
  console.log("CAL:", JSON.stringify(cal).slice(0, 900));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(600);
} catch (e) {
  log.push({ step: "calendar", err: e.message.slice(0, 160) });
}

// ---- 行交互：挑第一个 height>5 的行 ----
try {
  const tc = await page.locator("table tbody tr").count();
  let row = null;
  for (let i = 0; i < tc; i++) {
    const b = await page.locator("table tbody tr").nth(i).boundingBox();
    if (b && b.height > 5) {
      row = page.locator("table tbody tr").nth(i);
      console.log("TARGET_ROW", i);
      break;
    }
  }
  log.push({ step: "rows", count: tc, targeted: row ? "yes" : "no" });
  if (row) {
    await row.hover({ timeout: 8000 });
    await page.waitForTimeout(500);
    const hover = await page.evaluate(() => {
      const tr = document.querySelector("table tbody tr");
      const all = Array.from(document.querySelectorAll("table tbody tr")).find(
        (x) => x.getBoundingClientRect().height > 5,
      );
      const cs = getComputedStyle(all);
      const tds = Array.from(all.querySelectorAll("td"))
        .slice(0, 3)
        .map((t) => getComputedStyle(t).backgroundColor);
      let shadow = cs.boxShadow,
        bg = cs.backgroundColor;
      return {
        bg,
        tds,
        shadow,
        specBg: getComputedStyle(all).getPropertyValue("background-color"),
        class: (all.className || "").toString(),
      };
    });
    log.push({ step: "hover-colors", hover });
    await shot("f08-campaigns-row-hover");

    const cbs = row.locator("input[type=checkbox]");
    if (await cbs.count()) {
      const cb = cbs.first();
      await cb.scrollIntoViewIfNeeded().catch(() => {});
      await cb.check({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(700);
      await shot("f09-campaigns-row-selected");
      const bulk = await page.evaluate(() =>
        Array.from(document.querySelectorAll("button,[role=button]"))
          .map((b) => (b.innerText || "").trim().replace(/\s+/g, " "))
          .filter((t) => t && /delete|archive|edit|group|copy|duplicate|move|批量|复制|删除/i.test(t))
          .slice(0, 20),
      );
      log.push({ step: "bulk-actions", bulk });
      console.log("BULK:", JSON.stringify(bulk));
    } else {
      log.push({ step: "checkbox", found: false });
    }

    await row.dblclick({ timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(2500);
    await shot("f10-campaigns-row-dblclick");
    const detail = await page.evaluate(() => ({
      url: location.href,
      headings: Array.from(document.querySelectorAll("h1,h2,h3,.modal-title,[class*=drawer] h1"))
        .map((e) => (e.innerText || "").trim())
        .filter(Boolean)
        .slice(0, 10),
      tabs: Array.from(document.querySelectorAll("[role=tab],[class*=tab]"))
        .map((e) => (e.innerText || "").trim())
        .filter(Boolean)
        .slice(0, 20),
      bodySnippet: (document.body.innerText || "").trim().replace(/\s+/g, " ").slice(0, 1600),
    }));
    fs.writeFileSync(path.join(DOM, "campaign-detail.json"), JSON.stringify(detail, null, 1));
    console.log("DETAIL:", detail.url, "headings:", JSON.stringify(detail.headings));
  }
} catch (e) {
  log.push({ step: "row", err: e.message.slice(0, 200) });
}

fs.writeFileSync(path.join(DOM, "campaigns-row-log.json"), JSON.stringify(log, null, 1));
console.log("--- err ---", JSON.stringify(log.filter((x) => x.err)));
await browser.close();
