#!/usr/bin/env node
// M6.5 PA-10：10 条标准用户任务的复跑入口。
// 用法：node ops/scripts/dev/user-tasks.mjs [--headed]
// 行为：跑 e2e/parity/user-tasks.spec.ts，解析 JSON 结果，
//       写 docs/parity/user-tasks.md（逐任务步骤 + 结果 + 卡点），有失败则 exit 1。
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../../..");
const REPORT = join(ROOT, "docs", "parity", "user-tasks.md");

// 步骤与 spec 内的 test.step 一一对应；任务只用已实现的 UI 主路径。
const TASKS = [
  {
    id: "任务 01",
    title: "登录并进入 Dashboard",
    steps: ["打开登录页", "输入用户名/密码并登录", "落到 Dashboard 且 KPI 面板可见"],
  },
  {
    id: "任务 02",
    title: "新建 Offer 并出现在列表",
    steps: ["进入 Offers 并打开创建弹层", "填写名称与 URL", "回列表可见新 Offer"],
  },
  {
    id: "任务 03",
    title: "编辑 Offer 名称并保存",
    steps: ["打开 Offer 详情", "改名并保存", "列表显示新名称"],
  },
  {
    id: "任务 04",
    title: "删除 Offer 后从列表消失",
    steps: ["打开 Offer 详情", "确认删除（归档语义）", "列表不再出现该行"],
  },
  {
    id: "任务 05",
    title: "在 Campaign 列表按名称搜索",
    steps: ["打开 Campaigns", "输入搜索词", "只剩匹配行"],
  },
  {
    id: "任务 06",
    title: "新建 Campaign 并设置默认 Offer",
    steps: ["进入 Campaigns 并新建", "填写名称并在 Tracking 页签填默认 Offer", "回读 Campaign 详情确认已保存"],
  },
  {
    id: "任务 07",
    title: "新建 Flow 并关联 Campaign",
    steps: ["进入 Flows 并新建", "填写名称与 Campaign ID", "列表可见新 Flow"],
  },
  {
    id: "任务 08",
    title: "创建报表并导出 CSV",
    steps: ["选择分组维度并创建", "报表出现数据", "导出 CSV（文件名含分组维度）"],
  },
  {
    id: "任务 09",
    title: "修改 Main Settings 并保存",
    steps: ["打开 Main settings", "修改落地页路径并保存", "显示已保存"],
  },
  {
    id: "任务 10",
    title: "从 Archive 恢复已删除对象",
    steps: ["打开 Archive 的 Offers 页签", "恢复归档对象", "空态提示出现"],
  },
];

function walkSuites(suites, out) {
  for (const suite of suites ?? []) {
    for (const spec of suite.specs ?? []) {
      const test = spec.tests?.[0];
      // 取最后一个 result：将来启用 retries 时以最终结果为准。
      const results = test?.results ?? [];
      const result = results[results.length - 1] ?? {};
      out.push({
        title: spec.title,
        status: result.status ?? (spec.ok ? "passed" : "failed"),
        duration: result.duration ?? 0,
        error: result.error?.message?.split("\n")[0] ?? "",
        steps: (result.steps ?? []).map((s) => s.title),
      });
    }
    walkSuites(suite.suites, out);
  }
  return out;
}

function taskNo(title) {
  const m = /任务 (\d{2})/.exec(title);
  return m ? Number(m[1]) : null;
}

const extra = process.argv.slice(2);
const jsonPath = join(mkdtempSync(join(tmpdir(), "user-tasks-")), "results.json");
const run = spawnSync(
  process.execPath,
  [
    join(ROOT, "node_modules/@playwright/test/cli.js"),
    "test",
    "e2e/parity/user-tasks.spec.ts",
    "--reporter=json",
    ...extra,
  ],
  {
    cwd: ROOT,
    env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: jsonPath },
    stdio: "inherit",
  },
);
if (run.error) console.error(`运行 Playwright 失败：${run.error.message}`);

let results = [];
try {
  results = walkSuites(JSON.parse(readFileSync(jsonPath, "utf8")).suites, []);
} catch (e) {
  console.error(`无法读取 Playwright JSON 结果：${e.message}`);
  process.exit(1);
}

const byNo = new Map();
for (const r of results) {
  const no = taskNo(r.title);
  if (no) byNo.set(no, r);
}

const passed = TASKS.filter((t) => byNo.get(Number(t.id.slice(-2)))?.status === "passed").length;
const stamp = new Date().toISOString();
const lines = [
  "# M6.5 PA-10 用户任务验收记录",
  "",
  `- 运行时间：${stamp}`,
  "- 命令：`node ops/scripts/dev/user-tasks.mjs`",
  `- 结果：${passed}/${TASKS.length} 通过`,
  "- 性质：脚本化模拟用户主路径（Playwright），接口使用固定 fixture / 内存桩；",
  "  证明 UI 流程可复跑，不替代真实用户手工走查与云端真实数据验收。",
  "- 阻断判定：任务断言失败、控制台 error、被 401 踢回登录页，任一出现即失败。",
  "",
  "| # | 任务 | 结果 | 用时 |",
  "|---|---|---|---|",
];

for (const t of TASKS) {
  const r = byNo.get(Number(t.id.slice(-2)));
  const status = r ? (r.status === "passed" ? "PASS" : `FAIL（${r.status}）`) : "MISSING";
  lines.push(`| ${t.id} | ${t.title} | ${status} | ${r ? `${r.duration} ms` : "—"} |`);
}

lines.push("", "## 逐任务步骤与卡点", "");
for (const t of TASKS) {
  const r = byNo.get(Number(t.id.slice(-2)));
  lines.push(`### ${t.id} · ${t.title}`, "");
  // 优先使用 Playwright 实际记录的 test.step；缺失时回退到脚本内的步骤说明。
  const steps = r?.steps?.length ? r.steps : t.steps;
  lines.push(steps.map((s, i) => `${i + 1}. ${s}`).join("\n"), "");
  if (!r) {
    lines.push("- 结果：MISSING（spec 中找不到对应任务）", "");
    continue;
  }
  lines.push(`- 结果：${r.status === "passed" ? "PASS" : "FAIL"}（${r.duration} ms）`);
  lines.push(`- 卡点：${r.error ? r.error : "无"}`, "");
}

lines.push(
  "## 备注",
  "",
  `- Playwright 退出码：${run.status ?? "unknown"}`,
  "- 卡点修复后重跑本脚本即可更新本文件。",
  "",
);

const fullRun = extra.length === 0;
if (fullRun) {
  writeFileSync(REPORT, lines.join("\n"), "utf8");
  console.log(`\nPA-10：${passed}/${TASKS.length} 通过；报告已写入 ${REPORT}`);
} else {
  // 部分运行（如 --grep 单条）不覆盖完整报告，避免把 10 条记录缩成 1 条。
  console.log(`\nPA-10（部分运行，不写报告）：${passed}/${TASKS.length} 通过`);
  console.log(lines.slice(0, 16).join("\n"));
}

const missing = TASKS.some((t) => !byNo.has(Number(t.id.slice(-2))));
if (run.status !== 0 || passed !== TASKS.length || missing) process.exit(1);
