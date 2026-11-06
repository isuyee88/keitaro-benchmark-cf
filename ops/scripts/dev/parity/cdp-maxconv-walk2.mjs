// cdp-maxconv-walk2.mjs — 对初次空路由重试，加长等待 + 兜底抓 body 主体文本（只读）。
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const OUT = "tmp/parity-maxconv/shots";
const OUT_JSON = "tmp/parity-maxconv/dom";
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(OUT_JSON, { recursive: true });

const ROUTES = [
  ["flows", "/app/flows"],
  ["offers", "/app/offers"],
  ["affiliate-networks", "/app/affiliate-networks"],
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
    const buttons = Array.from(document.querySelectorAll("button,[role=button]"))
      .map((b) => (b.innerText || "").trim())
      .filter(Boolean)
      .filter((t) => t.length < 40);
    const heading = txt("h1,h2,h3")[0] || "";
    // 兜底：主内容区文本
    const main = document.querySelector("main") || document.querySelector("#root") || document.body;
    const bodyText = (main ? main.innerText : "").trim().slice(0, 2500);
    return {
      url: location.href,
      heading,
      thCount: heads.length,
      heads: heads.slice(0, 25),
      buttons: buttons.slice(0, 30),
      bodyText,
    };
  });

for (const [slug, url] of ROUTES) {
  try {
    await page.goto(`https://app.maxconv.com${url}`, { waitUntil: "domcontentloaded", timeout: 25000 });
    // 轮询直到出现 th 或内容，最多 ~12s
    let info = await extract();
    for (let i = 0; i < 10 && info.thCount === 0 && info.bodyText === ""; i++) {
      await page.waitForTimeout(1200);
      info = await extract();
    }
    const shotPath = path.join(OUT, `walk-${slug}.png`);
    await page.screenshot({ path: shotPath, fullPage: false });
    fs.writeFileSync(path.join(OUT_JSON, `walk-${slug}.json`), JSON.stringify(info, null, 1));
    console.log(`[${slug}] ${info.url}  th=${info.thCount}  h=${info.heading}`);
    console.log(`   buttons=${JSON.stringify(info.buttons)}`);
    if (info.heads.length) console.log(`   heads=${JSON.stringify(info.heads)}`);
    else console.log(`   body: ${info.bodyText.slice(0, 300)}`);
  } catch (e) {
    console.log(`[${slug}] ERROR ${e.message}`);
  }
}
await browser.close();
