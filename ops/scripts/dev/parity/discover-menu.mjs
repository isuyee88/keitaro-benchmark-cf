// discover-menu.mjs —— 先展开两端全部菜单组，提取真实导航 URL（不猜路由）。
// 用法：node ops/scripts/dev/parity/discover-menu.mjs
// 输出：tmp/parity-corpus/{ours,keitaro}/menu.json（text+href 全量导航）。
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { newTab, connectTarget, activate, waitContent, closeTab } from "./parity-crawl-lib.mjs";

const OUT = "tmp/parity-corpus";

async function readToken() {
  const tabs = await (await fetch("http://127.0.0.1:9222/json")).json();
  const t = tabs.find((x) => x.type === "page" && (x.url || "").startsWith("https://p.isuyee.com"));
  if (!t) return null;
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  const v = await new Promise((res) => {
    const h = ({ data }) => {
      const m = JSON.parse(data.toString());
      if (m.id === 1) {
        ws.removeEventListener("message", h);
        res(m.result?.result?.value);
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
  return v;
}

const GRAB = `(()=>{
  const vis=el=>{const r=el.getBoundingClientRect();const s=getComputedStyle(el);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'};
  const links=[...document.querySelectorAll('nav a, aside a, [class*=sidebar] a, [class*=nav] a, .accordion a, [class*=menu] a, a[href*="#!"]')]
    .filter(vis).map(a=>({text:(a.textContent||'').trim().replace(/\\s+/g,' ').slice(0,60),href:a.getAttribute('href')}))
    .filter(x=>x.href&&x.text&&x.href!=='#');
  const seen=new Set();const out=[];
  for(const l of links){const k=l.href+'|'+l.text;if(!seen.has(k)){seen.add(k);out.push(l)}}
  return out;
})()`;

async function discoverOurs() {
  const token = await readToken();
  const b = await chromium.launch({ headless: true });
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript((t) => {
    if (t) localStorage.setItem("admin.token", t);
  }, token);
  const p = await ctx.newPage();
  await p.goto("https://p.isuyee.com/", { waitUntil: "domcontentloaded", timeout: 45000 });
  await p.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
  await p.waitForTimeout(1500);
  // 展开所有可展开菜单组（aria-expanded=false 的按钮/链接），多轮直到无新增。
  for (let round = 0; round < 4; round++) {
    const expanded = await p.evaluate(() => {
      let n = 0;
      for (const el of document.querySelectorAll(
        '[aria-expanded="false"], button[class*=group], [class*=submenu] > button, nav button',
      )) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          el.click();
          n++;
        }
      }
      return n;
    });
    await p.waitForTimeout(700);
    if (!expanded) break;
  }
  const links = await p.evaluate(GRAB);
  mkdirSync(`${OUT}/ours`, { recursive: true });
  writeFileSync(`${OUT}/ours/menu.json`, JSON.stringify(links, null, 2));
  console.log(`[ours-menu] ${links.length} links`);
  links.forEach((l) => console.log("  ", l.text, "=>", l.href));
  await b.close();
}

async function discoverKeitaro() {
  const tab = await newTab("https://demo.keitaro.io/admin/?login=admin&password=demo");
  const c = await connectTarget(tab.id);
  await activate(c);
  await waitContent(c, 2500);
  for (let round = 0; round < 4; round++) {
    const n = await c
      .send("Runtime.evaluate", {
        expression: `(()=>{let n=0;for(const el of document.querySelectorAll('button.accordion-button[aria-expanded="false"], [aria-expanded="false"]')){const r=el.getBoundingClientRect();if(r.width>0&&r.height>0){el.click();n++}}return n})()`,
        returnByValue: true,
      })
      .then((r) => r?.result?.value || 0);
    await new Promise((r) => setTimeout(r, 700));
    if (!n) break;
  }
  const links = await c
    .send("Runtime.evaluate", { expression: GRAB, returnByValue: true })
    .then((r) => r?.result?.value || []);
  mkdirSync(`${OUT}/keitaro`, { recursive: true });
  writeFileSync(`${OUT}/keitaro/menu.json`, JSON.stringify(links, null, 2));
  console.log(`[keitaro-menu] ${links.length} links`);
  links.forEach((l) => console.log("  ", l.text, "=>", l.href));
  c.close();
  await closeTab(tab.id);
}

await discoverOurs();
await discoverKeitaro();
