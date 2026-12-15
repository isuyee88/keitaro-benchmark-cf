// check-ux-gates.mjs —— #881 Phase 4 工程门禁：触控目标 / 横向溢出 / 可读性 静态审计。
//
// 与 check-design-gates.mjs 的差异：它只拦「新增行」；本门禁同时**审计存量**（WARN）
// 与**拦新增**（ERROR），并复用它导出的 `resolveBase` / `iterAddedLines` 基础设施，
// 不重复解析 `--base` 与 git diff 新增行。
//
// 严重度口径（本地 lint / CI `quality` 均经 `npm run lint` 尾链）：
//   - ERROR（exit 1，阻止 merge）：**新增 diff 行**上的触控目标过小、横向溢出。
//   - WARN（仅提示，不阻断）：存量既有代码的同类问题，以及所有可读性（行高/字号）问题。
//   对既有代码只报告、不自动改，防止误伤用户既有能力（#881 纪律）。
//
// base 解析完全复用 check-design-gates.mjs 的 resolveBase：
//   --base <ref>（CLI） > $DESIGN_GATE_BASE > $GITHUB_BASE_REF > origin/main > main
// 解析不到 base 时 fail-open 跳过差异检查（不误伤 lint），与 design-gates 一致。
//
// 用法：node ops/scripts/dev/check-ux-gates.mjs [--base <ref>]
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join, sep } from "node:path";

import { iterAddedLines, resolveBase } from "./check-design-gates.mjs";

// ── 口径阈值 ────────────────────────────────────────────────────────────────
/** 触控友好最小显式像素高度/宽度（px）。Mantine 默认控件高 ~36，显式小于此视为过小。 */
export const TOUCH_MIN_PX = 36;
/** 375px 窄屏视口；固定宽度 / min-width 超过它必然产生横向溢出。 */
export const VIEWPORT_PX = 375;
/** 可读性：字号下限（px）。 */
export const FONT_MIN_PX = 13;
/** 可读性：密集行高下限（无单位倍数）。 */
export const LINE_HEIGHT_MIN = 1.4;

// 交互元素信号：Mantine 控件家族 / 原生控件 / data-mantine-component。
// 命中才触发「触控目标过小」检查，降低对纯展示元素的误报。
const INTERACTIVE_RE =
  /\b(Button|ActionIcon|IconButton|CloseButton|Input|TextInput|Textarea|NumberInput|Select|MultiSelect|Autocomplete|TagsInput|JsonInput|PinInput|Checkbox|Radio|Switch|NativeSelect|SegmentedControl|Rating|Slider|Chip|Badge|CopyButton|Menu\.Target|Popover\.Target|Tooltip\.Target|HoverCard\.Target|Affix)\b|\b(button|a|input|select|textarea)\b|data-mantine-component/;

// 显式像素尺寸：内联 style（React camelCase，如 minHeight，值常带引号）或 Tailwind 不定长 token。
const HEIGHT_CHECKS = [
  /(?:^|[^-\w])(?:min-?height|height)\s*:\s*['"]?(\d+(?:\.\d+)?)px/i,
  /h-\[(\d+(?:\.\d+)?)px\]/,
  /min-h-\[(\d+(?:\.\d+)?)px\]/,
];
const WIDTH_CHECKS = [
  /(?:^|[^-\w])(?:min-?width|width)\s*:\s*['"]?(\d+(?:\.\d+)?)px/i,
  // Match complete utilities, including responsive variants; max-w is a shrinkable cap.
  /(?<![\w-])w-\[(\d+(?:\.\d+)?)px\]/,
  /(?<![\w-])min-w-\[(\d+(?:\.\d+)?)px\]/,
];
// A small maximum can still cap an interactive element's hit target.
const TOUCH_WIDTH_CHECKS = [...WIDTH_CHECKS, /(?<![\w-])max-w-\[(\d+(?:\.\d+)?)px\]/];

function pixelValues(content, checks) {
  return checks.flatMap((re) =>
    Array.from(content.matchAll(new RegExp(re.source, re.flags + "g")), (match) => Number(match[1])),
  );
}

// 内联 style（overflowX，值带引号）或 Tailwind（overflow-x-hidden）。
const OVERFLOW_X_RE = /(?:^|[^-\w])overflow-?x\s*:\s*['"]?(hidden|auto|scroll)|overflow-x-(hidden|auto|scroll)/i;

// 可读性：行高（无单位倍数）与字号（px），内联 style 或 Tailwind token。
const LINE_HEIGHT_RE = /(?:^|[^-\w])line-?height\s*:\s*['"]?(\d+(?:\.\d+)?)\b/i;
const FONT_SIZE_CHECKS = [/(?:^|[^-\w])font-?size\s*:\s*['"]?(\d+(?:\.\d+)?)px/i, /text-\[(\d+(?:\.\d+)?)px\]/];

/**
 * 对单行内容做 UX 审计，返回命中列表。纯函数，便于 node --test 构造假行验证。
 *
 * @param {string} content 单行源码（不带换行）
 * @param {{isAdded?: boolean}} opts isAdded=true 表示这是新增 diff 行（触控/溢出升为 ERROR）
 * @returns {Array<{kind: 'touch'|'overflow'|'readability', severity: 'error'|'warn', token: string, msg: string}>}
 */
export function checkLine(content, { isAdded = false } = {}) {
  const findings = [];

  // 触控目标过小：仅交互元素，且显式像素 height/width 任一小 < TOUCH_MIN_PX。
  // 同一行可能同时匹配内联与 Tailwind（如 min-w-[...] 也含 w-[...]），只取最小尺寸发一条。
  if (INTERACTIVE_RE.test(content)) {
    const pxValues = pixelValues(content, [...HEIGHT_CHECKS, ...TOUCH_WIDTH_CHECKS]);
    const min = pxValues.length > 0 ? Math.min(...pxValues) : null;
    if (min != null && min < TOUCH_MIN_PX) {
      findings.push({
        kind: "touch",
        severity: isAdded ? "error" : "warn",
        token: `尺寸 ${min}px`,
        msg: `交互元素显式尺寸 ${min}px < ${TOUCH_MIN_PX}px，触控目标过小（#881，建议 >= 40px）`,
      });
    }
  }

  // 横向溢出：overflow-x 或固定宽度超 375px 视口。
  const overflowM = OVERFLOW_X_RE.exec(content);
  if (overflowM) {
    findings.push({
      kind: "overflow",
      severity: isAdded ? "error" : "warn",
      token: overflowM[0].trim(),
      msg: "显式 overflow-x 可能截断/隐藏横向内容或导致溢出（#881）",
    });
  }
  const widths = pixelValues(content, WIDTH_CHECKS);
  const maxWidth = widths.length > 0 ? Math.max(...widths) : null;
  if (maxWidth != null && maxWidth > VIEWPORT_PX) {
    findings.push({
      kind: "overflow",
      severity: isAdded ? "error" : "warn",
      token: `宽度 ${maxWidth}px`,
      msg: `固定宽度 ${maxWidth}px > ${VIEWPORT_PX}px 视口，窄屏必然横向溢出（#881）`,
    });
  }

  // 可读性（始终 WARN）：行高过密、字号过小。
  const lh = LINE_HEIGHT_RE.exec(content);
  if (lh && Number(lh[1]) < LINE_HEIGHT_MIN) {
    findings.push({
      kind: "readability",
      severity: "warn",
      token: `行高 ${lh[1]}`,
      msg: `行高 ${lh[1]} < ${LINE_HEIGHT_MIN}，文本过密不利阅读（#881）`,
    });
  }
  for (const re of FONT_SIZE_CHECKS) {
    const m = re.exec(content);
    if (m) {
      const px = Number(m[1]);
      if (px < FONT_MIN_PX) {
        findings.push({
          kind: "readability",
          severity: "warn",
          token: `字号 ${px}px`,
          msg: `font-size ${px}px < ${FONT_MIN_PX}px，过小不利阅读（#881）`,
        });
      }
    }
  }

  return findings;
}

/**
 * 递归收集 `dir` 下的 .tsx 文件（相对仓库根路径，正斜杠，与 git diff 路径对齐）。
 * @param {string} dir 绝对或相对路径
 * @param {string[]} out 输出收集
 * @returns {string[]}
 */
export function collectTsxFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsxFiles(p, out);
    } else if (entry.name.endsWith(".tsx")) {
      out.push(p);
    }
  }
  return out;
}

/** 把普通分路径归一化为 git diff 风格的正斜杠相对路径。 */
export function toSlashRel(path) {
  return path.split(sep).join("/");
}

function main() {
  const base = resolveBase(process.argv.slice(2));
  if (!base) {
    if (process.env.CI === "true" || process.env.CI === "1") {
      console.error(
        "[ux-gates] CI 环境无法解析 base 引用 —— 拒绝 fail-open。请 checkout 完整历史或传入 --base / DESIGN_GATE_BASE。",
      );
      return 2;
    }
    console.warn("[ux-gates] 无法解析 base 引用（浅克隆或无 origin/main）——跳过新增差异检查，不误伤 lint。");
    return 0;
  }

  // 1. 解析新增 diff 行：文件 → Set<行号>。
  const added = new Map();
  try {
    const diff = execFileSync("git", ["diff", "-U0", `${base}...HEAD`, "--", "web/src"], {
      encoding: "utf8",
      cwd: process.cwd(),
      maxBuffer: 64 * 1024 * 1024,
    });
    for (const { file, line } of iterAddedLines(diff)) {
      if (!added.has(file)) added.set(file, new Set());
      added.get(file).add(line);
    }
  } catch (err) {
    console.error(`[ux-gates] git diff 失败：${err.message}`);
    return 2;
  }

  // 2. 扫描全部 web/src/**/*.tsx；新增行升 ERROR，存量行 WARN。
  const findings = [];
  for (const file of collectTsxFiles("web/src")) {
    const rel = toSlashRel(file);
    const addedSet = added.get(rel);
    const lines = readFileSync(file, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const isAdded = addedSet ? addedSet.has(i + 1) : false;
      for (const f of checkLine(lines[i], { isAdded })) {
        findings.push({ ...f, file: rel, line: i + 1 });
      }
    }
  }

  const errors = findings.filter((f) => f.severity === "error");
  const warns = findings.filter((f) => f.severity === "warn");

  for (const f of errors) {
    console.error(`  ${f.file}:${f.line}  [ERROR] 命中「${f.token}」— ${f.msg}`);
  }
  for (const f of warns) {
    console.warn(`  ${f.file}:${f.line}  [WARN ] 命中「${f.token}」— ${f.msg}`);
  }

  if (errors.length > 0) {
    console.error(
      `[ux-gates] ${errors.length} 处新增触控/溢出问题阻止 merge（存量 ${warns.length} 处仅 WARN，不自动改，防误伤既有能力）。`,
    );
    return 1;
  }
  if (warns.length === 0) {
    console.log("[ux-gates] 无新增触控/溢出问题，无存量 WARN → PASS");
  } else {
    console.log(`[ux-gates] 无新增触控/溢出问题 → PASS（存量 WARN ${warns.length} 处，仅提示）`);
  }
  return 0;
}

if (process.argv[1] && basename(process.argv[1]) === "check-ux-gates.mjs") {
  process.exitCode = main();
}
