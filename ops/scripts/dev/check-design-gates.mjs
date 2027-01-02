// check-design-gates.mjs —— #881 / #1956 工程门禁：禁止「净新增」手写控件类、手写全屏浮层、
// 业务 CSS `!important`、40em 断点漂移、业务裸 `<Table>`/`<DataTable>` 与业务裸 `fetch()`。
//
// 只拦新增，不扫存量：本脚本只对 `git diff <base>...HEAD` 的**新增行**做正则检查，
// 同文件删除同 token 可抵扣，避免修改既有行时误报。
//
// 检查模式（命中任一 → exit 1，阻止 merge）：
//   1. 新增 `.tc-btn` / `.tc-select` / `.tc-input` / `.tc-modal` 类 token —— 手写控件，
//      应改用 Mantine Button/Select/TextInput/Modal 或统一的 mantine-theme 令牌体系。
//   2. 新增 `fixed inset-0` 手写全屏浮层 —— 应改用 Mantine Modal / Drawer。
//
// base 解析顺序（保证本地 / CI 都能确定性运行；解析不到则 fail-open 跳过，不误伤 lint）：
//   --base <ref>（CLI） > $DESIGN_GATE_BASE > $GITHUB_BASE_REF > origin/main > main
//
// 用法：node ops/scripts/dev/check-design-gates.mjs [--base <ref>]
// 说明：CI 的 lint job 是浅克隆（无 origin/main），本脚本会 fail-open 跳过；真正的
//       差异检查在本地 pre-push（`npm run lint` 尾链）与可行 base 的上下文中生效，
//       同时由 check-design-gates.test.mjs 对扫描逻辑做被动回归。
import { execFileSync } from "node:child_process";
import { basename } from "node:path";

// 类 token：`tc-` + btn/select/input/modal，前后都以非字母数字为界（含连字符前缀）。
// 例：`tc-btn`、`tc-btn-primary`、`tc-select` 命中；`tc-icon-btn`、`myTc-input` 不命中。
const TC_TOKEN = /(?<![\w-])tc-(?:btn|select|input|modal)(?![A-Za-z0-9])/g;
// 手写全屏浮层：Tailwind `fixed inset-0`。
const OVERLAY = /\bfixed\s+inset-0\b/g;
// 业务 CSS `!important`（豁免 prefers-reduced-motion 的 0.01ms / auto 规则与注释）。
const CSS_IMPORTANT = /!important\b/g;
const REDUCED_MOTION_IMPORTANT =
  /^\s*(?:animation-duration:\s*0\.01ms|animation-iteration-count:\s*1|transition-duration:\s*0\.01ms|scroll-behavior:\s*auto)\s*!important\s*;?\s*$/;
// 断点漂移：统一使用 48em / 48.0625em，禁新增 40em / 40.0625em。
const LEGACY_BREAKPOINT = /\b(?:max-width:\s*40em|min-width:\s*40\.0625em)\b/g;
// 裸 Mantine <Table> 与绕过 TcDataTable 的裸 <DataTable>（强制统一走 TcDataTable 以保证 aria-sort/列宽）。
const RAW_TABLE = /<Table(?:\s|>|$)/g;
const RAW_DATATABLE = /<DataTable(?:<|\s|>|$)/g;
// 业务裸 fetch()（强制统一走 apiFetch / apiFetchRaw）。
const RAW_FETCH = /(?<![.\w$])fetch\s*\(/g;

const TEST_FILE_RE = /\.(?:test|spec|stories)\.[tj]sx?$/;
const RAW_DATATABLE_ALLOWLIST = new Set([
  "web/src/components/TcDataTable.tsx",
  "web/src/components/MantineLogTable.tsx",
  "web/src/components/entity-list/EntityListTable.tsx",
]);
const RAW_FETCH_ALLOWLIST = new Set([
  "web/src/lib/api.ts",
  "web/src/lib/auth.ts",
  "web/src/lib/bootstrap.ts",
  "web/src/lib/rum.ts",
]);

function isCommentLine(content) {
  return /^\s*(?:\/\/|\/\*|\*(?!\s*[{,:[])|\{\/\*)/.test(content);
}

function isFetchMethodDecl(content) {
  return /\b(?:async\s+)?fetch\s*\([^)]*\)\s*(?::[^{=]+)?\{/.test(content);
}

const PATTERNS = [
  { re: TC_TOKEN, kind: "tc", msg: "新增手写控件类 token（#881 禁止，改用 Mantine/令牌体系）" },
  { re: OVERLAY, kind: "overlay", msg: "新增手写 `fixed inset-0` 全屏浮层（#881 禁止，改用 Mantine Modal/Drawer）" },
  {
    re: CSS_IMPORTANT,
    kind: "important",
    msg: "新增业务 CSS `!important`（#1956 禁止，请用 @layer 顺序或选择器权重替代）",
    applies: (file, content) =>
      file.endsWith(".css") && !isCommentLine(content) && !REDUCED_MOTION_IMPORTANT.test(content),
  },
  {
    re: LEGACY_BREAKPOINT,
    kind: "breakpoint",
    msg: "新增 `40em`/`40.0625em` 断点漂移（#1956 统一使用 `48em`/`48.0625em`）",
    applies: (file, content) => !TEST_FILE_RE.test(file) && !isCommentLine(content),
  },
  {
    re: RAW_TABLE,
    kind: "raw-table",
    msg: "新增裸 `<Table>`（#1956 禁止，请统一使用 `TcDataTable` 或带汇总行的 `ReportGrid`）",
    applies: (file, content) => file.endsWith(".tsx") && !TEST_FILE_RE.test(file) && !isCommentLine(content),
  },
  {
    re: RAW_DATATABLE,
    kind: "raw-datatable",
    msg: "新增绕过 `TcDataTable` 的裸 `<DataTable>`（#1956 禁止，确保可排序表统一接入 `aria-sort` 语义）",
    applies: (file, content) =>
      file.endsWith(".tsx") &&
      !TEST_FILE_RE.test(file) &&
      !RAW_DATATABLE_ALLOWLIST.has(file) &&
      !isCommentLine(content),
  },
  {
    re: RAW_FETCH,
    kind: "raw-fetch",
    msg: "新增业务裸 `fetch()`（#1956 禁止，请统一走 `apiFetch` / `apiFetchRaw`）",
    applies: (file, content) =>
      /\.[tj]sx?$/.test(file) &&
      !TEST_FILE_RE.test(file) &&
      !RAW_FETCH_ALLOWLIST.has(file) &&
      !isCommentLine(content) &&
      !isFetchMethodDecl(content),
  },
];

/**
 * 逐行遍历 `git diff -U0` 输出的**新增行**，产出 {file, line, content}。
 * 纯函数、无子进程，供本文件 `scanAddedLines` 与 #881 新增门禁
 * `check-ux-gates.mjs` 复用同一套「新文件/行号/新增行」基础设施，避免重复解析 diff。
 *
 * @param {string} diffText `git diff -U0 <base>...HEAD -- web/src` 的输出
 * @returns {Generator<{file: string, line: number, content: string}>}
 */
export function* iterAddedLines(diffText) {
  let file = null;
  let addLine = null; // 当前 hunk 新增行的 new-file 行号
  for (const line of diffText.split("\n")) {
    if (line.startsWith("+++")) {
      // `+++ b/web/src/foo.tsx` —— 记录当前文件（去掉 `+++ b/`）
      file = line.replace(/^\+\+\+\s+(?:b\/)?/, "").trim();
      addLine = null;
      continue;
    }
    if (line.startsWith("@@")) {
      // `@@ -l,a +r,b @@` —— r 是该 hunk 的 new-file 起始行
      const m = /^@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line);
      addLine = m ? Number(m[1]) : null;
      continue;
    }
    if (line.startsWith("+")) {
      const content = line.slice(1);
      const lineno = addLine;
      addLine = addLine == null ? null : addLine + 1;
      if (lineno != null) {
        yield { file, line: lineno, content };
      }
    }
  }
}

/**
 * 扫描 `git diff -U0` 输出的新增行，返回违规列表。
 * 纯函数（无 git / 子进程），便于 node --test 直接构造假 diff 验证。
 *
 * 只拦**净新增**：同一文件在 diff 中删除的同 token 行可抵扣新增行，用于区分
 * 「改了既有手写控件（如给现有行加响应式高度）」与「新建手写控件」。
 * 预算按文件累计、按 token 精确匹配；抵扣只对同一文件的删除行生效，跨文件不共享。
 *
 * @param {string} diffText `git diff -U0 <base>...HEAD -- web/src` 的输出
 * @returns {Array<{file: string, line: number|null, token: string, kind: string, msg: string}>}
 */
export function scanAddedLines(diffText) {
  const violations = [];
  const budget = collectRemovedTokens(diffText);
  for (const { file, line, content } of iterAddedLines(diffText)) {
    for (const { re, kind, msg, applies } of PATTERNS) {
      if (applies && !applies(file, content)) continue;
      re.lastIndex = 0;
      const hit = re.exec(content);
      if (hit) {
        const normalized = hit[0].replace(/\s+/g, "");
        const key = `${file}\u0000${kind}\u0000${normalized}`;
        const remaining = budget.get(key) ?? 0;
        if (remaining > 0) {
          budget.set(key, remaining - 1);
          continue;
        }
        violations.push({ file, line, token: hit[0], kind, msg });
      }
    }
  }
  return violations;
}

/** 统计每个文件在 diff 删除行中出现的门禁 token（供新增行抵扣）。 */
function collectRemovedTokens(diffText) {
  const counts = new Map();
  let file = null;
  for (const line of diffText.split("\n")) {
    if (line.startsWith("+++")) {
      file = line.replace(/^\+\+\+\s+(?:b\/)?/, "").trim();
      continue;
    }
    if (line.startsWith("---") || line.startsWith("@@") || !file) continue;
    if (!line.startsWith("-")) continue;
    const content = line.slice(1);
    for (const { re, kind, applies } of PATTERNS) {
      if (applies && !applies(file, content)) continue;
      re.lastIndex = 0;
      const hit = re.exec(content);
      if (hit) {
        const normalized = hit[0].replace(/\s+/g, "");
        const key = `${file}\u0000${kind}\u0000${normalized}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
  }
  return counts;
}

/** 判断某个 git ref 是否存在（本地仓库内可解析）。 */
function refExists(ref, cwd) {
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", ref], { cwd, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * 解析 base 引用。返回第一个可解析的 ref，否则 null。
 * @param {string[]} args CLI 参数
 * @param {{ refExists?: (ref: string, cwd: string) => boolean }} [opts]
 *   可选依赖注入，便于浅克隆（无 main/origin/main）下确定性单测；默认走真实 git 查询。
 * @returns {string|null}
 */
export function resolveBase(args, { refExists: existsRef = refExists } = {}) {
  const candidates = [];
  const idx = args.indexOf("--base");
  if (idx !== -1 && args[idx + 1]) candidates.push(args[idx + 1]);
  if (process.env.DESIGN_GATE_BASE) candidates.push(process.env.DESIGN_GATE_BASE);
  if (process.env.GITHUB_BASE_REF) {
    candidates.push(`origin/${process.env.GITHUB_BASE_REF}`);
    candidates.push(process.env.GITHUB_BASE_REF);
  }
  candidates.push("origin/main");
  candidates.push("main");
  const cwd = process.cwd();
  for (const ref of candidates) {
    if (existsRef(ref, cwd)) return ref;
  }
  return null;
}

function main() {
  const base = resolveBase(process.argv.slice(2));
  if (!base) {
    // CI 不能静默跳过：浅克隆/缺 base 时门禁必须明确失败，避免违规改动被放行。
    if (process.env.CI === "true" || process.env.CI === "1") {
      console.error(
        "[design-gates] CI 环境无法解析 base 引用 —— 拒绝 fail-open。请 checkout 完整历史或传入 --base / DESIGN_GATE_BASE。",
      );
      return 2;
    }
    console.warn("[design-gates] 无法解析 base 引用（浅克隆或无 origin/main）——跳过新增检查，不误伤 lint。");
    return 0;
  }
  let diff;
  try {
    diff = execFileSync("git", ["diff", "-U0", `${base}...HEAD`, "--", "web/src"], {
      encoding: "utf8",
      cwd: process.cwd(),
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (err) {
    console.error(`[design-gates] git diff 失败：${err.message}`);
    return 2;
  }
  const violations = scanAddedLines(diff);
  if (violations.length > 0) {
    console.error("[design-gates] #881/#1956 检测到禁止净新增的设计门禁违规（存量不在本轮收敛）：");
    for (const v of violations) {
      const at = v.line == null ? v.file : `${v.file}:${v.line}`;
      console.error(`  ${at}  命中「${v.token}」— ${v.msg}`);
    }
    console.error("[design-gates] 请改用 Mantine / TcDataTable / apiFetch / 48em 断点与 @layer 体系。");
    return 1;
  }
  console.log("[design-gates] 无净新增设计门禁违规 → PASS");
  return 0;
}

// 直接运行时（`node ops/scripts/dev/check-design-gates.mjs`）才执行 main；
// 被测试 import 时只导出纯函数。
if (process.argv[1] && basename(process.argv[1]) === "check-design-gates.mjs") {
  process.exitCode = main();
}
