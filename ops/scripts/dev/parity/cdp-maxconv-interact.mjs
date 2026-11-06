// cdp-maxconv-interact.mjs — 逐页交互 + 逐帧截图 + token 采样（只读：不点 Create/Archive/Delete 等破坏性动作）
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
  const p = path.join(SHOTS, `${name}.png`);
  await page.screenshot({ path: p, fullPage: false });
  log.push({ frame: name, url: page.url() });
  console.log("SHOT", name, page.url());
};

const goto = async (u) => {
  await page.goto(`https://app.maxconv.com${u}`, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForTimeout(2500);
  // 表格加载完成判定
  for (let i = 0; i < 8; i++) {
    const n = await page
      .locator("table th")
      .count()
      .catch(() => 0);
    if (n > 0) break;
    await page.waitForTimeout(1000);
  }
};

const clickText = async (text, opts = {}) => {
  const el = page.getByText(text, { exact: !!opts.exact }).first();
  if (await el.count()) {
    await el.click({ timeout: 4000 }).catch(() => {});
    await page.waitForTimeout(800);
    return true;
  }
  return false;
};

// ---------- 1. Dashboard ----------
await goto("/app/dashboard");
await shot("f01-dashboard");
// Customize metrics 弹窗
try {
  const btn = page.getByRole("button", { name: "Customize metrics" }).first();
  if (await btn.count()) {
    await btn.click();
    await page.waitForTimeout(900);
    await shot("f02-dashboard-customize-metrics");
  }
} catch (e) {
  log.push({ step: "customize", err: e.message.slice(0, 120) });
}

// ---------- 2. Campaigns ----------
await goto("/app/campaigns");
await shot("f03-campaigns-default");

// 日期范围下拉
try {
  const dateBtn = page.getByText("Last 7 days", { exact: true }).first();
  if (await dateBtn.count()) {
    await dateBtn.click();
    await page.waitForTimeout(800);
    await shot("f04-campaigns-daterange-open");
    const presets = await page.evaluate(() => {
      const els = Array.from(document.querySelectorAll("button,li,div[role=menuitem],a"));
      return els
        .map((e) => (e.innerText || "").trim())
        .filter((t) => t && t.length < 40 && /day|week|month|today|yesterday|custom|range/i.test(t))
        .slice(0, 40);
    });
    log.push({ step: "daterange-presets", presets });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
  }
} catch (e) {
  log.push({ step: "daterange", err: e.message.slice(0, 120) });
}

// Columns 下拉
try {
  const cols = page.getByRole("button", { name: "Columns" }).first();
  if (await cols.count()) {
    await cols.click();
    await page.waitForTimeout(800);
    await shot("f05-campaigns-columns-open");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
  }
} catch (e) {
  log.push({ step: "columns", err: e.message.slice(0, 120) });
}

// 排序：点 ROI 表头两次（反转）
try {
  const roi = page.locator("th", { hasText: /^ROI$/ }).first();
  if (await roi.count()) {
    await roi.click();
    await page.waitForTimeout(900);
    await shot("f06-campaigns-sort-roi");
    await roi.click();
    await page.waitForTimeout(900);
    await shot("f07-campaigns-sort-roi-desc");
  }
} catch (e) {
  log.push({ step: "sort", err: e.message.slice(0, 120) });
}

// 行 hover + 复选框选中态
try {
  const row = page.locator("tbody tr").nth(1);
  if (await row.count()) {
    await row.hover();
    await page.waitForTimeout(400);
    await shot("f08-campaigns-row-hover");
    const cb = row.locator("input[type=checkbox]").first();
    if (await cb.count()) {
      await cb.check().catch(() => {});
      await page.waitForTimeout(600);
      await shot("f09-campaigns-row-selected");
    }
    // 双击行 → 详情/编辑器
    await row.dblclick().catch(() => {});
    await page.waitForTimeout(2000);
    await shot("f10-campaigns-row-dblclick");
    const detailText = await page.evaluate(() => (document.body.innerText || "").slice(0, 1200));
    fs.writeFileSync(path.join(DOM, "campaign-detail.txt"), detailText);
    await page.goBack({ waitUntil: "domcontentloaded" }).catch(() => {});
    await page.waitForTimeout(1500);
  }
} catch (e) {
  log.push({ step: "row", err: e.message.slice(0, 120) });
}

// ---------- 3. 其它对象页 ----------
for (const [slug, u] of [
  ["flows", "/app/flows"],
  ["landers", "/app/landers"],
  ["offers", "/app/offers"],
  ["traffic-sources", "/app/traffic-sources"],
  ["affiliate-networks", "/app/affiliate-networks"],
  ["convs", "/app/convs"],
  ["postbacks", "/app/postbacks"],
  ["integrations", "/app/integrations"],
  ["bwlists", "/app/bwlists"],
  ["rules", "/app/rules"],
  ["events", "/app/events"],
  ["errors", "/app/logs"],
]) {
  await goto(u);
  await shot(`f20-${slug}`);
}

// ---------- 4. Conversions 列下拉 + 行 hover ----------
await goto("/app/convs");
try {
  const cols = page.getByRole("button", { name: "Columns" }).first();
  if (await cols.count()) {
    await cols.click();
    await page.waitForTimeout(800);
    await shot("f21-convs-columns-open");
    await page.keyboard.press("Escape");
  }
} catch (e) {
  log.push({ step: "convs-columns", err: e.message.slice(0, 120) });
}

// ---------- 5. token 采样 ----------
const tokens = await page.evaluate(() => {
  const pick = (el, props) => {
    if (!el) return null;
    const cs = getComputedStyle(el);
    const o = {};
    props.forEach((p) => (o[p] = cs[p]));
    const r = el.getBoundingClientRect();
    o._box = `${Math.round(r.width)}x${Math.round(r.height)} @${Math.round(r.x)},${Math.round(r.y)}`;
    return o;
  };
  const P = [
    "backgroundColor",
    "color",
    "fontSize",
    "fontWeight",
    "fontFamily",
    "borderColor",
    "borderRadius",
    "borderWidth",
    "padding",
    "height",
    "letterSpacing",
    "boxShadow",
  ];
  const q = (s) => document.querySelector(s);
  const byText = (sel, txt) =>
    Array.from(document.querySelectorAll(sel)).find((e) => (e.innerText || "").trim() === txt);
  const th = document.querySelector("table th");
  const td = document.querySelector("table tbody td");
  const tbodyRow = document.querySelector("table tbody tr");
  const navActive = Array.from(document.querySelectorAll("a[href]")).find(
    (a) => a.getAttribute("href") === location.pathname,
  );
  return {
    url: location.href,
    body: pick(document.body, P),
    topbarGuesses: Array.from(document.querySelectorAll("header, [class*=header], [class*=top]"))
      .slice(0, 4)
      .map((e) => ({ tag: e.tagName, cls: (e.className || "").toString().slice(0, 80), ...pick(e, P) })),
    sidebarGuesses: Array.from(document.querySelectorAll("nav, aside, [class*=sidebar]"))
      .slice(0, 4)
      .map((e) => ({ tag: e.tagName, cls: (e.className || "").toString().slice(0, 80), ...pick(e, P) })),
    navActive: navActive ? { text: navActive.innerText.trim(), ...pick(navActive, P) } : null,
    th: pick(th, P),
    th2: pick(document.querySelectorAll("table th")[3], P),
    td: pick(td, P),
    row: pick(tbodyRow, P),
    primaryBtn: pick(byText("button", "Create") || byText("button", "Add New"), P),
    secondaryBtn: pick(byText("button", "Columns") || byText("button", "Refresh"), P),
    sortableIcons: Array.from(document.querySelectorAll("table th"))
      .slice(0, 8)
      .map((e) => ({
        text: (e.innerText || "").trim().replace(/\s+/g, " ").slice(0, 30),
        html: e.innerHTML.slice(0, 160),
      })),
    fontsLoaded: Array.from(document.fonts ? document.fonts : [])
      .slice(0, 10)
      .map((f) => `${f.family} ${f.weight} ${f.style}`),
  };
});
fs.writeFileSync(path.join(DOM, "tokens.json"), JSON.stringify(tokens, null, 1));

// 表头/行 颜色（含 ROI/Profit 单元格文本色）
const cellColors = await page.evaluate(() => {
  const out = [];
  const ths = Array.from(document.querySelectorAll("table th"));
  ths.forEach((th) => {
    const cs = getComputedStyle(th);
    out.push({
      kind: "th",
      text: (th.innerText || "").trim().slice(0, 20),
      color: cs.color,
      bg: cs.backgroundColor,
      fs: cs.fontSize,
      fw: cs.fontWeight,
    });
  });
  const rows = Array.from(document.querySelectorAll("table tbody tr")).slice(0, 3);
  rows.forEach((tr, i) => {
    Array.from(tr.querySelectorAll("td"))
      .slice(0, 22)
      .forEach((td, j) => {
        const cs = getComputedStyle(td);
        const t = (td.innerText || "").trim().slice(0, 24);
        if (t)
          out.push({
            kind: "td",
            r: i,
            c: j,
            text: t,
            color: cs.color,
            bg: cs.backgroundColor,
            fs: cs.fontSize,
            fw: cs.fontWeight,
          });
      });
  });
  return out;
});
fs.writeFileSync(path.join(DOM, "cell-colors.json"), JSON.stringify(cellColors, null, 1));
fs.writeFileSync(path.join(DOM, "interact-log.json"), JSON.stringify(log, null, 1));

console.log("--- tokens ---");
console.log(JSON.stringify(tokens, null, 1).slice(0, 4000));
console.log("--- log ---");
console.log(JSON.stringify(log.filter((x) => x.err).slice(0, 10)));
await browser.close();
