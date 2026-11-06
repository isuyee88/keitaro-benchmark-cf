// cdp-maxconv-walk.mjs — 逐路由驱动 app.maxconv.com，每页截帧 + 提取表格/过滤/分页结构（只读）。
// 不点击提交按钮 / 不改表单 / 不修改数据。仅导航 + 读 DOM。
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const ROOT = "https://app.maxconv.com/app";
const OUT = "tmp/parity-maxconv/shots";
const OUT_JSON = "tmp/parity-maxconv/dom";
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(OUT_JSON, { recursive: true });

const ROUTES = [
  ["dashboard", "/app/dashboard"],
  ["campaigns", "/app/campaigns"],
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
];

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const pages = browser.contexts().flatMap((c) => c.pages());
let page = pages.find((p) => p.url().includes("app.maxconv.com"));
if (!page) {
  console.log("NO_APP_TAB");
  await browser.close();
  process.exit(1);
}
await page.bringToFront();

const extract = () =>
  page.evaluate(() => {
    const txt = (sel) =>
      Array.from(document.querySelectorAll(sel))
        .map((e) => (e.innerText || "").trim())
        .filter(Boolean);
    const heads = txt("th");
    // 尝试定位表格容器与过滤/搜索/分页/导出入口
    const buttons = Array.from(document.querySelectorAll("button,[role=button]"))
      .map((b) => (b.innerText || "").trim())
      .filter(Boolean)
      .filter((t) => t.length < 40);
    const inputs = Array.from(document.querySelectorAll("input"))
      .map((i) => {
        const ph = i.placeholder || i.getAttribute("aria-label") || "";
        return ph ? ph.slice(0, 60) : null;
      })
      .filter(Boolean);
    return {
      heading: txt("h1,h2,h3")[0] || "",
      thCount: heads.length,
      heads: heads.slice(0, 25),
      buttons: buttons.slice(0, 30),
      inputs: inputs.slice(0, 15),
    };
  });

for (const [slug, url] of ROUTES) {
  try {
    await page.goto(ROOT === "" ? url : `https://app.maxconv.com${url.replace("/app", "/app")}`, {
      waitUntil: "domcontentloaded",
      timeout: 25000,
    });
    // 等应用 SPA 渲染主容器
    await page.waitForTimeout(2500);
    const shotPath = path.join(OUT, `walk-${slug}.png`);
    await page.screenshot({ path: shotPath, fullPage: false });
    const info = await extract();
    fs.writeFileSync(path.join(OUT_JSON, `walk-${slug}.json`), JSON.stringify(info, null, 1));
    console.log(`[${slug}] ${page.url()}  th=${info.thCount}  heads=${JSON.stringify(info.heads)}`);
    console.log(`   buttons=${JSON.stringify(info.buttons)}`);
    console.log(`   inputs=${JSON.stringify(info.inputs)}`);
  } catch (e) {
    console.log(`[${slug}] ERROR ${e.message}`);
  }
}
await browser.close();
