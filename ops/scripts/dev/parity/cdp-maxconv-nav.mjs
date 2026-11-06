// cdp-maxconv-nav.mjs — 读取 app.maxconv.com 当前页导航结构（只读）
import { chromium } from "playwright";
const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const pages = browser.contexts().flatMap((c) => c.pages());
const page = pages.find((p) => p.url().includes("app.maxconv.com"));
if (!page) {
  console.log("NO_APP_TAB");
  await browser.close();
  process.exit(1);
}
await page.bringToFront();
await page.waitForTimeout(1500);

const info = await page.evaluate(() => {
  const out = { url: location.href, title: document.title, texts: [], links: [], buttons: [] };
  // 尝试常见的侧栏/导航容器
  const navSel = ["nav", '[class*="sidebar"]', '[class*="nav"]', '[class*="menu"]', "aside"];
  const seen = new Set();
  navSel.forEach((sel) => {
    document.querySelectorAll(sel).forEach((el) => {
      const t = (el.innerText || "").trim();
      if (t && t.length < 3000 && !seen.has(t)) {
        seen.add(t);
        out.texts.push({ sel, text: t.slice(0, 1200) });
      }
    });
  });
  document.querySelectorAll("a[href]").forEach((a) => {
    const t = (a.innerText || "").trim();
    if (t) out.links.push({ t: t.slice(0, 60), href: a.getAttribute("href") });
  });
  document.querySelectorAll("button, [role=button]").forEach((b) => {
    const t = (b.innerText || "").trim();
    if (t) out.buttons.push(t.slice(0, 60));
  });
  return out;
});
console.log(JSON.stringify(info, null, 1).slice(0, 9000));
await browser.close();
