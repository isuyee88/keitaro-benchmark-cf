// check-bundle.mjs —— F05 首屏包体预算门禁：entry JS gzip ≤120 kB。
// 读取 vite build 产物 dist/client/assets，找 index-*.js（入口），gzip 后与阈值比较。
// 用法：npm run build && npm run check:bundle
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const LIMIT_KB = 120;
const ASSETS = join(process.cwd(), "dist", "client", "assets");

let files;
try {
  files = readdirSync(ASSETS);
} catch {
  console.error(`[bundle] 缺少 ${ASSETS}，先跑 npm run build`);
  process.exit(2);
}

const entry = files.filter((f) => /^index-.*\.js$/.test(f));
if (entry.length !== 1) {
  console.error(`[bundle] 期望 1 个入口 index-*.js，实际 ${entry.length}: ${entry.join(", ")}`);
  process.exit(2);
}

const raw = readFileSync(join(ASSETS, entry[0]));
const gz = gzipSync(raw, { level: 9 }).length;
const kb = gz / 1024;
const pass = kb <= LIMIT_KB;
console.log(
  `[bundle] ${entry[0]} raw=${(raw.length / 1024).toFixed(2)} kB gzip=${kb.toFixed(2)} kB limit=${LIMIT_KB} kB → ${pass ? "PASS" : "FAIL"}`,
);

// 附：懒加载 chunk 清单（不计入首屏预算，供人工核对）
const chunks = files
  .filter((f) => f.endsWith(".js") && !f.startsWith("index-"))
  .map((f) => {
    const b = readFileSync(join(ASSETS, f));
    return { f, gzipKb: +(gzipSync(b, { level: 9 }).length / 1024).toFixed(2) };
  })
  .sort((a, b) => b.gzipKb - a.gzipKb);
for (const c of chunks) console.log(`[bundle] lazy ${c.f} gzip=${c.gzipKb} kB`);

process.exitCode = pass ? 0 : 1;
