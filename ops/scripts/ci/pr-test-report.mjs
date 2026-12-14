import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_COMMENT_CHARS = 60000;
const MAX_EXCERPT_LINES = 80;
const MAX_EXCERPT_CHARS = 6000;
const ESC_CHAR_CODE = 27;

const ERROR_LINE_PATTERN =
  /(FAIL\b|ERROR\b|Error:|AssertionError|TypeError:|ReferenceError:|error TS\d+|not ok\s+\d+|Unhandled|Command failed|exit code [1-9])/i;

export const DEFAULT_PR_CHECKS = [
  { id: "01-lint", name: "Lint + Format", isTestCheck: false, command: "npm run lint" },
  { id: "02-typecheck", name: "Typecheck", isTestCheck: false, command: "npm run typecheck" },
  {
    id: "03-pr-report-self-test",
    name: "PR Report Anti-False-Success Self-Test",
    isTestCheck: true,
    command: "node --test ops/scripts/ci/pr-test-report.test.mjs",
  },
  { id: "04-unit", name: "Unit Tests (Vitest + QA)", isTestCheck: true, command: "npm run test" },
  { id: "05-ops", name: "Ops Release-Gate Self-Tests", isTestCheck: true, command: "npm run test:ops" },
  { id: "06-codex", name: "Codex Policy Check", isTestCheck: false, command: "npm run check:codex" },
];

export function stripAnsi(text) {
  const raw = String(text ?? "");
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    if (raw.charCodeAt(i) === ESC_CHAR_CODE && raw[i + 1] === "[") {
      i += 2;
      while (i < raw.length && !/[a-zA-Z]/.test(raw[i])) {
        i += 1;
      }
      continue;
    }
    out += raw[i];
  }
  return out;
}

export function detectFalseSuccessSignals(logText, { isTestCheck = true } = {}) {
  if (!isTestCheck) {
    return [];
  }
  const clean = stripAnsi(logText);
  const warnings = [];

  if (/no test files found/i.test(clean)) {
    warnings.push("未发现可执行测试文件（No test files found）");
  }
  const nodeSkipped = clean.match(/^#\s*skipped\s+(\d+)/m);
  if (nodeSkipped && Number(nodeSkipped[1]) > 0) {
    warnings.push(`node:test 存在 ${nodeSkipped[1]} 条 skipped 用例`);
  }
  const nodeTotal = clean.match(/^#\s*tests\s+(\d+)/m);
  if (nodeTotal && Number(nodeTotal[1]) === 0) {
    warnings.push("node:test 执行用例数为 0");
  }
  const vitestSkipped = clean.match(/\b(\d+)\s+skipped\b/i);
  if (vitestSkipped && Number(vitestSkipped[1]) > 0) {
    warnings.push(`Vitest 存在 ${vitestSkipped[1]} 条 skipped 用例`);
  }
  const zeroPass = /\b0\s+passed\b/i.test(clean) && !/\b[1-9]\d*\s+passed\b/i.test(clean);
  if (zeroPass) {
    warnings.push("测试输出显示 0 passed（疑似空跑）");
  }

  return warnings;
}

function findErrorLineIndices(lines) {
  const indices = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (ERROR_LINE_PATTERN.test(lines[i])) {
      indices.push(i);
    }
  }
  return indices;
}

function selectExcerptLines(lines, maxLines) {
  const matched = findErrorLineIndices(lines);
  if (matched.length === 0 || lines.length <= maxLines) {
    return lines.slice(-maxLines);
  }
  const picked = new Set();
  for (const idx of matched.slice(0, 12)) {
    const start = Math.max(0, idx - 2);
    const end = Math.min(lines.length - 1, idx + 4);
    for (let j = start; j <= end; j += 1) {
      picked.add(j);
    }
  }
  for (let j = Math.max(0, lines.length - 25); j < lines.length; j += 1) {
    picked.add(j);
  }
  return Array.from(picked)
    .sort((a, b) => a - b)
    .slice(-maxLines)
    .map((i) => lines[i]);
}

export function extractErrorExcerpt(logText, maxLines = MAX_EXCERPT_LINES) {
  const clean = stripAnsi(logText).trim();
  if (!clean) {
    return "(无日志输出)";
  }
  const selected = selectExcerptLines(clean.split(/\r?\n/), maxLines);
  const excerpt = selected.join("\n");
  if (excerpt.length > MAX_EXCERPT_CHARS) {
    return `...(已截断，仅保留末尾错误输出)\n${excerpt.slice(-MAX_EXCERPT_CHARS)}`;
  }
  return excerpt;
}

function normalizeMeta(meta) {
  const exitCode = meta.exitCode === null || meta.exitCode === undefined ? null : Number(meta.exitCode);
  const durationSec = Number.isFinite(Number(meta.durationSec)) ? Number(meta.durationSec) : 0;
  return {
    id: String(meta.id ?? "unknown"),
    name: String(meta.name ?? meta.id ?? "unknown"),
    command: String(meta.command ?? ""),
    outcome: String(meta.outcome ?? "unknown").toLowerCase(),
    exitCode,
    durationSec,
    isTestCheck: Boolean(meta.isTestCheck ?? true),
    deployPath: Boolean(meta.deployPath ?? false),
    reason: meta.reason ? String(meta.reason) : "",
  };
}

export function evaluateStep(meta, logText = "") {
  const base = normalizeMeta(meta);
  const cleanLog = stripAnsi(logText);

  if (base.outcome === "skipped" || base.exitCode === null) {
    const warnings = ["步骤被跳过或未产出退出码，禁止视为通过"];
    if (base.deployPath) {
      warnings.push("跳过型假成功：部署路径（E2E/部署）未执行，后续部署不会发生 → 判定失败");
    }
    if (base.reason) {
      warnings.push(`跳过原因：${base.reason}`);
    }
    return {
      ...base,
      status: "FALSE_SUCCESS_SKIPPED",
      badge: "⚠️ 跳过（假的成功）",
      blockingFailure: true,
      warnings,
      excerpt: extractErrorExcerpt(cleanLog || base.reason || "步骤未执行（skipped）"),
    };
  }
  if (base.outcome === "cancelled") {
    return {
      ...base,
      status: "CANCELLED",
      badge: "🚫 已取消",
      blockingFailure: true,
      warnings: ["步骤被取消，未完成验证"],
      excerpt: extractErrorExcerpt(cleanLog || "步骤被取消（cancelled）"),
    };
  }
  if (base.outcome !== "success" || base.exitCode !== 0) {
    return {
      ...base,
      status: "FAIL",
      badge: "❌ 失败",
      blockingFailure: true,
      warnings: [],
      excerpt: extractErrorExcerpt(cleanLog),
    };
  }

  const warnings = detectFalseSuccessSignals(cleanLog, {
    isTestCheck: base.isTestCheck,
  });
  if (warnings.length > 0) {
    return {
      ...base,
      status: "PASS_WITH_SKIP_WARNING",
      badge: "⚠️ 通过但含跳过/空跑告警",
      blockingFailure: false,
      warnings,
      excerpt: extractErrorExcerpt(cleanLog, 40),
    };
  }
  return {
    ...base,
    status: "PASS",
    badge: "✅ 通过",
    blockingFailure: false,
    warnings: [],
    excerpt: "",
  };
}

export function shouldFailWorkflow(evaluatedSteps) {
  if (!Array.isArray(evaluatedSteps) || evaluatedSteps.length === 0) {
    return true;
  }
  return evaluatedSteps.some((step) => step.blockingFailure);
}

function resolveHeadline({ failedCount, skippedCount, warningCount }) {
  if (skippedCount > 0 && failedCount > 0) {
    return "❌ 测试失败且检测到跳过（假的成功）";
  }
  if (skippedCount > 0) {
    return "⚠️ 检测到跳过（假的成功），门禁判定失败";
  }
  if (failedCount > 0) {
    return "❌ 测试失败";
  }
  if (warningCount > 0) {
    return "⚠️ 退出码为 0，但日志包含 skipped/空跑告警（请核查）";
  }
  return "✅ 全部测试通过（无跳过 / 无虚假成功）";
}

function formatStepRow(step) {
  const codeStr = step.exitCode === null ? "`null`" : `\`${step.exitCode}\``;
  const note =
    step.warnings.length > 0 ? step.warnings.join("；") : step.status === "FAIL" ? "存在错误，详见下方错误摘要" : "—";
  return `| **${step.name}** | ${step.badge} | ${codeStr} | ${step.durationSec} | \`${step.command}\` | ${note} |`;
}

function formatDetailLines(step) {
  const reason = step.warnings.length > 0 ? `- 告警：${step.warnings.join("；")}` : "- 告警：命令返回非零退出码";
  return [
    "",
    "<details open>",
    `<summary><b>${step.name}</b> — ${step.badge}（exitCode=${step.exitCode ?? "null"}）</summary>`,
    "",
    `- 命令：\`${step.command}\``,
    reason,
    "",
    "```text",
    step.excerpt || "(无日志输出)",
    "```",
    "</details>",
  ];
}

export function buildReportMarkdown({
  evaluatedSteps,
  commitSha = "unknown",
  runUrl = "",
  prNumber = "",
  generatedAt = new Date().toISOString(),
}) {
  const failedCount = evaluatedSteps.filter((s) => s.status === "FAIL").length;
  const skippedCount = evaluatedSteps.filter(
    (s) => s.status === "FALSE_SUCCESS_SKIPPED" || s.status === "CANCELLED",
  ).length;
  const warningCount = evaluatedSteps.filter((s) => s.status === "PASS_WITH_SKIP_WARNING").length;
  const hasBlockingFailure = shouldFailWorkflow(evaluatedSteps);
  const headline = resolveHeadline({ failedCount, skippedCount, warningCount });
  const deploySteps = evaluatedSteps.filter((s) => s.deployPath);
  const deployBlocked = deploySteps.some((s) => s.blockingFailure);
  const deployLine =
    deploySteps.length === 0
      ? null
      : deployBlocked
        ? "- **部署链路**: ❌ 部署路径（E2E）未执行或未通过 → 后续部署不会发生，整体判定失败（跳过型假成功）"
        : "- **部署链路**: ✅ 部署路径（E2E）检查通过";

  const lines = [
    "<!-- pr-ci-test-report -->",
    `## PR 自动测试与门禁报告：${headline}`,
    "",
    `- **Commit**: \`${commitSha}\``,
    prNumber ? `- **PR**: #${prNumber}` : null,
    runUrl ? `- **Workflow Run**: [查看完整日志](${runUrl})` : null,
    `- **生成时间**: ${generatedAt}`,
    `- **统计**: 总计 ${evaluatedSteps.length} 项 ｜ ❌ 失败 ${failedCount} ｜ ⚠️ 跳过/取消（假成功拦截） ${skippedCount} ｜ ⚠️ 日志跳过告警 ${warningCount}`,
    deployLine,
    "",
    "| 检查项 | 结论 | 退出码 | 耗时(s) | 命令 | 异常 / 假成功说明 |",
    "| :--- | :--- | :---: | :---: | :--- | :--- |",
    ...evaluatedSteps.map(formatStepRow),
  ].filter((item) => item !== null);

  const detailSteps = evaluatedSteps.filter((s) => s.blockingFailure || s.warnings.length > 0);
  if (detailSteps.length > 0) {
    lines.push("", "### 详细错误信息与假成功核查");
    for (const step of detailSteps) {
      lines.push(...formatDetailLines(step));
    }
  } else {
    lines.push("", "> 所有检查项均真实执行并返回退出码 `0`，未检测到 `skipped` 步骤或测试空跑。");
  }

  let markdown = `${lines.join("\n")}\n`;
  if (markdown.length > MAX_COMMENT_CHARS) {
    markdown = `${markdown.slice(0, MAX_COMMENT_CHARS - 120)}\n\n...(报告超长已截断，完整日志请查看 Workflow Run)\n`;
  }
  return { markdown, hasBlockingFailure };
}

export async function postPrComment({ repo, prNumber, body, token, fetchImpl = globalThis.fetch }) {
  if (!repo || !prNumber || !token) {
    return {
      ok: false,
      status: 0,
      error: "缺少 repo / prNumber / token，无法自动回写 PR 评论",
    };
  }
  const url = `https://api.github.com/repos/${repo}/issues/${prNumber}/comments`;
  const res = await fetchImpl(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: JSON.stringify({ body }),
  });

  if (!res.ok) {
    const errText = await res.text();
    return { ok: false, status: res.status, error: errText.slice(0, 500) };
  }
  const payload = await res.json();
  return { ok: true, status: res.status, url: payload.html_url ?? "" };
}

export function runCheckCommand(check, resultsDir) {
  mkdirSync(resultsDir, { recursive: true });
  const startMs = Date.now();
  const proc = spawnSync("bash", ["-o", "pipefail", "-c", check.command], {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  const durationSec = Math.round((Date.now() - startMs) / 1000);
  const exitCode = typeof proc.status === "number" ? proc.status : 1;
  const outcome = exitCode === 0 ? "success" : "failure";
  const logText = `${proc.stdout ?? ""}${proc.stderr ?? ""}`;

  const meta = {
    id: check.id,
    name: check.name,
    command: check.command,
    outcome,
    exitCode,
    durationSec,
    isTestCheck: Boolean(check.isTestCheck),
  };
  writeFileSync(join(resultsDir, `${check.id}.log`), logText, "utf8");
  writeFileSync(join(resultsDir, `${check.id}.meta.json`), JSON.stringify(meta, null, 2), "utf8");
  return evaluateStep(meta, logText);
}

function loadEvaluatedSteps(resultsDir) {
  const metaFiles = existsSync(resultsDir)
    ? readdirSync(resultsDir)
        .filter((f) => f.endsWith(".meta.json"))
        .sort()
    : [];

  if (metaFiles.length === 0) {
    return [
      evaluateStep(
        {
          id: "missing-results",
          name: "CI 结果文件采集",
          command: "results-dir scan",
          outcome: "skipped",
          exitCode: null,
          durationSec: 0,
        },
        `未在 ${resultsDir} 中发现任何 *.meta.json 结果文件，疑似全部测试被跳过。`,
      ),
    ];
  }

  return metaFiles.map((file) => {
    const meta = JSON.parse(readFileSync(join(resultsDir, file), "utf8"));
    const logPath = join(resultsDir, `${meta.id}.log`);
    const logText = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
    return evaluateStep(meta, logText);
  });
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      args[key] = true;
    } else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
}

export async function runCli(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const resultsDir = resolve(String(args["results-dir"] ?? ".ci-report"));
  const outputMd = resolve(String(args["output-md"] ?? join(resultsDir, "report.md")));
  const commitSha = String(args.commit ?? process.env.GITHUB_SHA ?? "unknown");
  const runUrl = String(args["run-url"] ?? "");
  const prNumber = String(args["pr-number"] ?? "");
  const repo = String(args.repo ?? process.env.GITHUB_REPOSITORY ?? "");

  const evaluatedSteps = args.run
    ? DEFAULT_PR_CHECKS.map((check) => runCheckCommand(check, resultsDir))
    : loadEvaluatedSteps(resultsDir);

  const { markdown, hasBlockingFailure } = buildReportMarkdown({
    evaluatedSteps,
    commitSha,
    runUrl,
    prNumber,
  });

  mkdirSync(dirname(outputMd), { recursive: true });
  writeFileSync(outputMd, markdown, "utf8");
  if (process.env.GITHUB_STEP_SUMMARY) {
    writeFileSync(process.env.GITHUB_STEP_SUMMARY, markdown, { flag: "a" });
  }

  let commentResult = null;
  if (args["post-comment"]) {
    const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? "";
    commentResult = await postPrComment({
      repo,
      prNumber,
      body: markdown,
      token,
    });
    if (!commentResult.ok) {
      console.error(`[pr-test-report] 回写 PR 评论失败 (${commentResult.status}): ${commentResult.error}`);
    }
  }

  return { outputMd, hasBlockingFailure, evaluatedSteps, commentResult };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const { hasBlockingFailure, commentResult } = await runCli();
  if (hasBlockingFailure && process.argv.includes("--fail-on-issue")) {
    process.exitCode = 1;
  } else if (commentResult && !commentResult.ok) {
    process.exitCode = 2;
  }
}
