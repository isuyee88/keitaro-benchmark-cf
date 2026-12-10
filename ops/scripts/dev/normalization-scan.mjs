#!/usr/bin/env node
// 归一化专项扫描：文档 / 路由 / UI 主题 的重复与散落量化。
//
// 用途：为「清理前三问」提供证据（全仓引用、存量依赖、测试/文档承诺），
// 避免凭感觉删除。只读，不修改任何源文件。
//
// 用法（仓库根目录）：
//   node ops/scripts/dev/normalization-scan.mjs [--out tmp/normalization-scan.json]
//
// 口径说明：
//   - docs 分 live(活契约) / archive(历史归档)：带日期且命中 brief/audit/review/report/handoff/
//     evidence/triage/ledger/todo/checklist/disposition/recon 视为归档候选。
//   - 路由重复必须按「app.ts 挂载前缀 + 路径」判定；只看 router 内路径会把各 router 的 "/" 误判为重复。
//   - 主题只统计 web/src 下非测试文件。
import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, relative, dirname } from "node:path";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
};
const OUT = arg("out", "tmp/normalization-scan.json");
const ROOT = ".";

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".git",
  "tmp",
  "playwright-report",
  "test-results",
  ".wrangler",
  "worktrees",
]);

function walk(dir, filter, acc = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, filter, acc);
    else if (filter(p)) acc.push(p);
  }
  return acc;
}
const rel = (p) => relative(ROOT, p).replace(/\\/g, "/");
const read = (p) => readFileSync(p, "utf8");

// ---------------- A. docs 分类 ----------------
const LIVE_PATTERNS = [/contract/i, /schema/i, /architecture/i, /design/i, /adr/i, /metrics/i];
const ARCHIVE_HINT = [
  /20\d\d-\d\d-\d\d/,
  /brief/i,
  /audit/i,
  /review/i,
  /report/i,
  /handoff/i,
  /evidence/i,
  /triage/i,
  /ledger/i,
  /todo/i,
  /checklist/i,
  /disposition/i,
  /recon/i,
];

const mdFiles = walk("docs", (p) => p.endsWith(".md")).filter((p) => !rel(p).endsWith("docs/README.md"));
const docs = mdFiles.map((p) => {
  const text = read(p);
  const path = rel(p);
  const title = (text.match(/^#\s+(.+)$/m) ?? ["", ""])[1].trim();
  const dated = /20\d\d-\d\d-\d\d/.test(path);
  const archiveHint = ARCHIVE_HINT.some((re) => re.test(path));
  const liveHint = LIVE_PATTERNS.some((re) => re.test(path));
  const bucket = archiveHint && (dated || !liveHint) ? "archive" : "live";
  return { path, title, chars: text.length, lines: text.split("\n").length, bucket };
});
const byBucket = { live: [], archive: [] };
for (const d of docs) byBucket[d.bucket].push(d);
const sum = (arr, k) => arr.reduce((s, x) => s + x[k], 0);

// ---------------- B. 路由（按挂载前缀） ----------------
const appText = existsSync("src/app.ts") ? read("src/app.ts") : "";
const mountMap = new Map();
for (const m of appText.matchAll(/app\.route\(\s*["'`]([^"'`]+)["'`]\s*,\s*([A-Za-z0-9_]+)/g)) mountMap.set(m[2], m[1]);
for (const m of appText.matchAll(/app\.route\(\s*`([^`]+)`\s*,\s*([A-Za-z0-9_]+)/g)) mountMap.set(m[2], m[1]);

const routeFiles = walk("src/routes", (p) => p.endsWith(".ts") && !p.includes(".test.") && !p.endsWith(".d.ts"));
const endpoints = [];
for (const p of routeFiles) {
  const text = read(p);
  const router = (text.match(/const\s+(\w+)\s*=\s*new\s+Hono/) ?? ["", ""])[1];
  const mount = mountMap.get(router) ?? `?(${router})`;
  for (const m of text.matchAll(/\.(get|post|put|patch|delete)\(\s*["'`]([^"'`]+)["'`]/g)) {
    const path = m[2];
    const fullPath = (mount.replace(/\/$/, "") + (path.startsWith("/") ? path : `/${path}`)).replace(/\/+/g, "/");
    endpoints.push({ file: rel(p), router, mount, method: m[1].toUpperCase(), path, fullPath });
  }
}
const byFull = new Map();
for (const e of endpoints) {
  const k = `${e.method} ${e.fullPath}`;
  if (!byFull.has(k)) byFull.set(k, []);
  byFull.get(k).push(e);
}
const realDuplicates = [...byFull.entries()]
  .filter(([, es]) => new Set(es.map((e) => e.file)).size > 1)
  .map(([k, es]) => ({ endpoint: k, files: [...new Set(es.map((e) => e.file))] }));

const SEMANTIC_SUFFIX =
  /\/(summary|bootstrap|over|group|stats|dashboard|snapshot|status|health|import|export|search)(\/|$)/;
const sameSemantics = endpoints
  .filter((e) => SEMANTIC_SUFFIX.test(e.fullPath))
  .map((e) => `${e.method} ${e.fullPath}  ← ${e.file}`)
  .sort();

// ---------------- C. UI 主题散落 ----------------
//
// 口径修正（2026-12-10，由并行 track 的实测推翻 v2）：
//   朴素正则 `/#[0-9a-fA-F]{3,8}\b/` 会把 **GitHub Issue 引用**（#539 / #1148 / #97）
//   当成色值。实测 MantineEntityList / EntityEditor / Trends / CreateReport 的"82/38/25/21 处 hex"
//   里**真实色值全为 0**，全是 issue 引用。因此本工具同时输出四个口径，禁止只看 A：
//     A hexNaive      朴素匹配（含 issue 引用与注释）——不可当工作量
//     B hexRenderable 剥离注释 + 排除纯十进制 issue 引用（1–4 位且无 hex 字母）
//     C hexEqualToToken  B 中与 styles.css 已声明 --tc-* 值**逐字相等**者——真正的可归一化面
//   注意 B 的已知偏差：纯十进制三位灰阶（#000/#111）会被 issue 引用规则误排除，建议统一写 6 位形式。
const stripComments = (src) =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, " ") // block comment
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1 ") // line comment（避开 https://）
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, " "); // JSX comment

const webFiles = walk("web/src", (p) => /\.(tsx?|css)$/.test(p) && !p.includes(".test."));

// styles.css 里声明的 token 值集合（用于口径 C）
const stylesPath = webFiles.find((p) => rel(p).endsWith("web/src/styles.css"));
const tokenValues = new Set();
if (stylesPath) {
  for (const m of read(stylesPath).matchAll(/--tc-[a-z0-9-]+\s*:\s*(#[0-9a-fA-F]{3,8})\b/g))
    tokenValues.add(m[1].toLowerCase());
}

let hexNaive = 0,
  hexRenderable = 0,
  hexEqualToToken = 0,
  rawPx = 0,
  cssVarUses = 0,
  mantineProps = 0,
  inlineStyle = 0;
const hexByFile = [];
for (const p of webFiles) {
  const raw = read(p);
  const text0 = stripComments(raw);
  // 口径 B/C 还要排除 **token 声明行本身**（`--tc-x: #fff` 是单一真源，不是重复）。
  const text = text0.replace(/--(?:tc|mantine)-[a-z0-9-]+\s*:\s*#[0-9a-fA-F]{3,8}\b/gi, " ");
  const all = raw.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
  hexNaive += all.length;
  // 排除纯十进制 1–4 位（issue 引用），其余按可渲染色值计
  const renderable = (text.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).filter((h) => {
    const body = h.slice(1);
    return !(/^\d{1,4}$/.test(body) && !/[a-f]/i.test(body));
  });
  hexRenderable += renderable.length;
  const eq = renderable.filter((h) => tokenValues.has(h.toLowerCase())).length;
  hexEqualToToken += eq;
  if (renderable.length)
    hexByFile.push({ file: rel(p), hexNaive: all.length, hexRenderable: renderable.length, hexEqualToToken: eq });
  rawPx += (text.match(/\b\d+px\b/g) ?? []).length;
  cssVarUses += (text.match(/var\(--mantine-|var\(--tc-/g) ?? []).length;
  mantineProps += (text.match(/\b(c|bg|color|radius|p|px|py|mt|mb|ml|mr|gap|fz|fw|lh|w|h)=/g) ?? []).length;
  inlineStyle += (text.match(/style=\{\{/g) ?? []).length;
}
hexByFile.sort((a, b) => b.hexRenderable - a.hexRenderable);

const report = {
  generatedAt: new Date().toISOString(),
  docs: {
    count: docs.length,
    totalChars: sum(docs, "chars"),
    totalLines: sum(docs, "lines"),
    live: { count: byBucket.live.length, chars: sum(byBucket.live, "chars"), lines: sum(byBucket.live, "lines") },
    archive: {
      count: byBucket.archive.length,
      chars: sum(byBucket.archive, "chars"),
      lines: sum(byBucket.archive, "lines"),
    },
    liveTop: [...byBucket.live]
      .sort((a, b) => b.chars - a.chars)
      .slice(0, 15)
      .map((d) => ({ path: d.path, chars: d.chars })),
    archiveTop: [...byBucket.archive]
      .sort((a, b) => b.chars - a.chars)
      .slice(0, 40)
      .map((d) => ({ path: d.path, chars: d.chars })),
  },
  routes: { fileCount: routeFiles.length, endpointCount: endpoints.length, realDuplicates, sameSemantics },
  theme: {
    webFileCount: webFiles.length,
    hexNaive,
    hexRenderable,
    hexEqualToToken,
    rawPx,
    cssVarUses,
    mantineProps,
    inlineStyle,
    topHexFiles: hexByFile.slice(0, 20),
  },
};
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(report, null, 2), "utf8");

const D = report.docs;
const pctOf = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : "0%");
console.log("=== A. docs ===");
console.log(`total: ${D.count} files / ${D.totalChars} chars / ${D.totalLines} lines`);
console.log(`  live:    ${D.live.count} files / ${D.live.chars} chars (${pctOf(D.live.chars, D.totalChars)})`);
console.log(`  archive: ${D.archive.count} files / ${D.archive.chars} chars (${pctOf(D.archive.chars, D.totalChars)})`);

console.log("\n=== B. routes ===");
console.log(
  `files=${report.routes.fileCount} endpoints=${report.routes.endpointCount} realDuplicates=${realDuplicates.length}`,
);
console.log(`semantic-similar=${sameSemantics.length}`);

console.log("\n=== C. theme（A 含 issue 引用，不可当工作量；C 才是可归一化面）===");
const T = report.theme;
console.log(
  `webFiles=${T.webFileCount}  A(naive)=${T.hexNaive}  B(renderable)=${T.hexRenderable}  C(=token)=${T.hexEqualToToken}  rawPx=${T.rawPx}  cssVar=${T.cssVarUses}  mantineProps=${T.mantineProps}  inlineStyle=${T.inlineStyle}`,
);
console.log("  注：C 仍包含 theme.ts / chart-palette.ts / kpi-card-contrast.ts 这类**合法单一真源**，");
console.log("  真实可归一面需人工判定；A 绝不能当工作量（实测 82 处 hex 的组件真实色值为 0）。");
for (const f of T.topHexFiles.slice(0, 10)) {
  console.log(
    `  A=${String(f.hexNaive).padStart(3)} B=${String(f.hexRenderable).padStart(3)} C=${String(f.hexEqualToToken).padStart(2)}  ${f.file}`,
  );
}
console.log(`\nwrote ${OUT}`);
