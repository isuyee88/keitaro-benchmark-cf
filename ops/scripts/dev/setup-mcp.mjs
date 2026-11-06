#!/usr/bin/env node
/**
 * setup-mcp.mjs — 把用户级环境变量 CLOUDFLARE_API_TOKEN 烘焙进 Claude Code 的 MCP 配置头。
 *
 * 背景：GUI 客户端加载 ~/.claude.json 的 mcpServers 时按字面使用 headers.Authorization，
 * 其中 `${env:CLOUDFLARE_API_TOKEN}` 未被展开 → 401 invalid_token。
 * 本脚本读取 Windows 用户级环境变量并写为字面值，规避 env 展开失效。
 *
 * 用法: node ops/scripts/dev/setup-mcp.mjs [--dry-run]
 * 仅改动用户级 ~/.claude.json，不触碰仓库内任何文件（不把 secret 入库）。
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const CLAUDE_JSON = join(homedir(), ".claude.json");
const ENV_NAME = "CLOUDFLARE_API_TOKEN";
const DRY = process.argv.includes("--dry-run");

function tokenFromUserEnv() {
  try {
    // Windows 用户级 registry (HKCU) —— PowerShell 读取，不依赖当前 shell profile
    const out = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-Command", `[Environment]::GetEnvironmentVariable('${ENV_NAME}','User')`],
      { encoding: "utf8" },
    ).trim();
    return out || null;
  } catch {
    return process.env[ENV_NAME] || null;
  }
}

const token = tokenFromUserEnv();
if (!token) {
  console.error(`[setup-mcp] ${ENV_NAME} 用户级环境变量为空，无法配置。`);
  process.exit(1);
}

const cfg = JSON.parse(readFileSync(CLAUDE_JSON, "utf8"));
const servers = cfg.mcpServers || {};
let changed = 0;

for (const [name, srv] of Object.entries(servers)) {
  if (!srv?.headers?.Authorization) continue;
  const cur = srv.headers.Authorization;
  if (cur.startsWith("Bearer ${env:") || (cur.startsWith("Bearer ") && !cur.includes(token))) {
    const next = `Bearer ${token}`;
    if (!DRY) srv.headers.Authorization = next;
    console.log(`[setup-mcp] ${name}: Authorization -> 已烘焙字面 token（len=${token.length}）`);
    changed++;
  } else if (cur === `Bearer ${token}`) {
    console.log(`[setup-mcp] ${name}: 已是字面 token，跳过`);
  }
}

if (changed === 0) {
  console.log("[setup-mcp] 无非 env 展开的 Authorization 头可修；确认 mcpServers 结构。");
}

if (!DRY && changed > 0) {
  writeFileSync(CLAUDE_JSON, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  console.log(`[setup-mcp] 已写回 ${CLAUDE_JSON}（${changed} 个 server）`);
} else if (DRY) {
  console.log("[setup-mcp] --dry-run：未写回");
}
