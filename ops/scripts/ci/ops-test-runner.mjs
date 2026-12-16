#!/usr/bin/env node
// ops 自测全量入口（#1196 D10 F4）。
//
// 为什么不用手工白名单：白名单新增文件默认不跑，会让「门禁自身是否可信」的测试静默腐烂。
// 本入口改为 glob 全量发现 + 显式排除清单：
// - 发现：OPS_TEST_GLOB 全量匹配（Node 24 内置 fs.globSync）。
// - 排除：OPS_TEST_EXCLUSIONS 只接受「精确文件路径 + 非空原因」，每项都会打印原因。
// - fail-closed：排除项无原因 / 重复 / 未命中 glob（文件改名或路径写错）/
//   发现 0 个测试 / 全部被排除时直接 exit 1，绝不静默跳过。
//
// 当前排除清单为空（2026-12-16）：ops 自测全部为本地、确定性执行，不依赖生产凭据或外网。
// fixture-stage / local-reader-floor-asn-evidence 等守卫会用 `git show 3eaad254…:` 绑定已批准
// 安装版本，因此 CI 的 ops-gate 必须 checkout `fetch-depth: 0`；浅克隆会让这些守卫误红，且报错形如
// `path '…' exists on disk, but not in '3eaad254…'`，看起来像缺文件，实际是缺 Git 对象。
// 以后确需排除（例如必须真实发布机 / 生产凭据的测试）时，在下面加 { path, reason } 并写明依据，
// 同时更新 ops/runbook/local-release.md §4.2。
//
// 并发上限 4 与 pre-push-fast / preflight-push 的 hermetic ops 保持一致（#562）：
// 默认并发等于 CPU 核数，多 worktree 同时跑会 oversubscribe，workerd/探针类测试偶发墙钟超时误报。

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { realpathSync } from "node:fs";
import { globSync as fallbackGlobSync } from "glob";

const globSync = typeof fs.globSync === "function" ? fs.globSync : fallbackGlobSync;
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const OPS_TEST_GLOB = "ops/scripts/**/*.test.mjs";
export const OPS_TEST_CONCURRENCY = 4;

/** 显式排除清单；每项为 { path, reason }。见文件头部说明；目前为空。 */
export const OPS_TEST_EXCLUSIONS = Object.freeze([]);

const normalize = (path) => path.replaceAll("\\", "/");

export function discoverOpsTests({ root = process.cwd(), pattern = OPS_TEST_GLOB } = {}) {
  return globSync(pattern, { cwd: root }).map(normalize).sort();
}

export function resolveOpsTestPlan({ discovered = discoverOpsTests(), exclusions = OPS_TEST_EXCLUSIONS } = {}) {
  const all = [...new Set(discovered.map(normalize))].sort();
  if (all.length === 0) throw Error(`[test:ops] fail closed: no tests matched ${OPS_TEST_GLOB}`);

  const seen = new Set();
  const excluded = [];
  for (const entry of exclusions) {
    const path = normalize(String(entry?.path ?? "")).trim();
    const reason = String(entry?.reason ?? "").trim();
    if (!path.startsWith("ops/scripts/") || !path.endsWith(".test.mjs"))
      throw Error(
        `[test:ops] exclusion path must be a relative ops/scripts/**/*.test.mjs file: ${JSON.stringify(path)}`,
      );
    if (!reason) throw Error(`[test:ops] exclusion ${path} is missing a reason`);
    if (seen.has(path)) throw Error(`[test:ops] duplicate exclusion ${path}`);
    if (!all.includes(path))
      throw Error(`[test:ops] exclusion ${path} does not match any discovered test (stale path?)`);
    seen.add(path);
    excluded.push({ path, reason });
  }

  const excludedPaths = new Set(excluded.map((entry) => entry.path));
  const included = all.filter((path) => !excludedPaths.has(path));
  if (included.length === 0) throw Error("[test:ops] fail closed: every discovered test is excluded");
  return { discovered: all, included, excluded };
}

function runCli() {
  let plan;
  try {
    plan = resolveOpsTestPlan();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  console.log(`[test:ops] ${plan.discovered.length} test files matched ${OPS_TEST_GLOB}`);
  console.log(`[test:ops] running ${plan.included.length}; explicitly excluded ${plan.excluded.length}`);
  for (const { path, reason } of plan.excluded) console.log(`[test:ops] exclude ${path} — ${reason}`);

  const result = spawnSync(
    process.execPath,
    ["--test", `--test-concurrency=${OPS_TEST_CONCURRENCY}`, ...plan.included],
    { stdio: "inherit" },
  );
  if (result.error) {
    console.error(`[test:ops] failed to spawn node --test: ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}

const invoked = process.argv[1] ? realpathSync(resolve(process.argv[1])) : "";
const self = realpathSync(fileURLToPath(import.meta.url));
if (invoked === self) process.exitCode = runCli();
