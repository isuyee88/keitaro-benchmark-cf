// parity-auto.mjs —— 通用自动动作发现 + 逐帧双端对标（任意模块，无需硬编码动作）。
// 用法：node ops/scripts/dev/parity/parity-auto.mjs <module> <oursRoute> <keiRoute>（FORCE=1 重采）
// 自动枚举：tab / 主操作按钮(双语,排除破坏性) / 下拉触发 / 列配置(summary+button) / 原生select选第2项 /
//           搜索框输入'a'实测过滤往返 / 首行编辑链接。
// 每动作：before 帧 → 动作 → 等完全加载 → after 帧 + 网络(请求体+响应体+失败) + DOM + console，编号。
// 2026-11-24 工具审计修复（audit-tool.mjs 取证）：
//  ① 每步后重新 goto 模块路由，替代 goBack——根治模态动作后 about:blank 漂移（曾致 22/52 废帧）
//  ② fullPage / captureBeyondViewport 截图——根治下方内容被视口截掉（曾 10/52 帧）
//  ③ keitaro 视口对齐 1440×900 + hash 命中断言；ours 登录/壳层断言（token 缺失即 fail-fast）
//  ④ 网络补全：请求体(两侧)、keitaro 响应体(getResponseBody)、失败请求、slice(-40)→(-120)
//  ⑤ QUIET：DOM 900ms 静默护栏，防 i18n 异步重渲染被早截（混语假阳性教训）
//  ⑥ session.json / 每步记 url、routeOk、capturedAt
// 已知未覆盖（人工补采）：行内 kebab/批量工具条、分页翻页、列头排序、编辑器内部 tab 深钻、
//                        keitaro 自定义下拉逐项枚举、shadow DOM。
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { COLLECT, newTab, connectTarget, activate, closeTab } from "./parity-crawl-lib.mjs";

const MODULE = process.argv[2];
const OURS_ROUTE = process.argv[3];
const KEI_ROUTE = process.argv[4];
if (!MODULE || !OURS_ROUTE || !KEI_ROUTE) {
  console.error("usage: parity-auto.mjs <module> <oursRoute> <keiRoute>");
  process.exit(1);
}
const ROOT = `tmp/parity-session/${MODULE}`;
if (process.env.FORCE === "1") rmSync(ROOT, { recursive: true, force: true });
const MAX_ACTIONS = 18;
const BASE = "https://p.isuyee.com";
const KEI_BASE = "https://demo.keitaro.io/admin/#!/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FULL = `new Promise(res=>{const t0=Date.now();const iv=setInterval(()=>{const spin=[...document.querySelectorAll('[class*=spinner],[class*=loader],[class*=loading]')].some(el=>{const s=getComputedStyle(el);const r=el.getBoundingClientRect();return s.display!=='none'&&s.visibility!=='hidden'&&r.width>20&&r.height>20});const fonts=document.fonts?document.fonts.status==='loaded':true;const txt=(document.body.innerText||'').trim().length>120;if((txt&&!spin&&fonts)||Date.now()-t0>12000){clearInterval(iv);res(true)}},250)})`;
// DOM 静默护栏：900ms 无任何变更才算渲染完成。
const QUIET = `new Promise(res=>{let t=setTimeout(done,900);const mo=new MutationObserver(()=>{clearTimeout(t);t=setTimeout(done,900)});function done(){try{mo.disconnect()}catch(e){}res(true)}mo.observe(document.documentElement,{childList:true,subtree:true,characterData:true})})`;
// 发现可执行动作（语义标签 + 选择器/文本），双端通用。
const DISCOVER = `(()=>{
  const vis=el=>{const r=el.getBoundingClientRect();const s=getComputedStyle(el);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'};
  const acts=[];
  const txt=el=>(el.textContent||'').trim().replace(/\\s+/g,' ');
  // tabs
  [...document.querySelectorAll('[role=tab],.nav-tabs a,.nav-tabs button')].filter(vis).forEach((el,i)=>acts.push({kind:'tab',label:'tab-'+(txt(el)||i).slice(0,20),text:txt(el)}));
  // 主操作按钮（双语，排除破坏性——自动化不得删除远端测试数据）
  const KEYS=['Create','Add','New','Groups','Filters','Export','Update all','Add new','Duplicate','Enable','Pause','Archive','Restore','Import','Apply','Reset','Refresh','Sync','Tools','Batch','Bulk','新建','添加','分组','筛选','导出','更新','复制','启用','暂停','归档','恢复','导入','应用','重置','刷新','同步','工具','批量'];
  const SKIP=/^(Delete|Remove|Destroy|Clear|Detach|删除|移除|清空|销毁|解除)/i;
  [...document.querySelectorAll('button,a.btn,.btn,[role=button]')].filter(vis).forEach(el=>{const t=txt(el);if(KEYS.some(k=>t===k||t.startsWith(k))&&!SKIP.test(t))acts.push({kind:'button',label:'btn-'+t.slice(0,20),text:t})});
  // 下拉触发器（aria-haspopup，排除行内）
  [...document.querySelectorAll('[aria-haspopup]:not([aria-haspopup="false"])')].filter(vis).forEach(el=>{if(el.closest('tr'))return;const t=txt(el);if(t)acts.push({kind:'dropdown',label:'dd-'+t.slice(0,20),text:t})});
  // 列配置（summary 或 button；排除行内调整列宽/列序噪声）
  [...document.querySelectorAll('summary[aria-label],summary[title],button[aria-label],button[title]')].filter(vis).forEach(el=>{if(el.closest('tr'))return;const a=(el.getAttribute('aria-label')||el.getAttribute('title')||'');if(/column|setting|配置|列/i.test(a)&&!/调整列|列宽|列序|adjust/i.test(a))acts.push({kind:'gear',label:'gear',text:a})});
  // 原生 select：选第 2 项实测过滤往返
  [...document.querySelectorAll('select')].filter(vis).forEach((el,i)=>acts.push({kind:'select',label:'select-'+(el.getAttribute('aria-label')||el.getAttribute('name')||i),text:el.getAttribute('aria-label')||el.getAttribute('name')||String(i)}));
  // 搜索输入实测（双端同输入 'a' 才可对比）
  if([...document.querySelectorAll('input[placeholder]')].some(el=>vis(el)&&/search|搜索/i.test(el.getAttribute('placeholder'))))acts.push({kind:'type',label:'type-search',text:'a'});
  // 首行编辑链接
  if(document.querySelector('tbody tr a, .grid-row a'))acts.push({kind:'row',label:'first-row',text:'row'});
  // 去重
  const seen=new Set();return acts.filter(a=>{const k=a.kind+'|'+a.text;if(seen.has(k))return false;seen.add(k);return true}).slice(0,${MAX_ACTIONS});
})()`;

async function readToken() {
  const tabs = await (await fetch("http://127.0.0.1:9222/json")).json();
  const t = tabs.find((x) => x.type === "page" && (x.url || "").startsWith(BASE));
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

async function runOurs() {
  const dir = `${ROOT}/ours`;
  mkdirSync(dir, { recursive: true });
  const token = await readToken();
  if (!token)
    throw new Error("[ours] admin.token 缺失（Edge 9222 需已登录 p.isuyee.com）——fail-fast 拒绝采集登录页污染语料");
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  await ctx.addInitScript((t) => {
    if (t) localStorage.setItem("admin.token", t);
  }, token);
  await ctx.route("**/*", (r) => (r.request().url().includes("cloudflareinsights.com") ? r.abort() : r.continue()));
  const page = await ctx.newPage();
  const net = [];
  const msgs = [];
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") msgs.push({ type: m.type(), text: m.text().slice(0, 300) });
  });
  page.on("response", (resp) => {
    const req = resp.request();
    const url = req.url();
    if (!url.startsWith("http") || !["xhr", "fetch", "document"].includes(req.resourceType())) return;
    const e = {
      url,
      method: req.method(),
      status: resp.status(),
      type: req.resourceType(),
      postData: (req.postData() || "").slice(0, 800),
    };
    if (["xhr", "fetch"].includes(req.resourceType())) {
      resp
        .text()
        .then((t) => {
          e.body = t.slice(0, 1200);
        })
        .catch(() => {});
    }
    net.push(e);
  });
  page.on("requestfailed", (req) => {
    const url = req.url();
    if (!url.startsWith("http")) return;
    net.push({ url, method: req.method(), type: "failed", failure: req.failure()?.errorText || "failed" });
  });
  const waitFull = async () => {
    await page.evaluate(FULL).catch(() => {});
    await page.evaluate(QUIET).catch(() => {});
  };
  const shot = (p) => page.screenshot({ path: p, fullPage: true });
  const dom = () => page.evaluate(COLLECT);
  const gotoModule = async () => {
    await page.goto(BASE + OURS_ROUTE, { waitUntil: "domcontentloaded", timeout: 45000 }).catch(() => {});
    await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
    await waitFull();
  };
  await page.goto(BASE + OURS_ROUTE, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
  await waitFull();
  // 壳层/登录断言：被重定向到登录页、无壳层标记或正文过短 → fail-fast。
  // 2026-11-24 修正：纯长度阈值误杀合法短页（custom-metrics 空列表 body=174）；
  // 改为「长度 <120 或缺少壳层导航标记」双重判定（正常壳层必含主导航 Traffic Console）。
  const url0 = page.url();
  const body0 = await page.evaluate(() => (document.body.innerText || "").trim()).catch(() => "");
  const len0 = body0.length;
  if (/\/login|\/auth|\/signin/i.test(url0)) throw new Error(`[ours] 首载被重定向（${url0}）——token 失效，拒绝采集`);
  if (len0 < 120 || !body0.includes("Traffic Console"))
    throw new Error(`[ours] 首帧 body=${len0} 壳层标记缺失，疑似未渲染，拒绝采集`);
  const acts = await page.evaluate(DISCOVER);
  const steps = [{ n: 0, label: "initial", url: url0, routeOk: true }];
  await shot(`${dir}/step-00-initial-after.png`);
  writeFileSync(
    `${dir}/step-00-initial-after.json`,
    JSON.stringify({ dom: await dom(), net: net.slice(-120), console: msgs.slice(-10) }, null, 2),
  );
  let n = 1;
  for (const a of acts) {
    const tag = `step-${String(n).padStart(2, "0")}-${a.label.replace(/[^a-zA-Z0-9一-龥-]/g, "_").slice(0, 30)}`;
    if (existsSync(`${dir}/${tag}-after.json`)) {
      n++;
      continue;
    }
    await shot(`${dir}/${tag}-before.png`);
    net.length = 0;
    let hit = null;
    try {
      if (a.kind === "row") {
        const l = page.locator("tbody tr a, table tbody tr td a").first();
        if (await l.count()) {
          await l.click({ timeout: 4000 });
          hit = a.text;
        }
      } else if (a.kind === "gear") {
        const g = page.locator('summary[data-testid="column-picker"]').first();
        if (await g.count()) {
          await g.click({ timeout: 4000 });
          hit = a.text;
        } else {
          const g2 = page.locator(`summary[aria-label="${a.text}"], button[aria-label="${a.text}"]`).first();
          if (await g2.count()) {
            await g2.click({ timeout: 4000 });
            hit = a.text;
          }
        }
      } else if (a.kind === "select") {
        const s = page.locator(`select[aria-label="${a.text}"], select[name="${a.text}"]`).first();
        if ((await s.count()) && (await s.locator("option").count()) > 1) {
          await s.selectOption({ index: 1 }, { timeout: 4000 });
          hit = `${a.text}:opt1`;
        }
      } else if (a.kind === "type") {
        const inp = page.locator('input[placeholder*="Search" i], input[placeholder*="搜索"]').first();
        if (await inp.count()) {
          await inp.fill(a.text, { timeout: 4000 });
          hit = `typed:${a.text}`;
        }
      } else {
        const loc = page.getByText(a.text, { exact: true }).first();
        if (await loc.count()) {
          await loc.click({ timeout: 4000 });
          hit = a.text;
        }
      }
    } catch {}
    await page.waitForLoadState("networkidle", { timeout: 12000 }).catch(() => {});
    await waitFull();
    const url = page.url();
    const routeOk =
      url.startsWith(BASE + OURS_ROUTE) ||
      new RegExp(`^${BASE}${OURS_ROUTE}(/new|/\\d+|/edit|/flows)`).test(url) ||
      /\/(new|\d+)\??/.test(url.replace(BASE + OURS_ROUTE, ""));
    await shot(`${dir}/${tag}-after.png`);
    writeFileSync(
      `${dir}/${tag}-after.json`,
      JSON.stringify(
        { action: a, hit, url, routeOk, dom: await dom(), net: net.slice(-120), console: msgs.slice(-10) },
        null,
        2,
      ),
    );
    steps.push({ n, label: a.label, kind: a.kind, hit, netCount: net.length, url, routeOk });
    console.log(`[ours] ${n} ${a.kind} ${a.label} hit=${hit} net=${net.length} url=${url.replace(BASE, "")}`);
    // 确定性重锚定：Escape 尝试关浮层，然后强制回到模块路由（不再依赖 goBack——审计已证其致 about:blank 漂移）。
    await page.keyboard.press("Escape").catch(() => {});
    await gotoModule();
    n++;
  }
  writeFileSync(
    `${dir}/session.json`,
    JSON.stringify(
      { module: MODULE, side: "ours", route: OURS_ROUTE, capturedAt: new Date().toISOString(), steps },
      null,
      2,
    ),
  );
  await browser.close();
}

async function runKeitaro() {
  const dir = `${ROOT}/keitaro`;
  mkdirSync(dir, { recursive: true });
  const tab = await newTab("https://demo.keitaro.io/admin/?login=admin&password=demo");
  const c = await connectTarget(tab.id);
  await activate(c);
  // 视口对齐 ours（1440×900）：布局/密度对比需同口径。
  await c
    .send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    .catch(() => {});
  await c.send("Network.enable").catch(() => {});
  const net = [];
  const reqMap = new Map();
  const msgs = [];
  c.on("Log.entryAdded", (p) => {
    if (p.entry?.level === "error" || p.entry?.level === "warning")
      msgs.push({ type: p.entry.level, text: (p.entry.text || "").slice(0, 300) });
  });
  c.on("Network.requestWillBeSent", (p) =>
    reqMap.set(p.requestId, {
      url: p.request.url,
      method: p.request.method,
      type: p.type,
      postData: (p.request.postData || "").slice(0, 800),
    }),
  );
  c.on("Network.responseReceived", (p) => {
    const r = reqMap.get(p.requestId);
    if (r && r.url.startsWith("http") && ["XHR", "Fetch", "Document"].includes(r.type)) {
      r.status = p.response.status;
      net.push(r);
    }
  });
  c.on("Network.loadingFinished", async (p) => {
    const r = reqMap.get(p.requestId);
    if (r && ["XHR", "Fetch"].includes(r.type)) {
      try {
        const b = await c.send("Network.getResponseBody", { requestId: p.requestId }, 8000);
        r.body = (b.base64Encoded ? Buffer.from(b.body, "base64").toString() : b.body).slice(0, 1200);
      } catch {}
    }
  });
  c.on("Network.loadingFailed", (p) => {
    const r = reqMap.get(p.requestId);
    if (r && r.url.startsWith("http")) {
      r.failed = p.errorText || "failed";
      net.push(r);
    }
  });
  const waitFull = async () => {
    await c.send("Runtime.evaluate", { expression: FULL, awaitPromise: true, returnByValue: true }).catch(() => {});
    await c.send("Runtime.evaluate", { expression: QUIET, awaitPromise: true, returnByValue: true }).catch(() => {});
  };
  const shot = async (p) => {
    const s = await c.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    writeFileSync(p, Buffer.from(s.data, "base64"));
  };
  const dom = () =>
    c.send("Runtime.evaluate", { expression: COLLECT, returnByValue: true }).then((r) => r?.result?.value);
  const ev = (expr) =>
    c.send("Runtime.evaluate", { expression: expr, returnByValue: true }).then((r) => r?.result?.value);
  const gotoModule = async () => {
    await c.send("Page.navigate", { url: KEI_BASE + KEI_ROUTE }).catch(() => {});
    await waitFull();
  };
  const routeOk = async () => (await ev("location.hash")).includes(KEI_ROUTE.replace(/\/$/, ""));
  await gotoModule();
  // hash 命中断言：SPA hash 导航可能静默失败（曾串页），失败重试一次。
  if (!(await routeOk())) {
    console.log("[keitaro] 首载 hash 未命中，重试");
    await gotoModule();
  }
  await sleep(1500);
  const acts = await ev(DISCOVER);
  const steps = [{ n: 0, label: "initial", url: await ev("location.href"), routeOk: await routeOk() }];
  await shot(`${dir}/step-00-initial-after.png`);
  writeFileSync(
    `${dir}/step-00-initial-after.json`,
    JSON.stringify({ dom: await dom(), net: net.slice(-120), console: msgs.slice(-10) }, null, 2),
  );
  let n = 1;
  for (const a of acts) {
    const tag = `step-${String(n).padStart(2, "0")}-${a.label.replace(/[^a-zA-Z0-9一-龥-]/g, "_").slice(0, 30)}`;
    if (existsSync(`${dir}/${tag}-after.json`)) {
      n++;
      continue;
    }
    await shot(`${dir}/${tag}-before.png`);
    net.length = 0;
    let hit = null;
    if (a.kind === "row") {
      hit = await ev(
        `(()=>{const el=document.querySelector('tbody tr a,.grid-row a');if(el){el.click();return el.textContent.trim()}return null})()`,
      );
    } else if (a.kind === "select") {
      hit = await ev(
        `(()=>{const s=[...document.querySelectorAll('select')].find(e=>((e.getAttribute('aria-label')||'')+''+(e.getAttribute('name')||'')).includes(${JSON.stringify(a.text)})&&e.getBoundingClientRect().width>0);if(s&&s.options.length>1){s.selectedIndex=1;s.dispatchEvent(new Event('change',{bubbles:true}));return ${JSON.stringify(a.text)}+':opt1'}return null})()`,
      );
    } else if (a.kind === "type") {
      hit = await ev(
        `(()=>{const i=[...document.querySelectorAll('input[placeholder]')].find(e=>/search|搜索/i.test(e.getAttribute('placeholder')||'')&&e.getBoundingClientRect().width>0);if(!i)return null;const d=Object.getOwnPropertyDescriptor((i.tagName==='TEXTAREA'?HTMLTextAreaElement:HTMLInputElement).prototype,'value');d.set.call(i,${JSON.stringify(a.text)});i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new Event('change',{bubbles:true}));return 'typed:'+${JSON.stringify(a.text)}})()`,
      );
    } else if (a.kind === "gear") {
      hit = await ev(
        `(()=>{const els=[...document.querySelectorAll('summary,button,a,[role=button]')];const el=els.find(e=>{const t=(e.getAttribute('aria-label')||e.getAttribute('title')||'');return /column|setting|配置|列/i.test(t)&&!/调整列|列宽|列序|adjust/i.test(t)&&e.getBoundingClientRect().width>0&&!e.closest('tr')});if(el){el.click();return 'gear'}return null})()`,
      );
    } else {
      const t = JSON.stringify(a.text);
      hit = await ev(
        `(()=>{const els=[...document.querySelectorAll('button,a.btn,.btn,[role=button],a,[role=tab]')];const el=els.find(e=>(e.textContent||'').trim()===${t}&&e.getBoundingClientRect().width>0)||els.find(e=>(e.getAttribute('aria-label')||e.getAttribute('title')||'')===${t});if(el){el.click();return ${t}}return null})()`,
      );
    }
    await waitFull();
    await sleep(1200);
    const url = await ev("location.href");
    await shot(`${dir}/${tag}-after.png`);
    writeFileSync(
      `${dir}/${tag}-after.json`,
      JSON.stringify(
        {
          action: a,
          hit,
          url,
          routeOk: (url || "").includes(KEI_ROUTE.replace(/\/$/, "")),
          dom: await dom(),
          net: net.slice(-120),
          console: msgs.slice(-10),
        },
        null,
        2,
      ),
    );
    steps.push({ n, label: a.label, kind: a.kind, hit, netCount: net.length, url });
    console.log(`[keitaro] ${n} ${a.kind} ${a.label} hit=${hit} net=${net.length}`);
    await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',keyCode:27,bubbles:true}))`);
    await gotoModule();
    n++;
  }
  writeFileSync(
    `${dir}/session.json`,
    JSON.stringify(
      { module: MODULE, side: "keitaro", route: KEI_ROUTE, capturedAt: new Date().toISOString(), steps },
      null,
      2,
    ),
  );
  c.close();
  await closeTab(tab.id);
}

await runOurs();
await runKeitaro();
console.log(`[auto] ${MODULE} done → ${ROOT}`);
