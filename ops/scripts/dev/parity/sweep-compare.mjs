// sweep-compare.mjs —— 可复用双端富采集对比器（CDP 9222，真实登录标签）。
// 用法：node ops/scripts/dev/parity/sweep-compare.mjs <mod> <oursRoute> <keiRoute>
//   例：node ops/scripts/dev/parity/sweep-compare.mjs domains /domains domains
// 前提：Edge/Chrome 以 --remote-debugging-port=9222 启动，且已登录 p.isuyee.com 与 demo.keitaro.io。
// 输出：tmp/parity-sweep/<mod>/{ours,keitaro}.json + .png + console.json + diff.json，stdout 打印结构差异。
// 只读：不保存/删除任何远端数据；Keitaro 用公共 demo(admin/demo) 自动登录保活。
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const CDP = process.env.CDP_URL || "http://127.0.0.1:9222";
const OUT = process.env.SWEEP_OUT || "tmp/parity-sweep";
const OURS_BASE = "https://p.isuyee.com";
const KEI_BASE = "https://demo.keitaro.io/admin/";
const KEI_LOGIN = "https://demo.keitaro.io/admin/?login=admin&password=demo";
const MOD = process.argv[2] || "cmp";
const oursArg = process.argv[3];
const keiArg = process.argv[4];
if (!oursArg || !keiArg) {
  console.error("usage: sweep-compare.mjs <mod> <oursRoute> <keiRoute>");
  process.exit(1);
}
const OURS_URL = oursArg.startsWith("http") ? oursArg : OURS_BASE + (oursArg.startsWith("/") ? oursArg : "/" + oursArg);
const KEI_URL = keiArg.startsWith("http") ? keiArg : `${KEI_BASE}#!/${keiArg.replace(/^#!\/?/, "")}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connectTarget(id) {
  const ws = new WebSocket(`ws://127.0.0.1:9222/devtools/page/${id}`);
  let idc = 0;
  const pending = new Map();
  const handlers = new Map();
  ws.addEventListener("message", ({ data: raw }) => {
    const m = JSON.parse(raw.toString());
    if (m.id && pending.has(m.id)) {
      const { r, j } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) j(new Error(m.error.message));
      else r(m.result);
    } else if (m.method && handlers.has(m.method)) {
      for (const h of handlers.get(m.method)) h(m.params);
    }
  });
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  return {
    send: (me, p = {}, timeout = 20000) =>
      new Promise((res, rej) => {
        const k = ++idc;
        // 导航/重定向会销毁执行上下文，awaitPromise 的 evaluate 可能永不 settle → 必须超时兜底。
        const timer = setTimeout(() => {
          pending.delete(k);
          rej(new Error(`CDP timeout: ${me}`));
        }, timeout);
        pending.set(k, {
          r: (v) => {
            clearTimeout(timer);
            res(v);
          },
          j: (e) => {
            clearTimeout(timer);
            rej(e);
          },
        });
        ws.send(JSON.stringify({ id: k, method: me, params: p }));
      }),
    on: (method, h) => {
      if (!handlers.has(method)) handlers.set(method, []);
      handlers.get(method).push(h);
    },
    close: () => ws.close(),
  };
}
const ev = (c, expression) =>
  c.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }).then((r) => r?.result?.value);

async function waitStable(c, extra = 1500) {
  await c
    .send("Runtime.evaluate", {
      expression: `new Promise(res=>{const t0=Date.now();const iv=setInterval(()=>{const txt=(document.body.innerText||'').trim();const spin=[...document.querySelectorAll('[class*=spinner],[class*=loader],[class*=loading]')].some(el=>{const s=getComputedStyle(el);const r=el.getBoundingClientRect();return s.display!=='none'&&s.visibility!=='hidden'&&r.width>20&&r.height>20});if((txt.length>200&&!spin)||Date.now()-t0>18000){clearInterval(iv);res(true)}},200)})`,
      awaitPromise: true,
      returnByValue: true,
    })
    .catch(() => {});
  await sleep(extra);
}

const COLLECT = `(()=>{
  const vis=el=>{const s=getComputedStyle(el);const r=el.getBoundingClientRect();return s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0};
  const box=el=>{if(!el)return null;const r=el.getBoundingClientRect();return{x:+r.x.toFixed(1),y:+r.y.toFixed(1),w:+r.width.toFixed(1),h:+r.height.toFixed(1)}};
  const css=(el,props)=>{if(!el)return null;const s=getComputedStyle(el);return Object.fromEntries(props.map(p=>[p,s.getPropertyValue(p)]))};
  const text=el=>(el?.textContent||'').trim().replace(/\\s+/g,' ').slice(0,160);
  const visible=sel=>[...document.querySelectorAll(sel)].filter(vis);
  const tables=visible('table').slice(0,4).map(t=>({box:box(t),headers:[...t.querySelectorAll('thead th')].map(text),rows:[...t.querySelectorAll('tbody tr')].slice(0,6).map(tr=>[...tr.querySelectorAll('td')].map(text)),rowCount:t.querySelectorAll('tbody tr').length}));
  const buttons=visible('button,a.btn,.btn,[role=button]').filter(el=>text(el)).slice(0,80).map(el=>({tag:el.tagName,text:text(el),href:el.getAttribute('href'),box:box(el)}));
  const inputs=visible('input,textarea').slice(0,80).map(el=>({tag:el.tagName,type:el.getAttribute('type'),name:el.getAttribute('name'),placeholder:el.getAttribute('placeholder'),ariaLabel:el.getAttribute('aria-label'),value:(el.value||'').slice(0,60),box:box(el)}));
  const selects=visible('select').slice(0,40).map(el=>({name:el.getAttribute('name'),ariaLabel:el.getAttribute('aria-label'),value:el.value,optionCount:el.options.length,options:[...el.options].slice(0,30).map(o=>text(o)),box:box(el)}));
  const tabs=visible('[role=tab],.nav-tabs a,.nav-tabs button').filter(el=>text(el)&&text(el).length<50).slice(0,40).map(el=>({text:text(el),href:el.getAttribute('href'),selected:el.getAttribute('aria-selected')}));
  const dialogs=visible('[role=dialog],.modal,[class*=modal]').filter(el=>el.getBoundingClientRect().width>200).slice(0,6).map(el=>({cls:String(el.className).slice(0,120),box:box(el),text:text(el).slice(0,600)}));
  const navLinks=[...document.querySelectorAll('nav a,[class*=sidebar] a,[class*=nav] a')].filter(vis).map(a=>({text:text(a),href:a.getAttribute('href')})).filter(x=>x.text).slice(0,60);
  const labels=visible('label').slice(0,80).map(el=>text(el));
  return{url:location.href,title:document.title,bodyText:(document.body.innerText||'').replace(/\\n{2,}/g,'\\n').slice(0,3000),tables,buttons,inputs,selects,tabs,dialogs,navLinks,labels,overflow:{bodyScrollW:document.body.scrollWidth,bodyClientW:document.body.clientWidth,docScrollH:document.documentElement.scrollHeight}};
})()`;

async function captureSide(c, url, label, dir) {
  const consoleMsgs = [];
  c.on("Runtime.consoleAPICalled", (p) => {
    if (p.type === "error" || p.type === "warning")
      consoleMsgs.push({
        type: p.type,
        text: (p.args || [])
          .map((a) => a.value ?? a.description ?? "")
          .join(" ")
          .slice(0, 300),
      });
  });
  c.on("Log.entryAdded", (p) => {
    if (p.entry?.level === "error" || p.entry?.level === "warning")
      consoleMsgs.push({ type: p.entry.level, text: (p.entry.text || "").slice(0, 300) });
  });
  await c.send("Runtime.enable").catch(() => {});
  await c.send("Log.enable").catch(() => {});
  await c.send("Page.navigate", { url });
  await waitStable(c, 2500);
  const data = await ev(c, COLLECT);
  const shot = await c.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(path.join(dir, `${label}.png`), Buffer.from(shot.data, "base64"));
  writeFileSync(path.join(dir, `${label}.json`), JSON.stringify(data, null, 2));
  writeFileSync(path.join(dir, `${label}.console.json`), JSON.stringify(consoleMsgs.slice(0, 50), null, 2));
  return { data, consoleMsgs };
}

function diff(ours, kei) {
  const set = (arr) =>
    new Set(
      (arr || [])
        .map((x) => (typeof x === "string" ? x : x.text || x.headers || "").toString().toLowerCase().trim())
        .filter(Boolean),
    );
  const oh = set(ours.tables?.[0]?.headers);
  const kh = set(kei.tables?.[0]?.headers);
  const ob = set(ours.buttons);
  const kb = set(kei.buttons);
  const missingHeaders = [...kh].filter((x) => !oh.has(x));
  const extraHeaders = [...oh].filter((x) => !kh.has(x));
  const missingButtons = [...kb].filter((x) => !ob.has(x));
  return {
    oursTitle: ours.title,
    keiTitle: kei.title,
    oursTableHeaders: ours.tables?.[0]?.headers || [],
    keiTableHeaders: kei.tables?.[0]?.headers || [],
    missingHeadersInOurs: missingHeaders,
    extraHeadersInOurs: extraHeaders,
    missingButtonsInOurs: missingButtons,
    oursSelects: (ours.selects || []).map((s) => ({ label: s.ariaLabel || s.name, optionCount: s.optionCount })),
    keiSelects: (kei.selects || []).map((s) => ({ label: s.ariaLabel || s.name, optionCount: s.optionCount })),
    oursConsoleErrors: (ours.consoleMsgs || []).filter((m) => m.type === "error").length,
    keiConsoleErrors: (kei.consoleMsgs || []).filter((m) => m.type === "error").length,
    oursInputCount: (ours.inputs || []).length,
    keiInputCount: (kei.inputs || []).length,
  };
}

async function newTab(url) {
  const r = await fetch(`${CDP}/json/new?${encodeURIComponent(url)}`, { method: "PUT" });
  if (!r.ok) throw new Error(`create tab failed ${r.status}`);
  return r.json();
}
async function main() {
  const dir = path.join(OUT, MOD);
  mkdirSync(dir, { recursive: true });
  // 专用标签：自建自关，不 hijack 用户已登录标签，避免竞态与干扰。
  const oursTab = await newTab(OURS_URL);
  const keiTab = await newTab(KEI_LOGIN);
  const oc = await connectTarget(oursTab.id);
  const kc = await connectTarget(keiTab.id);
  await waitStable(kc, 3000); // Keitaro 登录保活
  const ours = await captureSide(oc, OURS_URL, "ours", dir);
  const kei = await captureSide(kc, KEI_URL, "keitaro", dir);
  const d = diff(ours.data, kei.data);
  d.oursConsole = ours.consoleMsgs.slice(0, 20);
  writeFileSync(path.join(dir, "diff.json"), JSON.stringify(d, null, 2));
  console.log(`=== ${MOD} ===`);
  console.log(JSON.stringify(d, null, 1).slice(0, 4000));
  oc.close();
  kc.close();
  await fetch(`${CDP}/json/close/${oursTab.id}`).catch(() => {});
  await fetch(`${CDP}/json/close/${keiTab.id}`).catch(() => {});
}
main().catch((e) => {
  console.error("ERR", e.message);
  process.exit(1);
});
