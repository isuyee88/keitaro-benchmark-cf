// campaign-parity.mjs —— 双标签 Campaign 编辑器逐字段对标驱动（真实 CDP 操作）。
// 用法：node ops/scripts/dev/campaign-parity.mjs
// 前提：Edge 已开 CDP ws://127.0.0.1:9222；本平台(p.isuyee.com)与 Keitaro(demo.keitaro.io) 均已登录。
// 输出：tmp/camp-parity/ 截图 + stdout 字段矩阵 JSON。
import { mkdirSync, writeFileSync } from "node:fs";

const CDP = "http://127.0.0.1:9222";
const OUT = "tmp/camp-parity";
const OURS_CAMPAIGN = process.env.OURS_CAMPAIGN ?? "4123421"; // /campaigns/<id>
const KEITARO_CAMPAIGN = process.env.KEITARO_CAMPAIGN ?? "";
const OURS_URL = "https://p.isuyee.com/campaigns/" + OURS_CAMPAIGN;
const KEITARO_BASE = "https://demo.keitaro.io/admin/#!/campaigns/" + (KEITARO_CAMPAIGN || "");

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
  await sleep(6000);
}

/** 提取当前页所有表单字段：label/控件/值/选项。 */
async function dumpFields(client) {
  const res = await client.send("Runtime.evaluate", {
    expression: `(()=>{
      const els=[].concat(
        [...document.querySelectorAll('input,select,textarea')].map(el=>{
          const grp=el.closest('.form-group')||el.parentElement||el;
          const lb=(el.closest('label')?.innerText)||grp.querySelector('label.control-label,label')?.innerText||el.getAttribute('placeholder')||'';
          return {
            label:lb.trim(),
            tag:el.tagName,
            type:el.type||'',
            value:(el.type==='checkbox'||el.type==='radio')?String(el.checked):String(el.value||'').slice(0,60),
            options:el.tagName==='SELECT'?[...el.options].map(o=>o.text).filter(Boolean):null
          };
        })
      );
      return {url:location.href, fields:els};
    })()`,
    returnByValue: true,
    awaitPromise: true,
  });
  return res?.result?.value;
}

async function screenshot(client, name) {
  const s = await client.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${OUT}/${name}.png`, Buffer.from(s.data, "base64"));
  console.log("  [shot]", name);
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const pages = await (await fetch(`${CDP}/json`)).json();
  const oursFound = pages.find((p) => p.type === "page" && (p.url || "").includes("p.isuyee.com"));
  const keitFound = pages.find((p) => p.type === "page" && (p.url || "").includes("keitaro.io"));
  let keitTab = keitFound?.id;
  const browser = await connectTarget(oursFound.id); // root tab用于 createTarget
  if (!keitFound) {
    const t = await browser.send("Target.createTarget", { url: "about:blank" });
    keitTab = t.targetId;
  }
  console.log("URLs to open:", { ours: OURS_URL, keitaro: KEITARO_BASE || "(pick: keitaro campaign editor)" });
  // 本平台
  const ours = await connectTarget(oursFound.id);
  await nav(ours, OURS_URL);
  const oursTabs = await ours.send("Runtime.evaluate", {
    expression: `[...document.querySelectorAll('a,button,[role=tab],span')].map(e=>e.textContent.trim()).filter(t=>/General|Lists|Tracking|Parameters|S2S|Notes/i.test(t))`,
    returnByValue: true,
  });
  console.log("OURS tabs:", JSON.stringify(oursTabs?.result?.value));
  const oursFields = await dumpFields(ours);
  await screenshot(ours, "ours-general");
  console.log("OURS fields count:", oursFields?.fields?.length, JSON.stringify(oursFields).slice(0, 1200));
  ours.close();
  // Keitaro（若给了 campaign id）
  if (KEITARO_CAMPAIGN) {
    const kt = await connectTarget(keitTab);
    await nav(kt, KEITARO_BASE);
    const ktFields = await dumpFields(kt);
    await screenshot(kt, "keitaro-general");
    console.log("KEITARO fields count:", ktFields?.fields?.length, JSON.stringify(ktFields).slice(0, 1200));
    kt.close();
  } else {
    console.log("KEITARO_CAMPAIGN 未指定：跳过（可设环境变量 KEITARO_CAMPAIGN=<id>）");
  }
  browser.close();
}

main().catch((e) => {
  console.error("ERR", e);
  process.exit(1);
});
