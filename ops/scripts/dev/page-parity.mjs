// page-parity.mjs —— 通用双标签页面比较器（真实 CDP 操作任一 SPA/hash 路由的 DOM 结构）。
// 用法：node ops/scripts/dev/page-parity.mjs <mod> <oursRoute|oursUrl> <keitaroRoute|keitaroUrl>
// 例：node ops/scripts/dev/page-parity.mjs domains /domains '#!/domains'
//     或完整 URL。ours 用历史路由或 URL；keitaro 常为 hash 路由。
// 输出：stdout 双端表格表头+首几行、全部 input/select/文本；tmp/camp-parity/<mod>/<side>.json + 截图。
import { mkdirSync, writeFileSync } from "node:fs";

const CDP = "http://127.0.0.1:9222";
const OUT = "tmp/camp-parity";
const MOD = process.argv[2] || "cmp";

const oursArg = process.argv[3];
const keiArg = process.argv[4];
if (!oursArg || !keiArg) {
  console.error("usage: page-parity.mjs <mod> <oursRoute> <keitaroRoute>");
  process.exit(1);
}

const OURS_BASE = "https://p.isuyee.com";
const KEI_BASE = "https://demo.keitaro.io/admin/";
const OURS_URL = oursArg.startsWith("http") ? oursArg : OURS_BASE + oursArg;
// keitaro 用 hash 路由；入参可带或不带 '#!/' 前缀，统一拼成 '#!/<route>'
const kRoute = keiArg.replace(/^#!\/?/, "").replace(/^#!/, "");
const KEI_URL = keiArg.startsWith("http") ? keiArg : `https://demo.keitaro.io/admin/#!/${kRoute}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connectTarget(id) {
  const w = new WebSocket(`ws://127.0.0.1:9222/devtools/page/${id}`);
  let idc = 0;
  const pending = new Map();
  w.addEventListener("message", ({ data: raw }) => {
    const m = JSON.parse(raw.toString());
    if (m.id && pending.has(m.id)) {
      const { r, j } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) j(new Error(m.error.message));
      else r(m.result);
    }
  });
  await new Promise((r) => w.addEventListener("open", r, { once: true }));
  return {
    send: (me, p = {}) =>
      new Promise((res, rej) => {
        const k = ++idc;
        pending.set(k, { r: res, j: rej });
        w.send(JSON.stringify({ id: k, method: me, params: p }));
      }),
    close: () => w.close(),
  };
}
async function ev(client, expression) {
  const r = await client.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  return r?.result?.value;
}
async function nav(client, url) {
  await client.send("Page.navigate", { url });
  await sleep(7000);
}
async function shot(client, p) {
  const s = await client.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(p, Buffer.from(s.data, "base64"));
}

const DUMP = `(()=>{
  const tables=Array.from(document.querySelectorAll('table')).slice(0,3).map(t=>({
    headers:Array.from(t.querySelectorAll('thead th,th')).map(e=>e.textContent.trim()).filter(Boolean),
    rows:Array.from(t.querySelector('tbody')?.rows||t.rows||[]).slice(0,4).map(tr=>Array.from(tr.cells).map(c=>c.textContent.trim().replace(/\\s+/g,' ').slice(0,40))),
    caption:t.caption?.innerText||''
  }));
  const inputs=Array.from(document.querySelectorAll('input,select,textarea')).map(e=>({tag:e.tagName,type:e.type||'',label:(e.closest('.form-group,label,tr')?.querySelector('label')?.innerText||'').trim()||e.placeholder||'',value:(e.type==='checkbox'||e.type==='radio')?String(e.checked):String(e.value||'').slice(0,60)}));
  return {url:location.href,title:document.title,tables,inputs,headTxt:(document.body?.innerText||'').slice(0,500)};
})()`;

async function main() {
  mkdirSync(`${OUT}/${MOD}`, { recursive: true });
  const pages = await (await fetch(`${CDP}/json`)).json();
  const oursFound = pages.find((p) => p.type === "page" && (p.url || "").includes("p.isuyee.com"));
  const keitFound = pages.find((p) => p.type === "page" && (p.url || "").includes("keitaro.io"));
  if (!oursFound || !keitFound) throw new Error("缺标签: ours=" + !!oursFound + " keitaro=" + !!keitFound);

  const out = {};
  for (const [label, target, url] of [
    ["ours", oursFound, OURS_URL],
    ["keitaro", keitFound, KEI_URL],
  ]) {
    const c = await connectTarget(target.id);
    await nav(c, url);
    await sleep(1500);
    const dump = await ev(c, DUMP);
    await shot(c, `${OUT}/${MOD}/${label}.png`);
    out[label] = dump;
    writeFileSync(`${OUT}/${MOD}/${label}.json`, JSON.stringify(dump, null, 2));
    c.close();
  }
  console.log("=== OUT ===");
  console.log(JSON.stringify(out, null, 1).slice(0, 6000));
}

main().catch((e) => {
  console.error("ERR", e);
  process.exit(1);
});
