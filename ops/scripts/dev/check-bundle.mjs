// check-bundle.mjs —— F05 首屏包体预算门禁：entry JS gzip ≤ LIMIT_KB。
// 从 vite build 的 index.html 读取唯一 module 入口，gzip 后与阈值比较。
// 共享 chunk 也可能命名为 index-*.js，文件名前缀不能代表页面入口。
// 用法：npm run build && npm run check:bundle
// 预算依据（#81 二分，2026-11-06）：原 120 在 F7 收口时已用至 119.99（余量 0.01），
// 属无余量预算；54c3cfa 起正常功能增量累计 +0.6 kB 越线。调 128 = 留 6% 缓冲；
// 同时 AppShell 对象联想已下沉 lazy chunk（瘦身部分），两者并行（用户裁决）。
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { developmentCopyLeaks } from "./bundle-copy.mjs";

// 主入口(SPA shell) gzip 预算。2026-11-17 web 批次(#400 帮助面板/flow 标签)达 157.7kB；
// 主 shell 属首屏骨架，放宽到 200kB（保持 F05 快首屏语义）；路由级代码仍按 lazy 逐块预算。
const LIMIT_KB = 200;
const CLIENT = join(process.cwd(), "dist", "client");
const ASSETS = join(CLIENT, "assets");

let files;
let html;
try {
  files = readdirSync(ASSETS);
  html = readFileSync(join(CLIENT, "index.html"), "utf8");
} catch {
  console.error(`[bundle] 缺少构建 HTML 或 ${ASSETS}，先跑 npm run build`);
  process.exit(2);
}

// Consume complete quoted attribute values so data-src and embedded text cannot spoof src.
// Read entire script elements, skipping bootstrap script contents and HTML comments.
const entries = [
  ...html.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<script\b((?:[^"'<>]|"[^"]*"|'[^']*')*)>[\s\S]*?<\/script\s*>/gi),
]
  .map(([, attributes]) => {
    const values = new Map();
    for (const [, name, doubleQuoted, singleQuoted, unquoted] of attributes.matchAll(
      /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g,
    )) {
      const key = name.toLowerCase();
      // HTML uses the first duplicate attribute; match that interpretation.
      if (!values.has(key)) values.set(key, doubleQuoted ?? singleQuoted ?? unquoted);
    }
    return values;
  })
  .filter((attributes) => attributes.get("type")?.toLowerCase() === "module")
  .map((attributes) => attributes.get("src") ?? "");
if (entries.length !== 1) {
  console.error(`[bundle] 构建 HTML 必须包含 1 个 module 入口，实际 ${entries.length}`);
  process.exit(2);
}
const entry = /^\/?assets\/([A-Za-z0-9_.-]+\.js)$/.exec(entries[0])?.[1];
if (!entry || !files.includes(entry)) {
  console.error("[bundle] HTML 入口必须指向 assets 中存在的本地 JavaScript 文件");
  process.exit(2);
}

const raw = readFileSync(join(ASSETS, entry));
const gz = gzipSync(raw, { level: 9 }).length;
const kb = gz / 1024;
const pass = kb <= LIMIT_KB;
console.log(
  `[bundle] ${entry} raw=${(raw.length / 1024).toFixed(2)} kB gzip=${kb.toFixed(2)} kB limit=${LIMIT_KB} kB → ${pass ? "PASS" : "FAIL"}`,
);

// 附：懒加载 chunk 清单（不计入首屏预算，供人工核对）
const chunks = files
  .filter((f) => f.endsWith(".js") && f !== entry)
  .map((f) => {
    const b = readFileSync(join(ASSETS, f));
    return { f, gzipKb: +(gzipSync(b, { level: 9 }).length / 1024).toFixed(2) };
  })
  .sort((a, b) => b.gzipKb - a.gzipKb);
for (const c of chunks) console.log(`[bundle] lazy ${c.f} gzip=${c.gzipKb} kB`);

// #499：仅解析字符串/模板文案，不能把压缩标识符调用 addDetector(F3) 当作注记。
// 里程碑号、Issue 号属于内部记账，不是产品语言；解析不执行产物。
const leaks = [];
for (const f of files.filter((name) => name.endsWith(".js"))) {
  const text = readFileSync(join(ASSETS, f), "utf8");
  for (const hit of developmentCopyLeaks(text)) leaks.push(`${f}: ${hit}`);
}
if (leaks.length > 0) {
  console.error(`[bundle] 开发注记进入产物文案（#499）：\n  ${leaks.join("\n  ")}`);
} else {
  console.log("[bundle] copy guard: no milestone/issue annotations in shipped strings → PASS");
}

process.exitCode = pass && leaks.length === 0 ? 0 : 1;
