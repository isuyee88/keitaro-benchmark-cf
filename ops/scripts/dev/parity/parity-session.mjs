// parity-session.mjs —— [LEGACY 2026-11-24] 已被 parity-auto.mjs 取代，仅保留供历史会话数据对照。
// 已知缺陷（在 parity-auto 修复，此处不修）：goBack 路由漂移（模态动作后回 about:blank）、
// 截图仅视口、无请求体/keitaro 响应体、动作硬编码不发现新控件。勿再用本脚本采新数据。
// 用法：node ops/scripts/dev/parity/parity-session.mjs <module>
// 每步：before 截图 → 动作 → 等网络完成+完全渲染 → after 截图 + 网络请求/响应 + DOM，编号归档。
// 输出：tmp/parity-session/<module>/{ours,keitaro}/step-NN-<label>-{before,after}.png + .json + session.json
// 深度优先：一个模块的所有子组件/动作做完再下一个。可断点续跑（跳过已采步骤）。
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { COLLECT, newTab, connectTarget, activate, closeTab } from "./parity-crawl-lib.mjs";

const MODULE = process.argv[2] || "campaigns";
const ROOT = `tmp/parity-session/${MODULE}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 每模块的动作序列（语义对齐双端）。sel 为候选选择器/文本，按序尝试。
const ACTIONS = {
  campaigns: [
    { id: "create", label: "open-create", oursText: ["Create", "Add", "新建"], keiText: ["Create", "Add"] },
    { id: "groups", label: "open-groups", oursText: ["Groups"], keiText: ["Groups"] },
    { id: "filters", label: "open-filters", oursText: ["Filters", "筛选"], keiText: ["Filters"] },
    { id: "row", label: "first-row-editor", oursRow: true, keiRow: true },
  ],
  "reports-clicks": [
    { id: "filters", label: "open-filters", oursText: ["Filters", "筛选"], keiText: ["Filters"] },
    { id: "export", label: "open-export", oursText: ["Export"], keiText: ["Export"] },
  ],
  dashboard: [{ id: "compare", label: "open-comparison", oursSelect: 1, keiSelect: 0 }],
};
const ROUTES = {
  campaigns: ["/campaigns", "campaigns/"],
  "reports-clicks": ["/reports/clicks", "clicks/log"],
  dashboard: ["/", "dashboard/"],
};

// 完全加载判定：网络空闲 + spinner 消失 + 图片/字体就绪。
const FULL_READY = `new Promise(res=>{const t0=Date.now();const iv=setInterval(async()=>{
  const spin=[...document.querySelectorAll('[class*=spinner],[class*=loader],[class*=loading]')].some(el=>{const s=getComputedStyle(el);const r=el.getBoundingClientRect();return s.display!=='none'&&s.visibility!=='hidden'&&r.width>20&&r.height>20});
  const imgs=[...document.images].every(i=>i.complete);
  const fonts=document.fonts?document.fonts.status==='loaded':true;
  const txt=(document.body.innerText||'').trim().length>120;
  if((txt&&!spin&&imgs&&fonts)||Date.now()-t0>20000){clearInterval(iv);res(true)}
},250)})`;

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

// ---------- Ours (Playwright, 直连) ----------
async function runOurs() {
  const dir = `${ROOT}/ours`;
  mkdirSync(dir, { recursive: true });
  const token = await readToken();
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  await ctx.addInitScript((t) => {
    if (t) localStorage.setItem("admin.token", t);
  }, token);
  await ctx.route("**/*", (r) => (r.request().url().includes("cloudflareinsights.com") ? r.abort() : r.continue()));
  const page = await ctx.newPage();
  const net = [];
  page.on("response", async (resp) => {
    const req = resp.request();
    const url = req.url();
    if (!url.startsWith("http") || !["xhr", "fetch", "document"].includes(req.resourceType())) return;
    const e = { url, method: req.method(), status: resp.status(), type: req.resourceType() };
    if (["xhr", "fetch"].includes(req.resourceType())) {
      try {
        e.body = (await resp.text()).slice(0, 1500);
      } catch {}
    }
    net.push(e);
  });
  const waitFull = () => page.evaluate(FULL_READY).catch(() => {});
  const shot = (p) => page.screenshot({ path: p });
  const dom = () => page.evaluate(COLLECT);
  const clickText = async (texts) => {
    for (const t of texts) {
      const loc = page.getByRole("button", { name: t, exact: false }).first();
      if (await loc.count().catch(() => 0)) {
        await loc.click({ timeout: 4000 }).catch(() => {});
        return t;
      }
      const a = page.getByText(t, { exact: true }).first();
      if (await a.count().catch(() => 0)) {
        await a.click({ timeout: 4000 }).catch(() => {});
        return t;
      }
    }
    return null;
  };
  await page.goto("https://p.isuyee.com" + ROUTES[MODULE][0], { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
  await waitFull();
  const steps = [];
  const record = async (n, label, phase) => {
    const base = `${dir}/step-${String(n).padStart(2, "0")}-${label}-${phase}`;
    await shot(`${base}.png`);
    const d = await dom();
    writeFileSync(`${base}.json`, JSON.stringify({ dom: d, net: net.slice(-40) }, null, 2));
  };
  await record(0, "initial", "after");
  steps.push({ n: 0, label: "initial" });
  let n = 1;
  for (const act of ACTIONS[MODULE] || []) {
    const before = `${dir}/step-${String(n).padStart(2, "0")}-${act.label}-before.png`;
    if (!existsSync(before)) await shot(before);
    net.length = 0;
    let hit = null;
    if (act.oursText) hit = await clickText(act.oursText);
    else if (act.oursRow) {
      const l = page.locator("tbody tr a, table tbody tr td a").first();
      if (await l.count().catch(() => 0)) {
        await l.click().catch(() => {});
        hit = "row";
      }
    }
    await page.waitForLoadState("networkidle", { timeout: 12000 }).catch(() => {});
    await waitFull();
    await record(n, act.label, "after");
    steps.push({ n, label: act.label, hit, netCount: net.length });
    console.log(`[ours] step ${n} ${act.label} hit=${hit} net=${net.length}`);
    await page.keyboard.press("Escape").catch(() => {});
    await sleep(600);
    n++;
  }
  writeFileSync(`${dir}/session.json`, JSON.stringify({ module: MODULE, side: "ours", steps }, null, 2));
  await browser.close();
}

// ---------- Keitaro (CDP) ----------
async function runKeitaro() {
  const dir = `${ROOT}/keitaro`;
  mkdirSync(dir, { recursive: true });
  const tab = await newTab("https://demo.keitaro.io/admin/?login=admin&password=demo");
  const c = await connectTarget(tab.id);
  await activate(c);
  await c.send("Network.enable").catch(() => {});
  const net = [];
  const reqMap = new Map();
  c.on("Network.requestWillBeSent", (p) =>
    reqMap.set(p.requestId, { url: p.request.url, method: p.request.method, type: p.type }),
  );
  c.on("Network.responseReceived", (p) => {
    const r = reqMap.get(p.requestId);
    if (r && r.url.startsWith("http") && ["XHR", "Fetch", "Document"].includes(r.type)) {
      r.status = p.response.status;
      r.mime = p.response.mimeType;
      net.push(r);
    }
  });
  const waitFull = () =>
    c.send("Runtime.evaluate", { expression: FULL_READY, awaitPromise: true, returnByValue: true }).catch(() => {});
  const shot = async (p) => {
    const s = await c.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(p, Buffer.from(s.data, "base64"));
  };
  const dom = () =>
    c.send("Runtime.evaluate", { expression: COLLECT, returnByValue: true }).then((r) => r?.result?.value);
  const clickText = (texts) =>
    c
      .send("Runtime.evaluate", {
        expression: `(()=>{const texts=${JSON.stringify(texts)};const els=[...document.querySelectorAll('button,a.btn,.btn,[role=button],a')];for(const t of texts){const el=els.find(e=>(e.textContent||'').trim()===t&&e.getBoundingClientRect().width>0);if(el){el.click();return t}}return null})()`,
        returnByValue: true,
      })
      .then((r) => r?.result?.value);
  await c.send("Page.navigate", { url: "https://demo.keitaro.io/admin/#!/" + ROUTES[MODULE][1] });
  await waitFull();
  await sleep(1500);
  const steps = [];
  const record = async (nn, label, phase) => {
    const base = `${dir}/step-${String(nn).padStart(2, "0")}-${label}-${phase}`;
    await shot(`${base}.png`);
    const d = await dom();
    writeFileSync(`${base}.json`, JSON.stringify({ dom: d, net: net.slice(-40) }, null, 2));
  };
  await record(0, "initial", "after");
  steps.push({ n: 0, label: "initial" });
  let nn = 1;
  for (const act of ACTIONS[MODULE] || []) {
    const before = `${dir}/step-${String(nn).padStart(2, "0")}-${act.label}-before.png`;
    if (!existsSync(before)) await shot(before);
    net.length = 0;
    let hit = null;
    if (act.keiText) hit = await clickText(act.keiText);
    else if (act.keiRow)
      hit = await c
        .send("Runtime.evaluate", {
          expression: `(()=>{const a=document.querySelector('tbody tr a, .grid-row a');if(a){a.click();return 'row'}return null})()`,
          returnByValue: true,
        })
        .then((r) => r?.result?.value);
    await waitFull();
    await sleep(1200);
    await record(nn, act.label, "after");
    steps.push({ n: nn, label: act.label, hit, netCount: net.length });
    console.log(`[keitaro] step ${nn} ${act.label} hit=${hit} net=${net.length}`);
    await c
      .send("Runtime.evaluate", {
        expression: `document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',keyCode:27,bubbles:true}))`,
      })
      .catch(() => {});
    await sleep(600);
    nn++;
  }
  writeFileSync(`${dir}/session.json`, JSON.stringify({ module: MODULE, side: "keitaro", steps }, null, 2));
  c.close();
  await closeTab(tab.id);
}

await runOurs();
await runKeitaro();
console.log(`[session] ${MODULE} done → ${ROOT}`);
