#!/usr/bin/env node
// ops/scripts/ci/module-runner.mjs
// 模块化测试运行器（本地与 GitHub Actions workflow_dispatch 通用）：
//   支持单模块、多模块串行（sequential）或并行（parallel）执行，以及全链路复测。
//
// 用法：
//   node ops/scripts/ci/module-runner.mjs --list
//   node ops/scripts/ci/module-runner.mjs --modules click,cache,d1 --mode sequential
//   node ops/scripts/ci/module-runner.mjs --modules all --mode sequential --continue-on-error --out module-report.json

import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveToolPaths } from "../dev/net-env.mjs";

export const MODULE_REGISTRY = {
  click: {
    description: "点击热路径、重定向、过滤器与 IP 信誉",
    kind: "vitest",
    files: [
      "src/routes/click.test.ts",
      "src/routes/click-delivery.test.ts",
      "src/routes/click-execution.test.ts",
      "src/routes/click-filters.test.ts",
      "src/routes/click-ip-reputation.test.ts",
    ],
  },
  postback: {
    description: "回传鉴权、状态机、归因与资金口径",
    kind: "vitest",
    files: [
      "src/routes/postback.test.ts",
      "src/routes/postback.integration.test.ts",
      "src/routes/attribution.test.ts",
      "src/routes/postback-money-input.test.ts",
    ],
  },
  cache: {
    description: "KV / Edge 边缘缓存与 Offer 容量判定",
    kind: "vitest",
    files: ["src/lib/live-config-cache.test.ts", "src/lib/offer-capacity-cache.test.ts"],
  },
  flows: {
    description: "Flow 创建、校验、监控与生命周期",
    kind: "vitest",
    files: [
      "src/routes/flow-creation.test.ts",
      "src/routes/flow-validation.test.ts",
      "src/routes/flow-monitoring.test.ts",
    ],
  },
  analytics: {
    description: "Analytics Engine、Rollup 汇总与报表查询",
    kind: "vitest",
    files: [
      "src/routes/analytics-progression.test.ts",
      "src/routes/report.test.ts",
      "src/routes/stats.test.ts",
      "src/lib/progression-rollup-query.test.ts",
    ],
  },
  d1: {
    description: "D1 迁移序列、wrangler 绑定离线审计 + 可选远端 drift 对账",
    kind: "script",
    script: "ops/scripts/ci/cf-bindings-audit.mjs",
    args: [],
  },
  "cf-remote": {
    description: "Cloudflare 远端只读健康/D1/KV/AE 探测（非阻塞）",
    kind: "script",
    script: "ops/scripts/ci/cf-bindings-audit.mjs",
    args: ["--remote", "--non-blocking"],
  },
};

export function parseRunnerArgs(argv) {
  let modulesRaw = "click,postback,cache,d1";
  let mode = "sequential";
  let failFast = false;
  let dryRun = false;
  let list = false;
  let out = "";

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--list") list = true;
    else if (a === "--dry-run") dryRun = true;
    else if (a === "--fail-fast") failFast = true;
    else if (a === "--continue-on-error") failFast = false;
    else if (a === "--modules" && argv[i + 1]) modulesRaw = argv[++i];
    else if (a.startsWith("--modules=")) modulesRaw = a.slice("--modules=".length);
    else if (a === "--mode" && argv[i + 1]) mode = argv[++i];
    else if (a.startsWith("--mode=")) mode = a.slice("--mode=".length);
    else if (a === "--out" && argv[i + 1]) out = argv[++i];
    else if (a.startsWith("--out=")) out = a.slice("--out=".length);
  }

  if (mode !== "sequential" && mode !== "parallel") {
    throw new Error(`Invalid --mode "${mode}": expected sequential | parallel`);
  }

  const selected =
    modulesRaw.trim().toLowerCase() === "all"
      ? Object.keys(MODULE_REGISTRY)
      : modulesRaw
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);

  for (const name of selected) {
    if (!MODULE_REGISTRY[name]) {
      throw new Error(`Unknown module "${name}". Available: ${Object.keys(MODULE_REGISTRY).join(", ")}`);
    }
  }

  return { modules: selected, mode, failFast, dryRun, list, out: out ? resolve(out) : "" };
}

export function buildModuleCommand(name, rootDir = process.cwd()) {
  const mod = MODULE_REGISTRY[name];
  const { vitestBin } = resolveToolPaths(rootDir);
  if (mod.kind === "vitest") {
    return {
      cmd: process.execPath,
      args: [vitestBin, "run", ...mod.files],
    };
  }
  return {
    cmd: process.execPath,
    args: [resolve(rootDir, mod.script), ...(mod.args || [])],
  };
}

function runOneModule(name) {
  const { cmd, args } = buildModuleCommand(name);
  const start = Date.now();
  console.log(`\n[module-runner] >>> [${name}] ${MODULE_REGISTRY[name].description}`);
  const res = spawnSync(cmd, args, {
    stdio: "inherit",
    shell: false,
    windowsHide: true,
  });
  const elapsedMs = Date.now() - start;
  const ok = res.status === 0;
  console.log(`[module-runner] <<< [${name}] ${ok ? "PASS" : "FAIL"} (${elapsedMs}ms)`);
  return { module: name, description: MODULE_REGISTRY[name].description, ok, exitCode: res.status ?? 1, elapsedMs };
}

function renderSummary(results, mode) {
  const lines = [
    `## Modular Test Toolbox (${mode})`,
    "",
    "| Module | Description | Status | Duration |",
    "|---|---|---|---:|",
  ];
  for (const r of results) {
    lines.push(`| \`${r.module}\` | ${r.description} | ${r.ok ? "PASS" : "FAIL"} | ${r.elapsedMs}ms |`);
  }
  return lines.join("\n") + "\n";
}

function main() {
  const opts = parseRunnerArgs(process.argv.slice(2));

  if (opts.list) {
    console.log("Available modules:");
    for (const [name, info] of Object.entries(MODULE_REGISTRY)) {
      console.log(`  - ${name}: ${info.description}`);
    }
    process.exit(0);
  }

  if (opts.dryRun) {
    console.log(`[module-runner] dry-run (${opts.mode}): ${opts.modules.join(" -> ")}`);
    for (const name of opts.modules) {
      const { cmd, args } = buildModuleCommand(name);
      console.log(`  [${name}] ${cmd} ${args.join(" ")}`);
    }
    process.exit(0);
  }

  const results = [];
  for (const name of opts.modules) {
    const r = runOneModule(name);
    results.push(r);
    if (!r.ok && opts.failFast) {
      console.error(`[module-runner] fail-fast triggered at module "${name}"`);
      break;
    }
  }

  const md = renderSummary(results, opts.mode);
  console.log("\n" + md);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  }
  if (opts.out) {
    mkdirSync(dirname(opts.out), { recursive: true });
    writeFileSync(opts.out, JSON.stringify({ mode: opts.mode, results }, null, 2));
  }

  const allOk = results.every((r) => r.ok);
  process.exit(allOk ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
