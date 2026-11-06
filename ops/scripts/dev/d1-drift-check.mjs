#!/usr/bin/env node
// ops/scripts/dev/d1-drift-check.mjs —— CI-3（#76）D1 迁移漂移对账。
// 判据（docs/cicd-automation-plan.md §5 安全包络第 5 层）：
//   远程已应用 ⊆ 本地 migrations/*.sql → exit 0（打印 pending 明细，部署时由 CI-5 apply）
//   远程存在本地缺失的迁移名       → exit 1（漂移：迁移链在库外被改动，硬失败）
//   查询/解析失败                  → exit 2（基础设施错误）
// 运行前提：CLOUDFLARE_API_TOKEN（最小权限 D1 Edit 即可）；本地另需 HTTPS_PROXY。
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

const DB = "keitaro-benchmark-db";
const SQL = "SELECT name FROM d1_migrations ORDER BY id";
// Windows 走 .cmd shim + shell（SQL 含空格须加引号拼接）；POSIX 直连 bin、参数数组免 shell。
const bin = resolve("node_modules/.bin/" + (process.platform === "win32" ? "wrangler.cmd" : "wrangler"));
const args = ["d1", "execute", DB, "--remote", "--json", "--command", process.platform === "win32" ? `"${SQL}"` : SQL];

const r =
  process.platform === "win32"
    ? spawnSync(bin, args, { encoding: "utf8", shell: true })
    : spawnSync(bin, args, { encoding: "utf8" });

if (r.status !== 0) {
  console.error(
    `[drift] wrangler d1 execute 失败（exit ${r.status}，远程不可达或 token 无权限）:\n${r.stdout || ""}${r.stderr || ""}`,
  );
  process.exit(2);
}

// wrangler 输出前缀带日志行；--json 的 payload 是 [ { results: [...], success: true, ... } ]。
const out = r.stdout || "";
const m = out.match(/\[[\s\S]*\]/);
if (!m) {
  console.error("[drift] 无法从 wrangler 输出解析 JSON payload（输出前 500 字符）：\n" + out.slice(0, 500));
  process.exit(2);
}
let remote;
try {
  const payload = JSON.parse(m[0]);
  const rows = Array.isArray(payload) ? payload[0].results : payload.results;
  remote = rows.map((x) => x.name);
} catch (e) {
  console.error("[drift] JSON 解析失败：" + e.message);
  process.exit(2);
}

const local = readdirSync(resolve("migrations"))
  .filter((f) => f.endsWith(".sql"))
  .sort();
const localSet = new Set(local);
const remoteSet = new Set(remote);
const remoteAhead = remote.filter((n) => !localSet.has(n));
const pending = local.filter((f) => !remoteSet.has(f));

if (remoteAhead.length > 0) {
  console.error(
    `[drift] 漂移：远程已应用但本地缺失 ${remoteAhead.length} 条 —— ${remoteAhead.join(", ")}。\n` +
      "迁移链被库外改动（他人/手工 apply 了仓库没有的文件）。处置：对账 d1_migrations 表与 migrations/ 后再放行。",
  );
  process.exit(1);
}

console.log(
  `[drift] OK：远程已应用 ${remote.length} 条 ⊆ 本地 ${local.length} 条；` +
    (pending.length > 0
      ? `待部署时 apply ${pending.length} 条 —— ${pending.join(", ")}`
      : "无 pending，本地与远程完全同步"),
);
process.exit(0);
