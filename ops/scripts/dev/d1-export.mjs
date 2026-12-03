#!/usr/bin/env node
// ops/scripts/dev/d1-export.mjs
// 规范化、模块化的 D1 导出脚本：
//   - 直接调用 node_modules/wrangler/bin/wrangler.js（绕过 npx 与 Windows .cmd shim / DEP0190）
//   - 默认输出到 gitignored 的 tmp/exports/d1-<db>-<mode>-<timestamp>.sql
//   - 自动校验导出文件存在且非空
//
// 用法：
//   node ops/scripts/dev/d1-export.mjs [--remote|--local] [--db <name>] [--output <path>] [--no-schema] [--no-data]

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { resolveToolPaths } from "./net-env.mjs";

export const DEFAULT_D1_DB = "keitaro-benchmark-db";

export function formatExportTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export function parseD1ExportArgs(argv, rootDir = process.cwd(), now = new Date()) {
  let db = DEFAULT_D1_DB;
  let mode = "remote";
  let output = "";
  let noSchema = false;
  let noData = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--remote") mode = "remote";
    else if (arg === "--local") mode = "local";
    else if (arg === "--no-schema") noSchema = true;
    else if (arg === "--no-data") noData = true;
    else if (arg === "--db" && argv[i + 1]) {
      db = argv[++i];
    } else if (arg === "--output" && argv[i + 1]) {
      output = argv[++i];
    } else if (arg === "--help" || arg === "-h") {
      return { help: true };
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }

  if (noSchema && noData) {
    throw new Error("--no-schema 与 --no-data 不能同时指定");
  }

  const { tmpExportDir, wranglerBin } = resolveToolPaths(rootDir);
  const resolvedOutput = output
    ? resolve(rootDir, output)
    : resolve(tmpExportDir, `d1-${db}-${mode}-${formatExportTimestamp(now)}.sql`);

  const wranglerArgs = [wranglerBin, "d1", "export", db, `--${mode}`, "--output", resolvedOutput];
  if (noSchema) wranglerArgs.push("--no-schema");
  if (noData) wranglerArgs.push("--no-data");

  return { help: false, db, mode, output: resolvedOutput, wranglerBin, wranglerArgs };
}

function main() {
  const parsed = parseD1ExportArgs(process.argv.slice(2));
  if (parsed.help) {
    console.log(`用法:
  node ops/scripts/dev/d1-export.mjs [--remote|--local] [--db <name>] [--output <path>] [--no-schema] [--no-data]`);
    process.exit(0);
  }

  if (!existsSync(parsed.wranglerBin)) {
    console.error(`[d1-export] 缺少 wrangler 入口: ${parsed.wranglerBin}，请先执行 npm ci`);
    process.exit(1);
  }

  mkdirSync(dirname(parsed.output), { recursive: true });
  console.log(`[d1-export] 导出 ${parsed.db} (${parsed.mode}) -> ${parsed.output}`);
  const res = spawnSync(process.execPath, parsed.wranglerArgs, {
    stdio: "inherit",
    shell: false,
    windowsHide: true,
  });

  if (res.status !== 0) {
    console.error(`[d1-export] 导出失败 (exit=${res.status})`);
    process.exit(res.status ?? 1);
  }

  if (!existsSync(parsed.output) || statSync(parsed.output).size === 0) {
    console.error(`[d1-export] 导出文件缺失或为空: ${parsed.output}`);
    process.exit(1);
  }

  const bytes = statSync(parsed.output).size;
  console.log(`[d1-export] 导出完成: ${parsed.output} (${bytes} bytes)`);
}

if (
  import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}` ||
  process.argv[1]?.endsWith("d1-export.mjs")
) {
  main();
}
