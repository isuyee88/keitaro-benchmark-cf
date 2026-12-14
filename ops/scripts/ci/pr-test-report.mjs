import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_COMMENT_CHARS = 60000;
const MAX_EXCERPT_LINES = 80;
const MAX_EXCERPT_CHARS = 6000;

export function stripAnsi(text) {
  return String(text ?? "").replace(/\u001b\[[0-9;]*[a-zA-Z]/g, "");
}

export function detectFalseSuccessSignals(logText, { isTestCheck = true } = {}) {
  const clean = stripAnsi(logText);
  const warnings = [];

  if (isTestCheck) {
    if (/no test files found/i.test(clean)) {
      warnings.push("未发现可执行测试文件（No test files found）");
    }

    const nodeSkippedMatch = clean.match(/^#\s*skipped\s+(\d+)/m);
    if (nodeSkippedMatch && Number(nodeSkippedMatch[1]) > 0) {
      warnings.push(`node:test 存在 ${nodeSkippedMatch[1]} 条 skipped 用例`);
    }

    const nodeTestsMatch = clean.match(/^#\s*tests\s+(\d+)/m);
    if (nodeTestsMatch && Number(nodeTestsMatch[1]) === 0) {
      warnings.push("node:test 执行用例数为 0");
    }

    const vitestSkippedMatch = clean.match(/\b(\d+)\s+skipped\b/i);
    if (vitestSkippedMatch && Number(vitestSkippedMatch[1]) > 0) {
      warnings.push(`Vitest 存在 ${vitestSkippedMatch[1]} 条 skipped 用例`);
    }

    const vitestZeroPass =
      /\b0\s+passed\b/i.test(clean) && !/\b[1-9]\d*\s+passed\b/i.test(clean);
    if (vitestZeroPass) {
      warnings.push("测试输出显示 0 passed（疑似空跑）");
    }
  }

  return warnings;
}

export function extractErrorExcerpt(logText, maxLines = MAX_EXCERPT_LINES) {
  const clean = stripAnsi(logText).trim();
  if (!clean) {
    return "(无日志输出)";
  }

  const lines = clean.split(/\r?\n/);
  const errorPattern =
    /(FAIL\b|ERROR\b|Error:|AssertionError|TypeError:|ReferenceError:|error TS\d+|not ok\s+\d+|✖|×\s+|Unhandled|Command failed|exit code [1-9])/i;

  const matchedIndices = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (errorPattern.test(lines[i])) {
      matchedIndices.push(i);
    }
  }

  let selected;
  if (matchedIndices.length > 0 && lines.length > maxLines) {
    const picked = new Set();
    for (const idx of matchedIndices.slice(0, 12)) {
      const start = Math.max(0, idx - 2);
      const end = Math.min(lines.length - 1, idx + 4);
      for (let j = start; j <= end; j += 1) {
        picked.add(j);
      }
    }
    const tailStart = Math.max(0, lines.length - 25);
    for (let j = tailStart; j < lines.length; j += 1) {
      picked.add(j);
    }
    const sorted = Array.from(picked).sort((a, b) => a - b);
    selected = sorted.slice(-maxLines).map((i) => lines[i]);
  } else {
    selected = lines.slice(-maxLines);
  }

  let excerpt = selected.join("\n");
  if (excerpt.length > MAX_EXCERPT_CHARS) {
    excerpt = `...(已截断，仅保留末尾错误输出)\n${excerpt.slice(-MAX_EXCERPT_CHARS)}`;
  }
  return excerpt;
}

export function evaluateStep(meta, logText = "") {
  const id = String(meta.id ?? "unknown");
  const name = String(meta.name ?? id);
  const command = String(meta.command ?? "");
  const outcome = String(meta.outcome ?? "unknown").toLowerCase();
  const exitCode =
    meta.exitCode === null || meta.exitCode === undefined
      ? null
      : Number(meta.exitCode);
  const durationSec = Number.isFinite(Number(meta.durationSec))
    ? Number(meta.durationSec)
    : 0;
  const isTestCheck = Boolean(meta.isTestCheck ?? true);
  const cleanLog = stripAnsi(logText);

  if (outcome === "skipped" || exitCode === null) {
    return {
      id,
      name,
      command,
      outcome,
      exitCode,
      durationSec,
      status: "FALSE_SUCCESS_SKIPPED",
      badge: "⚠️ 跳过（假的成功）",
      blockingFailure: true,
      warnings: ["步骤被跳过或未产出退出码，禁止视为通过"],
      excerpt: extractErrorExcerpt(cleanLog || "步骤未执行（skipped）"),
    };
  }

  if (outcome === "cancelled") {
    return {
      id,
      name,
      command,
      outcome,
      exitCode,
      durationSec,
      status: "CANCELLED",
      badge: "🚫 已取消",
      blockingFailure: true,
      warnings: ["步骤被取消，未完成验证"],
      excerpt: extractErrorExcerpt(cleanLog || "步骤被取消（cancelled）"),
    };
  }

  if (outcome !== "success" || exitCode !== 0) {
    return {
      id,
      name,
      command,
      outcome,
      exitCode,
      durationSec,
      status: "FAIL",
      badge: "❌ 失败",
      blockingFailure: true,
      warnings: [],
      excerpt: extractErrorExcerpt(cleanLog),
    };
  }

  const warnings = detectFalseSuccessSignals(cleanLog, { isTestCheck });
  if (warnings.length > 0) {
    return {
      id,
      name,
      command,
      outcome,
      exitCode,
      durationSec,
      status: "PASS_WITH_SKIP_WARNING",
      badge: "⚠️ 通过但含跳过/空跑告警",
      blockingFailure: false,
      warnings,
      excerpt: extractErrorExcerpt(cleanLog, 40),
    };
  }

  return {
    id,
    name,
    command,
    outcome,
    exitCode,
    durationSec,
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

export function buildReportMarkdown({
  evaluatedSteps,
  commitSha = "unknown",
  runUrl = "",
  prNumber = "",
  generatedAt = new Date().toISOString(),
}) {
  const failedSteps = evaluatedSteps.filter((s) => s.status === "FAIL");
  const skippedSteps = evaluatedSteps.filter(
    (s) => s.status === "FALSE_SUCCESS_SKIPPED" || s.status === "CANCELLED",
  );
  const warningSteps = evaluatedSteps.filter(
    (s) => s.status === "PASS_WITH_SKIP_WARNING",
  );
  const hasBlockingFailure = shouldFailWorkflow(evaluatedSteps);

  let headline = "✅ 全部测试通过（无跳过 / 无虚假成功）";
  if (skippedSteps.length > 0 && failedSteps.length > 0) {
    headline = "❌ 测试失败且检测到跳过（假的成功）";
  } else if (skippedSteps.length > 0) {
    headline = "⚠️ 检测到跳过（假的成功），门禁判定失败";
  } else if (failedSteps.length > 0) {
    headline = "❌ 测试失败";
  } else if (warningSteps.length > 0) {
    headline = "⚠️ 退出码为 0，但日志包含 skipped/空跑告警（请核查）";
  }

  const lines = [
    "<!-- pr-ci-test-report -->",
    `## PR 自动测试与门禁报告：${headline}`,
    "",
    `- **Commit**: \`${commitSha}\``,
    prNumber ? `- **PR**: #${prNumber}` : null,
    runUrl ? `- **Workflow Run**: [查看完整日志](${runUrl})` : null,
    `- **生成时间**: ${generatedAt}`,
    `- **统计**: 总计 ${evaluatedSteps.length} 项 ｜ ❌ 失败 ${failedSteps.length} ｜ ⚠️ 跳过/取消（假成功拦截） ${skippedSteps.length} ｜ ⚠️ 日志跳过告警 ${warningSteps.length}`,
    "",
    "| 检查项 | 结论 | 退出码 | 耗时(s) | 命令 | 异常 / 假成功说明 |",
    "| :--- | :--- | :---: | :---: | :--- | :--- |",
  ].filter((item) => item !== null);

  for (const step of evaluatedSteps) {
    const codeStr = step.exitCode === null ? "`null`" : `\`${step.exitCode}\``;
    const note =
      step.warnings.length > 0
        ? step.warnings.join("；")
        : step.status === "FAIL"
          ? "存在错误，详见下方错误摘要"
          : "—";
    lines.push(
      `| **${step.name}** | ${step.badge} | ${codeStr} | ${step.durationSec} | \`${step.command}\` | ${note} |`,
    );
  }

  const detailSteps = evaluatedSteps.filter(
    (s) => s.blockingFailure || s.warnings.length > 0,
  );

  if (detailSteps.length > 0) {
    lines.push("", "### 详细错误信息与假成功核查");
    for (const step of detailSteps) {
      lines.push(
        "",
        "<details open>",
        `<summary><b>${step.name}</b> — ${step.badge}（exitCode=${step.exitCode ?? "null"}）</summary>`,
        "",
        `- 命令：\`${step.command}\``,
        step.warnings.length > 0
          ? `- 告警：${step.warnings.join("；")}`
          : "- 告警：命令返回非零退出码",
        "",
        "```text",
        step.excerpt || "(无日志输出)",
        "```",
        "</details>",
      );
    }
  } else {
    lines.push(
      "",
      "> 所有检查项均真实执行并返回退出码 `0`，未检测到 `skipped` 步骤或测试空跑。",
    );
  }

  let markdown = `${lines.join("\n")}\n`;
  if (markdown.length > MAX_COMMENT_CHARS) {
    markdown = `${markdown.slice(0, MAX_COMMENT_CHARS - 120)}\n\n...(报告超长已截断，完整日志请查看 Workflow Run)\n`;
  }

  return { markdown, hasBlockingFailure };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        args[key] = true;
      } else {
        args[key] = next;
        i += 1;
      }
    }
  }
  return args;
}

export function runCli(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const resultsDir = resolve(String(args["results-dir"] ?? ".ci-report"));
  const outputMd = resolve(
    String(args["output-md"] ?? join(resultsDir, "report.md")),
  );
  const commitSha = String(args.commit ?? process.env.GITHUB_SHA ?? "unknown");
  const runUrl = String(args["run-url"] ?? "");
  const prNumber = String(args["pr-number"] ?? "");

  const metaFiles = existsSync(resultsDir)
    ? readdirSync(resultsDir)
        .filter((f) => f.endsWith(".meta.json"))
        .sort()
    : [];

  const evaluatedSteps = metaFiles.map((file) => {
    const metaPath = join(resultsDir, file);
    const meta = JSON.parse(readFileSync(metaPath, "utf8"));
    const logPath = join(resultsDir, `${meta.id}.log`);
    const logText = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
    return evaluateStep(meta, logText);
  });

  if (evaluatedSteps.length === 0) {
    evaluatedSteps.push(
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
    );
  }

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

  return { outputMd, hasBlockingFailure, evaluatedSteps };
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const { hasBlockingFailure } = runCli();
  if (hasBlockingFailure && process.argv.includes("--fail-on-issue")) {
    process.exitCode = 1;
  }
}
