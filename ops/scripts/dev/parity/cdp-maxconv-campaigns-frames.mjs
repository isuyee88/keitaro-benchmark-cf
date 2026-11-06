// cdp-maxconv-campaigns-frames.mjs — 补齐 Campaigns 页缺失帧：
// 日期范围下拉(f04) / ROI 排序正反(f06,f07) / 行 hover(f08) / 复选选中(f09) / 双击详情(f10)
// 只读：不点 Create/Archive/Delete。前置断言 ROI 表头存在，否则记录诊断信息后退出。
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
const shot = async (name) => {
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false });
  log.push({ frame: name, url: page.url() });
  console.log("SHOT", name);
};

// ---- 导航 + 等待表头 ----
await page.goto("https://app.maxconv.com/app/campaigns", { waitUntil: "domcontentloaded", timeout: 30000 });
for (let i = 0; i < 14; i++) {
  const n = await page
    .locator("table th")
    .count()
    .catch(() => 0);
  if (n > 0) break;
  await page.waitForTimeout(1000);
}
await page.waitForTimeout(800);

const diag = await page.evaluate(() => {
  const ths = Array.from(document.querySelectorAll("table th")).map((e) =>
    (e.innerText || "").trim().replace(/\s+/g, " "),
  );
  const btns = Array.from(document.querySelectorAll("button,[role=button]"))
    .map((b) => (b.innerText || "").trim().replace(/\s+/g, " "))
    .filter(Boolean)
    .slice(0, 60);
  const dateish = Array.from(document.querySelectorAll("*"))
    .filter(
      (e) =>
        e.children.length === 0 &&
        /^\s*(Today|Yesterday|Last \d+ (days?|weeks?|months?)|This (week|month)|Custom|.+ - .+)\s*$/i.test(
          e.innerText || "",
        ),
    )
    .slice(0, 12)
    .map((e) => ({
      text: (e.innerText || "").trim(),
      tag: e.tagName,
      cls: (e.className || "").toString().slice(0, 90),
    }));
  const dateInputs = Array.from(document.querySelectorAll("input"))
    .map((i) => ({
      ph: i.placeholder || "",
      cls: (i.className || "").toString().slice(0, 90),
      val: i.value,
    }))
    .filter((x) => x.ph || x.val);
  const rows = Array.from(document.querySelectorAll("table tbody tr"))
    .slice(0, 5)
    .map((tr) => {
      const r = tr.getBoundingClientRect();
      return {
        h: Math.round(r.height),
        w: Math.round(r.width),
        cells: tr.querySelectorAll("td").length,
        txt: (tr.innerText || "").trim().replace(/\s+/g, " ").slice(0, 80),
      };
    });
  return { url: location.href, ths, btns, dateish, dateInputs, rows };
});
fs.writeFileSync(path.join(DOM, "campaigns-diag.json"), JSON.stringify(diag, null, 1));
console.log("THS:", JSON.stringify(diag.ths));
console.log("DATEISH:", JSON.stringify(diag.dateish));
console.log("DATEINPUTS:", JSON.stringify(diag.dateInputs));
console.log("ROWS:", JSON.stringify(diag.rows));
console.log("BTNS:", JSON.stringify(diag.btns.slice(0, 40)));

const hasRoi = diag.ths.some((t) => /^ROI$/i.test(t));
if (!hasRoi) {
  log.push({ step: "assert-roi", ok: false });
  fs.writeFileSync(path.join(DOM, "campaigns-frames-log.json"), JSON.stringify(log, null, 1));
  await browser.close();
  process.exit(2);
}

// ---- f04 日期范围下拉 ----
try {
  let opened = false;
  // 优先：文本匹配日期预设
  for (const pat of [/^Last 7 days$/i, /^Last 30 days$/i, /^Today$/i, /last \d+ day/i, /\d{4}-\d{2}-\d{2}/]) {
    const el = page.getByText(pat).first();
    if (await el.count().catch(() => 0)) {
      await el.click({ timeout: 5000 }).catch(() => {});
      opened = true;
      break;
    }
  }
  if (!opened) {
    // 退路：点右上角带日历图标的控件
    const cand = page.locator("[class*=picker], [class*=daterange], [class*=date-picker], button:has(svg)").first();
    if (await cand.count().catch(() => 0)) {
      await cand.click({ timeout: 5000 }).catch(() => {});
      opened = true;
    }
  }
  await page.waitForTimeout(1000);
  if (opened) {
    await shot("f04-campaigns-daterange-open");
    const presets = await page.evaluate(() => {
      const out = new Set();
      document.querySelectorAll("button,li,[role=menuitem],[class*=preset],[class*=quick]").forEach((e) => {
        const t = (e.innerText || "").trim().replace(/\s+/g, " ");
        if (t && t.length < 40 && /day|week|month|today|yesterday|custom|range|季|天|周|月/i.test(t)) out.add(t);
      });
      return Array.from(out).slice(0, 40);
    });
    log.push({ step: "daterange", opened: true, presets });
    console.log("PRESETS:", JSON.stringify(presets));
    await page.keyboard.press("Escape");
    await page.waitForTimeout(600);
  } else {
    log.push({ step: "daterange", opened: false });
  }
} catch (e) {
  log.push({ step: "daterange", err: e.message.slice(0, 160) });
}

// ---- f06/f07 ROI 排序（两次点击，正/反） ----
try {
  const idx = diag.ths.findIndex((t) => /^ROI$/i.test(t));
  const roi = page.locator("table th").nth(idx);
  await roi.click({ timeout: 8000 });
  await page.waitForTimeout(1200);
  await shot("f06-campaigns-sort-roi");
  const firstVals = await page.evaluate(() => {
    const i = Array.from(document.querySelectorAll("table th")).findIndex((th) =>
      /^ROI$/i.test((th.innerText || "").trim()),
    );
    return Array.from(document.querySelectorAll("table tbody tr"))
      .slice(0, 5)
      .map((tr) => {
        const td = tr.querySelectorAll("td")[i];
        return td ? (td.innerText || "").trim() : "";
      });
  });
  log.push({ step: "sort1", firstVals });
  await roi.click({ timeout: 8000 });
  await page.waitForTimeout(1200);
  await shot("f07-campaigns-sort-roi-desc");
  const firstVals2 = await page.evaluate(() => {
    const i = Array.from(document.querySelectorAll("table th")).findIndex((th) =>
      /^ROI$/i.test((th.innerText || "").trim()),
    );
    return Array.from(document.querySelectorAll("table tbody tr"))
      .slice(0, 5)
      .map((tr) => {
        const td = tr.querySelectorAll("td")[i];
        return td ? (td.innerText || "").trim() : "";
      });
  });
  log.push({ step: "sort2", firstVals: firstVals2 });
  console.log("SORT1:", JSON.stringify(firstVals), " SORT2:", JSON.stringify(firstVals2));
} catch (e) {
  log.push({ step: "sort", err: e.message.slice(0, 160) });
}

// ---- f08 行 hover / f09 选中 / f10 双击详情 ----
try {
  const rowN = await page.locator("table tbody tr").count();
  log.push({ step: "rows", count: rowN });
  if (rowN > 0) {
    const row = page.locator("table tbody tr").first();
    const box = await row.boundingBox();
    log.push({ step: "row-box", box });
    if (box && box.height > 5) {
      await row.hover({ timeout: 8000 });
      await page.waitForTimeout(500);
      await shot("f08-campaigns-row-hover");
      // 计算 hover 后的行背景对比
      const hoverBg = await page.evaluate(() => {
        const tr = document.querySelector("table tbody tr");
        const cs = getComputedStyle(tr);
        const tds = Array.from(tr.querySelectorAll("td"))
          .slice(0, 3)
          .map((td) => getComputedStyle(td).backgroundColor);
        return { trBg: cs.backgroundColor, tdBg: tds };
      });
      log.push({ step: "hover-colors", hoverBg });

      const cb = row.locator("input[type=checkbox]").first();
      if (await cb.count().catch(() => 0)) {
        await cb.check({ timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(700);
        await shot("f09-campaigns-row-selected");
        const bulk = await page.evaluate(() => {
          return Array.from(document.querySelectorAll("button,[role=button]"))
            .map((b) => (b.innerText || "").trim().replace(/\s+/g, " "))
            .filter((t) => t && /delete|archive|edit|group|copy|duplicate|批量|复制|删除/i.test(t))
            .slice(0, 20);
        });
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
        bodySnippet: (document.body.innerText || "").trim().slice(0, 1500),
      }));
      fs.writeFileSync(path.join(DOM, "campaign-detail.json"), JSON.stringify(detail, null, 1));
      console.log("DETAIL url:", detail.url, "headings:", JSON.stringify(detail.headings));
      await page.keyboard.press("Escape").catch(() => {});
      await page.waitForTimeout(800);
    }
  }
} catch (e) {
  log.push({ step: "row", err: e.message.slice(0, 200) });
}

fs.writeFileSync(path.join(DOM, "campaigns-frames-log.json"), JSON.stringify(log, null, 1));
console.log("--- errors ---", JSON.stringify(log.filter((x) => x.err)));
await browser.close();
