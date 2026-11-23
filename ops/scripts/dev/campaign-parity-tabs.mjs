// campaign-parity-tabs.mjs —— 双标签 Campaign 编辑器全 Tab 逐步对标驱动（真实 CDP 操作）。
// 用法：node ops/scripts/dev/campaign-parity-tabs.mjs [tabsCsv]
//   可选 tabsCsv 覆盖要遍历的 tab 名（以逗号分隔）。
// 前提：Edge CDP ws://127.0.0.1:9222；p.isuyee.com 与 demo.keitaro.io 均已登录。
// 输出：tmp/camp-parity/?/ 两端每 tab 截图 + fields JSON；stdout 汇总矩阵。
import { mkdirSync, writeFileSync } from "node:fs";

const CDP = "http://127.0.0.1:9222";
const OUT = "tmp/camp-parity/tabs";
const OURS_CAMPAIGN = process.env.OURS_CAMPAIGN ?? "41";
const KEITARO_CAMPAIGN = process.env.KEITARO_CAMPAIGN ?? "2";
const OURS_URL = `https://p.isuyee.com/campaigns/${OURS_CAMPAIGN}`;
const KEITARO_CAMPAIGN_URL = `https://demo.keitaro.io/admin/#!/campaigns/${KEITARO_CAMPAIGN}`;
// 要遍历的 tab 集合（大小写都不严格，用包含匹配）。
const TABS = (process.argv[2] || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connectTarget(targetId) {
  const w = new WebSocket(`ws://127.0.0.1:9222/devtools/page/${targetId}`);
  let id = 0;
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
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        const i = ++id;
        pending.set(i, { r: resolve, j: reject });
        w.send(JSON.stringify({ id: i, method, params }));
      }),
    close: () => w.close(),
  };
}

async function nav(client, url) {
  await client.send("Page.navigate", { url });
  await sleep(6500);
}

async function evalJS(client, expression) {
  const res = await client.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  return res?.result?.value;
}

async function screenshot(client, path) {
  const s = await client.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(path, Buffer.from(s.data, "base64"));
}

/** 提取当前页的表单字段。 */
function dumpFieldsExpression() {
  return `(()=>{
    const els=[].concat(
      [...document.querySelectorAll('input,select,textarea')].map(el=>{
        const grp=el.closest('.form-group,.field-group,tr,li')||el.parentElement||el;
        const lb=grp.querySelector('label.control-label,label')?.innerText||el.closest('label')?.innerText||el.getAttribute('placeholder')||'';
        return {
          label:lb.trim(), tag:el.tagName, type:el.type||'',
          value:(el.type==='checkbox'||el.type==='radio')?String(el.checked):String(el.value||'').slice(0,80),
          options:el.tagName==='SELECT'?[...el.options].map(o=>o.text).filter(Boolean).slice(0,20):null
        };
      })
    );
    return {url:location.href, fields:els};
  })()`;
}

/** 返回当前页可点击的 tab 名列表（按出现顺序，去重）。 */
async function listTabs(client) {
  return await evalJS(
    client,
    `[...new Set([...document.querySelectorAll('a,button,[role=tab],li,span,div')]
      .map(e=>e.textContent.trim()).filter(t=>t&&t.length<=40)
    )]`,
  );
}

function normalizeTab(name) {
  return name.toLowerCase().replace(/[\s_]/g, "");
}

/** 点击与 target 匹配（含匹配）的 tab，返回是否成功。 */
async function clickTab(client, target) {
  const targetN = normalizeTab(target);
  return await evalJS(
    client,
    `(()=>{
      const els=[...document.querySelectorAll('a,button,[role=tab],li')];
      const el=els.find(e=>(e.textContent.trim()||'').toLowerCase().replace(/[\\s_]/g,'')===${JSON.stringify(targetN)})
        || els.find(e=>{
            const n=(e.textContent.trim()||'').toLowerCase().replace(/[\\s_]/g,'');
            return n.length>1 && n.indexOf(${JSON.stringify(targetN)})>=0 && n.length<=40;
          });
      if(el){ el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:window})); return true; }
      return false;
    })()`,
  );
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const pages = await (await fetch(`${CDP}/json`)).json();
  const oursFound = pages.find((p) => p.type === "page" && (p.url || "").includes("p.isuyee.com"));
  const keitFound = pages.find((p) => p.type === "page" && (p.url || "").includes("keitaro.io"));

  if (!oursFound) throw new Error("未找到 p.isuyee.com 标签");
  if (!keitFound) throw new Error("未找到 demo.keitaro.io 标签");

  const report = {
    ours: { tab: `${OURS_CAMPAIGN}`, tabs: {}, screens: 0 },
    keitaro: { tab: `${KEITARO_CAMPAIGN}`, tabs: {}, screens: 0 },
  };

  // —— 本平台 ——
  {
    const ours = await connectTarget(oursFound.id);
    await nav(ours, OURS_URL);
    const tabs = TABS.length ? TABS : ["General", "Lists", "Tracking", "Parameters", "S2S", "Notes"];
    for (const t of tabs) {
      const ok = await clickTab(ours, t);
      await sleep(2000);
      const fields = await evalJS(ours, dumpFieldsExpression());
      await screenshot(ours, `${OUT}/ours-${normalizeTab(t)}.png`);
      report.ours.tabs[normalizeTab(t) || "current"] = {
        matched: !!ok,
        url: fields?.url,
        count: fields?.fields?.length,
        fields: fields?.fields?.slice(0, 80),
      };
      report.ours.screens++;
    }
    ours.close();
  }

  // —— Keitaro ——
  {
    const kt = await connectTarget(keitFound.id);
    await nav(kt, KEITARO_CAMPAIGN_URL);
    const tabs = TABS.length
      ? TABS
      : ["General", "Tracking", "Parameters", "Postbacks", "Notes", "Cost", "Targetings", "Links"];
    for (const t of tabs) {
      const ok = await clickTab(kt, t);
      await sleep(2000);
      // Keitaro 可能是 hash 路由/弹层编辑器，等待内容变化
      const fields = await evalJS(kt, dumpFieldsExpression());
      await screenshot(kt, `${OUT}/keitaro-${normalizeTab(t)}.png`);
      report.keitaro.tabs[normalizeTab(t) || "current"] = {
        matched: !!ok,
        url: fields?.url,
        count: fields?.fields?.length,
        fields: fields?.fields?.slice(0, 80),
      };
      report.keitaro.screens++;
    }
    kt.close();
  }

  writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
  // 打印紧凑矩阵
  console.log("=== OUR SIDE tabs ===");
  for (const [k, v] of Object.entries(report.ours.tabs)) {
    console.log(`${k}: matched=${v.matched} fields=${v.count}`);
    const top = (v.fields || [])
      .slice(0, 12)
      .map((f) => `[${f.label} ${f.type}${f.options ? "/opts" : ""}]`)
      .join(" ");
    console.log("   " + top.slice(0, 500));
  }
  console.log("=== KEITARO tabs ===");
  for (const [k, v] of Object.entries(report.keitaro.tabs)) {
    console.log(`${k}: matched=${v.matched} fields=${v.count}`);
    const top = (v.fields || [])
      .slice(0, 12)
      .map((f) => `[${f.label} ${f.type}${f.options ? "/opts" : ""}]`)
      .join(" ");
    console.log("   " + top.slice(0, 500));
  }
}

main().catch((e) => {
  console.error("ERR", e);
  process.exit(1);
});
