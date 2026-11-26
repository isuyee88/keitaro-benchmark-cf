// parity-diff.mjs —— 离线解析两站语料，按模块并排输出结构差异（供人工判断交互/布局）。
// 用法：node ops/scripts/dev/parity/parity-diff.mjs <slug|all>
// 读 tmp/parity-corpus/{ours,keitaro}/<slug>.json。只读，不采集。
import { readFileSync, existsSync } from "node:fs";

const ROOT = process.env.CORPUS || "tmp/parity-corpus";
const load = (side, slug) => {
  const p = `${ROOT}/${side}/${slug}.json`;
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
};
const uniq = (a) => [...new Set(a)];
const texts = (arr) => uniq((arr || []).map((x) => (typeof x === "string" ? x : x.text || "")).filter(Boolean));

function report(slug) {
  const o = load("ours", slug);
  const k = load("keitaro", slug);
  if (!o && !k) return console.log(`=== ${slug} === (无数据)`);
  const L = [];
  L.push(`=== ${slug} ===`);
  L.push(`title  ours: ${o?.title || "-"}  |  kei: ${k?.title || "-"}`);
  L.push(`head   ours: ${JSON.stringify(o?.headings || [])}  |  kei: ${JSON.stringify(k?.headings || [])}`);
  const oh = o?.tables?.[0]?.headers || [];
  const kh = k?.tables?.[0]?.headers || [];
  L.push(`cols   ours(${oh.length}): ${JSON.stringify(oh)}`);
  L.push(`       kei (${kh.length}): ${JSON.stringify(kh)}`);
  L.push(`btn    ours: ${JSON.stringify(texts(o?.buttons))}`);
  L.push(`       kei : ${JSON.stringify(texts(k?.buttons))}`);
  const il = (d) =>
    uniq((d?.inputs || []).map((x) => x.ariaLabel || x.placeholder || x.name || x.type).filter(Boolean));
  L.push(`input  ours: ${JSON.stringify(il(o))}`);
  L.push(`       kei : ${JSON.stringify(il(k))}`);
  const sl = (d) => (d?.selects || []).map((s) => `${s.ariaLabel || s.name || "?"}(${s.optionCount})`);
  L.push(`select ours: ${JSON.stringify(sl(o))}`);
  L.push(`       kei : ${JSON.stringify(sl(k))}`);
  L.push(`tabs   ours: ${JSON.stringify(texts(o?.tabs))}  |  kei: ${JSON.stringify(texts(k?.tabs))}`);
  L.push(`body   ours=${(o?.bodyText || "").length}  kei=${(k?.bodyText || "").length}`);
  console.log(L.join("\n") + "\n");
}

const arg = process.argv[2] || "all";
if (arg === "all") {
  const slugs = JSON.parse(readFileSync(`${ROOT}/ours/index.json`, "utf8")).index.map((r) => r.slug);
  for (const s of slugs) report(s);
} else {
  report(arg);
}
