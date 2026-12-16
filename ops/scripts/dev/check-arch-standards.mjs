/**
 * @module ops/scripts/dev/check-arch-standards
 * Automated Architecture, Monolith Ratchet, TSDoc/Comment Standards, and Mantine UI Consistency Gate.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";

export const DEFAULT_SCAN_DIRS = ["src", "web/src", "shared", "ops"];

export const MONOLITH_LINE_LIMIT = 1000;
export const WATCH_LINE_LIMIT = 500;

/**
 * Pre-existing >1,000-line non-test source files (ratchet baseline).
 * Any NEW file exceeding 1,000 lines fails the gate immediately.
 * As monoliths are split (e.g. Wave 1: Logs.tsx), remove them from this list.
 */
export const MONOLITH_BASELINE = new Set([
  "web/src/pages/EntityEditor.tsx",
  "web/src/components/MantineEntityList.tsx",
  "src/routes/click.ts",
  "src/routes/admin.ts",
  "src/lib/live-config-cache.ts",
  "src/lib/entities.ts",
  "web/src/pages/CreateReport.tsx",
  "web/src/lib/report.ts",
  "src/lib/report-object.ts",
]);

/**
 * Pre-existing bare suppression directives without inline/preceding justification comments.
 * Any NEW unjustified `@ts-ignore`, `@ts-expect-error`, or `eslint-disable` fails the gate.
 */
export const SUPPRESSION_BASELINE = new Set([
  "web/src/components/DateRange.tsx:224",
  "web/src/components/FlowBotUaEditor.tsx:30",
  "web/src/components/SearchObjectHits.tsx:27",
  "web/src/lib/bulk-group.ts:118",
  "web/src/pages/CreateReport.tsx:469",
]);

/**
 * Shared UI primitive wrappers allowed to render raw HTML controls/tables internally.
 */
export const ALLOWED_UI_WRAPPERS = new Set([
  "web/src/components/TcDataTable.tsx",
  "web/src/components/MantineEntityList.tsx",
  "web/src/components/Modal.tsx",
  "web/src/components/CursorPager.tsx",
  "web/src/components/ConfirmDialog.tsx",
]);

/**
 * Ratchet ceiling for raw HTML `<button>`, `<select>`, `<input>`, `<table>` occurrences
 * in `web/src/` outside `ALLOWED_UI_WRAPPERS` (after Wave 1 Logs.tsx migration).
 */
export const RAW_HTML_TOTAL_BASELINE = 352;
export const RAW_HTML_FILES_BASELINE = 80;

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  ".wrangler",
  "coverage",
  "playwright-report",
  "test-results",
]);

function isTestFile(rel) {
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(rel);
}

function isGeneratedOrDts(rel) {
  return rel.endsWith(".d.ts") || basename(rel) === "worker-configuration.d.ts";
}

function truncate(message) {
  const s = String(message ?? "").trim();
  return s.length > 200 ? `${s.slice(0, 200)}…` : s;
}

/**
 * Recursively collects non-test, non-`.d.ts` source files under `dirs`.
 * @param {string} rootDir - Repository root directory.
 * @param {string[]} [dirs] - Relative top-level directories to scan.
 * @returns {{ files: Map<string, string>, unreadable: Array<{ file: string, error: string }> }}
 */
export function collectArchFiles(rootDir, dirs = DEFAULT_SCAN_DIRS) {
  const files = new Map();
  const unreadable = [];

  const walk = (absDir, relPrefix) => {
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch (err) {
      unreadable.push({ file: relPrefix, error: truncate(err.message) });
      return;
    }
    for (const ent of entries) {
      if (SKIP_DIRS.has(ent.name)) continue;
      const abs = join(absDir, ent.name);
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        walk(abs, rel);
        continue;
      }
      if (!/\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(ent.name)) continue;
      if (isGeneratedOrDts(rel) || isTestFile(rel)) continue;
      try {
        files.set(rel, readFileSync(abs, "utf8"));
      } catch (err) {
        unreadable.push({ file: rel, error: truncate(err.message) });
      }
    }
  };

  for (const dir of dirs) {
    const abs = join(rootDir, dir);
    try {
      if (!statSync(abs).isDirectory()) continue;
    } catch {
      continue;
    }
    walk(abs, dir);
  }

  return { files, unreadable };
}

/**
 * Audits file line counts against monolith (>1,000L) and watch (500–999L) thresholds.
 * @param {Map<string, string>} files - Source file map.
 * @param {{ monolithBaseline?: Set<string>, maxLines?: number, warnLines?: number }} [opts]
 */
export function auditFileSizes(files, opts = {}) {
  const monolithBaseline = opts.monolithBaseline ?? MONOLITH_BASELINE;
  const maxLines = opts.maxLines ?? MONOLITH_LINE_LIMIT;
  const warnLines = opts.warnLines ?? WATCH_LINE_LIMIT;

  const monoliths = [];
  const watch = [];

  for (const [file, content] of files) {
    const lines = content.split("\n").length;
    if (lines > maxLines) {
      monoliths.push({ file, lines, baselined: monolithBaseline.has(file) });
    } else if (lines >= warnLines) {
      watch.push({ file, lines });
    }
  }

  monoliths.sort((a, b) => b.lines - a.lines);
  watch.sort((a, b) => b.lines - a.lines);

  const newMonoliths = monoliths.filter((m) => !m.baselined);
  const resolvedMonoliths = [...monolithBaseline].filter((f) => {
    const c = files.get(f);
    return !c || c.split("\n").length <= maxLines;
  });

  return { monoliths, watch, newMonoliths, resolvedMonoliths };
}

function hasModuleResponsibilityHeader(content) {
  const head = content.trimStart().slice(0, 600);
  return /^(?:\/\*\*[\s\S]*?\*\/|\/\/[^\n]+)/.test(head);
}

function hasAtModuleTag(content) {
  const head = content.trimStart().slice(0, 600);
  return /^\/\*\*[\s\S]*?@module\b/.test(head);
}

function hasSuppressionJustification(lines, idx) {
  const line = lines[idx].trim();
  // `// @ts-ignore reason` or `// @ts-expect-error reason` or `/* eslint-disable rule -- reason */`
  if (/@ts-(?:ignore|expect-error)\s+\S+/.test(line)) return true;
  if (/eslint-disable(?:-next-line|-line)?\s+[\w\-/@,\s]+--\s+\S+/.test(line)) return true;
  if (idx > 0) {
    const prev = lines[idx - 1].trim();
    if (prev.startsWith("//") || prev.startsWith("/*") || prev.startsWith("*")) {
      return prev.replace(/^[/\s*]+/, "").length >= 6;
    }
  }
  return false;
}

/**
 * Audits TSDoc coverage in `shared/`, justification on suppression directives, and module headers.
 * @param {Map<string, string>} files - Source file map.
 * @param {{ suppressionBaseline?: Set<string> }} [opts]
 */
export function auditCommentsAndTsdoc(files, opts = {}) {
  const suppressionBaseline = opts.suppressionBaseline ?? SUPPRESSION_BASELINE;
  const missingSharedModuleHeaders = [];
  const undocumentedSharedExports = [];
  const unjustifiedSuppressions = [];
  const baselinedSuppressions = [];
  let sharedTotalExports = 0;
  let sharedDocExports = 0;
  let totalFilesWithHeader = 0;

  for (const [file, content] of files) {
    if (hasModuleResponsibilityHeader(content)) {
      totalFilesWithHeader++;
    }

    const lines = content.split("\n");

    if (file.startsWith("shared/") && file.endsWith(".ts")) {
      if (!hasAtModuleTag(content)) {
        missingSharedModuleHeaders.push(file);
      }
      for (let i = 0; i < lines.length; i++) {
        const m = /^export\s+(?:async\s+)?(?:function|const|let|interface|type|class|enum)\s+([A-Za-z0-9_]+)/.exec(
          lines[i],
        );
        if (!m) continue;
        sharedTotalExports++;
        let j = i - 1;
        while (j >= 0 && lines[j].trim() === "") j--;
        const hasDoc = j >= 0 && (lines[j].trim().endsWith("*/") || lines[j].trim().startsWith("/**"));
        if (hasDoc) {
          sharedDocExports++;
        } else {
          undocumentedSharedExports.push({ file, line: i + 1, symbol: m[1] });
        }
      }
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!/^(?:\s*\/\/|\s*\/\*|.*\/\/|.*\/\*).*?(?:@ts-ignore|@ts-expect-error|eslint-disable)/.test(line)) continue;
      if (hasSuppressionJustification(lines, i)) continue;
      const loc = `${file}:${i + 1}`;
      if (suppressionBaseline.has(loc)) {
        baselinedSuppressions.push({ file, line: i + 1, text: line.trim() });
      } else {
        unjustifiedSuppressions.push({ file, line: i + 1, text: line.trim() });
      }
    }
  }

  return {
    sharedTotalExports,
    sharedDocExports,
    sharedCoveragePct: sharedTotalExports === 0 ? 100 : Math.round((sharedDocExports / sharedTotalExports) * 100),
    missingSharedModuleHeaders,
    undocumentedSharedExports,
    unjustifiedSuppressions,
    baselinedSuppressions,
    totalFiles: files.size,
    totalFilesWithHeader,
  };
}

/**
 * Audits `web/src/` for raw `<button>`, `<select>`, `<input>`, `<table>` outside allowed wrappers.
 * @param {Map<string, string>} files - Source file map.
 * @param {{ allowedWrappers?: Set<string>, totalBaseline?: number }} [opts]
 */
export function auditUiConsistency(files, opts = {}) {
  const allowedWrappers = opts.allowedWrappers ?? ALLOWED_UI_WRAPPERS;
  const totalBaseline = opts.totalBaseline ?? RAW_HTML_TOTAL_BASELINE;

  const counts = { button: 0, select: 0, input: 0, table: 0 };
  const perFile = [];

  for (const [file, content] of files) {
    if (!file.startsWith("web/src/") || !/\.tsx?$/.test(file) || allowedWrappers.has(file)) continue;
    const button = (content.match(/<button(?=[\s>])/g) || []).length;
    const select = (content.match(/<select(?=[\s>])/g) || []).length;
    const input = (content.match(/<input(?=[\s>])/g) || []).length;
    const table = (content.match(/<table(?=[\s>])/g) || []).length;
    const total = button + select + input + table;
    if (total > 0) {
      counts.button += button;
      counts.select += select;
      counts.input += input;
      counts.table += table;
      perFile.push({ file, button, select, input, table, total });
    }
  }

  perFile.sort((a, b) => b.total - a.total);
  const totalRaw = counts.button + counts.select + counts.input + counts.table;

  return {
    counts,
    totalRaw,
    totalBaseline,
    exceedsBaseline: totalRaw > totalBaseline,
    filesWithRawCount: perFile.length,
    topOffenders: perFile.slice(0, 15),
  };
}

/**
 * Runs all three architecture audits and returns structured gate results.
 * @param {string} rootDir - Repository root directory.
 * @param {{ strict?: boolean }} [opts]
 */
export function runArchAudit(rootDir, opts = {}) {
  const { files, unreadable } = collectArchFiles(rootDir);
  const sizes = auditFileSizes(files);
  const comments = auditCommentsAndTsdoc(files);
  const ui = auditUiConsistency(files);

  const errors = [];
  const warnings = [];

  if (sizes.newMonoliths.length > 0) {
    for (const m of sizes.newMonoliths) {
      errors.push(`New >1,000L monolith introduced: ${m.file} (${m.lines}L)`);
    }
  }
  if (comments.missingSharedModuleHeaders.length > 0) {
    for (const f of comments.missingSharedModuleHeaders) {
      errors.push(`Missing @module header in shared/: ${f}`);
    }
  }
  if (comments.undocumentedSharedExports.length > 0) {
    for (const e of comments.undocumentedSharedExports) {
      errors.push(`Undocumented export in shared/: ${e.file}:${e.line} (${e.symbol})`);
    }
  }
  if (comments.unjustifiedSuppressions.length > 0) {
    for (const s of comments.unjustifiedSuppressions) {
      errors.push(`Unjustified suppression directive: ${s.file}:${s.line}`);
    }
  }
  if (ui.exceedsBaseline) {
    errors.push(
      `Raw HTML controls in web/src (${ui.totalRaw}) exceed ratchet baseline (${ui.totalBaseline})`,
    );
  }
  if (unreadable.length > 0) {
    warnings.push(`${unreadable.length} unreadable file(s) skipped`);
  }
  if (comments.baselinedSuppressions.length > 0) {
    warnings.push(`${comments.baselinedSuppressions.length} baselined bare suppression(s) remaining`);
  }
  if (opts.strict && warnings.length > 0) {
    errors.push(...warnings);
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    sizes: {
      totalFiles: files.size,
      monolithCount: sizes.monoliths.length,
      watchCount: sizes.watch.length,
      monoliths: sizes.monoliths,
      resolvedMonoliths: sizes.resolvedMonoliths,
    },
    comments,
    ui,
  };
}

function main() {
  const args = process.argv.slice(2);
  const strict = args.includes("--strict");
  const json = args.includes("--json");
  const result = runArchAudit(process.cwd(), { strict });

  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exit(result.ok ? 0 : 1);
  }

  console.log(
    `[arch-standards] scanned ${result.sizes.totalFiles} files | >1000L: ${result.sizes.monolithCount} | 500-999L: ${result.sizes.watchCount}`,
  );
  console.log(
    `[arch-standards] shared/ TSDoc: ${result.comments.sharedDocExports}/${result.comments.sharedTotalExports} (${result.comments.sharedCoveragePct}%) | headers: ${result.comments.totalFilesWithHeader}/${result.comments.totalFiles}`,
  );
  console.log(
    `[arch-standards] web/src raw HTML outside wrappers: ${result.ui.totalRaw} (baseline <= ${result.ui.totalBaseline}) across ${result.ui.filesWithRawCount} files`,
  );

  if (result.sizes.resolvedMonoliths.length > 0) {
    console.log(`[arch-standards] resolved monoliths (can prune baseline): ${result.sizes.resolvedMonoliths.join(", ")}`);
  }
  for (const w of result.warnings) {
    console.warn(`[arch-standards] WARN: ${w}`);
  }
  for (const e of result.errors) {
    console.error(`[arch-standards] ERROR: ${e}`);
  }
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"))) {
  main();
}
