// parity-crawl-lib.mjs —— 单站逐页采集共享库（CDP 9222，真实浏览器会话）。
// 采集与对标解耦：crawl-ours / crawl-keitaro 各自把一个站点逐页录全（截图+DOM+纯文本+console），
// 落盘成语料库供离线解析对标。关键：解除后台标签节流，否则 SPA 异步内容不渲染。
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export const CDP = process.env.CDP_URL || "http://127.0.0.1:9222";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function connectTarget(id) {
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
    send: (me, p = {}, timeout = 25000) =>
      new Promise((res, rej) => {
        const k = ++idc;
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

export async function newTab(url) {
  const r = await fetch(`${CDP}/json/new?${encodeURIComponent(url)}`, { method: "PUT" });
  if (!r.ok) throw new Error(`create tab failed ${r.status}`);
  return r.json();
}
export const closeTab = (id) => fetch(`${CDP}/json/close/${id}`).catch(() => {});

// 解除后台节流：焦点仿真 + 活跃生命周期，让后台标签的 SPA 定时器/异步加载正常跑。
export async function activate(c) {
  await c.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  await c.send("Page.setWebLifecycleState", { state: "active" }).catch(() => {});
  await c.send("Runtime.enable").catch(() => {});
  await c.send("Log.enable").catch(() => {});
}

export async function waitContent(c, extra = 2500) {
  await c
    .send("Runtime.evaluate", {
      expression: `new Promise(res=>{const t0=Date.now();const iv=setInterval(()=>{const txt=(document.body.innerText||'').trim();const spin=[...document.querySelectorAll('[class*=spinner],[class*=loader],[class*=loading]')].some(el=>{const s=getComputedStyle(el);const r=el.getBoundingClientRect();return s.display!=='none'&&s.visibility!=='hidden'&&r.width>20&&r.height>20});if((txt.length>200&&!spin)||Date.now()-t0>20000){clearInterval(iv);res(true)}},200)})`,
      awaitPromise: true,
      returnByValue: true,
    })
    .catch(() => {});
  // QUIET（2026-11-24 交叉验证缺口修复）：900ms DOM 静默后再落盘。
  // 此前语料在 i18n 换装中途截屏 → 语言字段呈假英文，不可作 i18n 结论依据。
  await c
    .send("Runtime.evaluate", {
      expression: `new Promise(res=>{let t=setTimeout(done,900);const mo=new MutationObserver(()=>{clearTimeout(t);t=setTimeout(done,900)});function done(){try{mo.disconnect()}catch(e){}res(true)}mo.observe(document.documentElement,{childList:true,subtree:true,characterData:true})})`,
      awaitPromise: true,
      returnByValue: true,
    })
    .catch(() => {});
  await sleep(extra);
}

export const COLLECT = `(()=>{
  const vis=el=>{const s=getComputedStyle(el);const r=el.getBoundingClientRect();return s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0};
  const box=el=>{if(!el)return null;const r=el.getBoundingClientRect();return{x:+r.x.toFixed(1),y:+r.y.toFixed(1),w:+r.width.toFixed(1),h:+r.height.toFixed(1)}};
  const css=(el,props)=>{if(!el)return null;const s=getComputedStyle(el);return Object.fromEntries(props.map(p=>[p,s.getPropertyValue(p)]))};
  const text=el=>(el?.textContent||'').trim().replace(/\\s+/g,' ').slice(0,160);
  const visible=sel=>[...document.querySelectorAll(sel)].filter(vis);
  const tables=visible('table').slice(0,6).map(t=>({box:box(t),headers:[...t.querySelectorAll('thead th')].map(text),rows:[...t.querySelectorAll('tbody tr')].slice(0,8).map(tr=>[...tr.querySelectorAll('td')].map(text)),rowCount:t.querySelectorAll('tbody tr').length}));
  // div-grid 采集（2026-11-24 交叉验证缺口修复）：keitaro campaigns/networks/sources/dashboard 列表是
  // role=grid 树或「同 class 兄弟重复」div 网格，此前 tables[] 为空导致列目录对比缺失。
  const grids=visible('[role=grid],[role=treegrid]').slice(0,6).map(g=>({box:box(g),headers:[...g.querySelectorAll('[role=columnheader]')].map(text).filter(Boolean),rowCount:g.querySelectorAll('[role=row]').length,rows:[...g.querySelectorAll('[role=row]')].slice(0,8).map(r=>[...r.querySelectorAll('[role=gridcell],[role=rowheader]')].map(text))}));
  const divGrids=(()=>{const out=[];const seen=new Set();const consider=el=>{if(out.length>=5||!el||seen.has(el)||!vis(el))return;seen.add(el);if(/nav|toolbar|menu|modal|dialog|offcanvas/i.test(String(el.className||'')))return;const kids=[...el.children].filter(vis);if(kids.length<2)return;const first=kids[0];const cls=String(first.className||'').trim();if(!cls||/btn|button|nav|menu|chip|toggle|input|select|dropdown/i.test(cls))return;const same=kids.filter(k=>k.tagName===first.tagName&&String(k.className||'').trim()===cls).length;if(same<Math.max(2,Math.ceil(kids.length*0.8)))return;if(first.getBoundingClientRect().height<24)return;if(el.querySelector('table')||el.querySelector('[role=grid]'))return;let headLike=null,anc=el.parentElement;for(let i=0;i<3&&anc&&!headLike;i++){headLike=[...anc.querySelectorAll('div')].find(s=>/thead/i.test(String(s.className||''))&&!s.contains(el))||null;anc=anc.parentElement;}const headerCells=headLike?[...headLike.querySelectorAll('*')].filter(x=>!x.children.length&&text(x)).map(text).slice(0,30):[];out.push({cls:cls.slice(0,80),containerCls:String(el.className||'').slice(0,60),box:box(el),childCount:kids.length,headerCells,rows:kids.slice(0,3).map(text)});};
  for(const el of document.querySelectorAll('div')){if(out.length>=5)break;consider(el);}
  return out})();
  const buttons=visible('button,a.btn,.btn,[role=button]').filter(el=>text(el)).slice(0,100).map(el=>({tag:el.tagName,text:text(el),href:el.getAttribute('href'),box:box(el)}));
  const inputs=visible('input,textarea').slice(0,100).map(el=>({tag:el.tagName,type:el.getAttribute('type'),name:el.getAttribute('name'),placeholder:el.getAttribute('placeholder'),ariaLabel:el.getAttribute('aria-label'),value:(el.value||'').slice(0,60),box:box(el)}));
  const selects=visible('select').slice(0,50).map(el=>({name:el.getAttribute('name'),ariaLabel:el.getAttribute('aria-label'),value:el.value,optionCount:el.options.length,options:[...el.options].slice(0,40).map(o=>text(o)),box:box(el)}));
  const tabs=visible('[role=tab],.nav-tabs a,.nav-tabs button').filter(el=>text(el)&&text(el).length<50).slice(0,50).map(el=>({text:text(el),href:el.getAttribute('href'),selected:el.getAttribute('aria-selected')}));
  const dialogs=visible('[role=dialog],.modal,[class*=modal]').filter(el=>el.getBoundingClientRect().width>200).slice(0,8).map(el=>({cls:String(el.className).slice(0,120),box:box(el),text:text(el).slice(0,800)}));
  const navLinks=[...document.querySelectorAll('nav a,[class*=sidebar] a,[class*=nav] a')].filter(vis).map(a=>({text:text(a),href:a.getAttribute('href')})).filter(x=>x.text).slice(0,80);
  const labels=visible('label').slice(0,100).map(el=>text(el));
  const headings=visible('h1,h2,h3').slice(0,20).map(el=>text(el));
  return{url:location.href,title:document.title,bodyText:(document.body.innerText||'').replace(/\\n{2,}/g,'\\n').slice(0,6000),tables,grids,divGrids,buttons,inputs,selects,tabs,dialogs,navLinks,labels,headings,overflow:{bodyScrollW:document.body.scrollWidth,bodyClientW:document.body.clientWidth,docScrollH:document.documentElement.scrollHeight}};
})()`;

export async function captureRoute(c, url, slug, dir, { reload = false, viewport } = {}) {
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
  // 视口对齐（2026-11-24 交叉验证缺口修复）：keitaro 语料窗口 ~1699 vs ours 1440，溢出判定不可比。
  if (viewport)
    await c
      .send("Emulation.setDeviceMetricsOverride", {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: 0,
        mobile: false,
      })
      .catch(() => {});
  await c.send("Page.navigate", { url });
  if (reload) await c.send("Page.reload", {}).catch(() => {});
  await waitContent(c, 2500);
  const data = await c
    .send("Runtime.evaluate", { expression: COLLECT, returnByValue: true })
    .then((r) => r?.result?.value);
  const shot = await c.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }).catch(() => null);
  if (shot) writeFileSync(path.join(dir, `${slug}.png`), Buffer.from(shot.data, "base64"));
  writeFileSync(path.join(dir, `${slug}.json`), JSON.stringify(data, null, 2));
  writeFileSync(path.join(dir, `${slug}.txt`), (data?.bodyText || "") + "\n");
  writeFileSync(path.join(dir, `${slug}.console.json`), JSON.stringify(consoleMsgs.slice(0, 50), null, 2));
  return {
    slug,
    url,
    title: data?.title,
    bodyLen: (data?.bodyText || "").length,
    tables: (data?.tables || []).length,
    errors: consoleMsgs.filter((m) => m.type === "error").length,
  };
}

export async function crawlSite({ name, routes, out, login, reload = false, makeUrl, viewport }) {
  const dir = out;
  mkdirSync(dir, { recursive: true });
  const tab = await newTab(login || makeUrl(routes[0][1]));
  const c = await connectTarget(tab.id);
  await activate(c);
  if (login) await waitContent(c, 3000);
  const index = [];
  for (const [slug, route] of routes) {
    try {
      const row = await captureRoute(c, makeUrl(route), slug, dir, { reload, viewport });
      index.push(row);
      console.log(`[${name}] ${slug} | ${row.title} | body=${row.bodyLen} tables=${row.tables} err=${row.errors}`);
    } catch (e) {
      index.push({ slug, route, error: String(e.message).slice(0, 200) });
      console.log(`[${name}] ${slug} ERR ${e.message}`);
    }
  }
  writeFileSync(
    path.join(dir, "index.json"),
    JSON.stringify({ name, capturedAt: new Date().toISOString(), index }, null, 2),
  );
  c.close();
  await closeTab(tab.id);
  console.log(`[${name}] done → ${dir} (${index.length} routes)`);
}
