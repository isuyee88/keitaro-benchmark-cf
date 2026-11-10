#!/usr/bin/env node
// ops/scripts/dev/expand-only-guard.mjs —— CI-5（#78）D1 迁移 expand-only 守卫。
// 判据（docs/cicd-automation-plan.md §5，issue #78 交付物 1）：
//   待 apply 的迁移文件命中禁改语句 → exit 1（deploy job fail，转人工；宁可误杀）
//   无 pending → exit 0；无命中 → exit 0。
// 禁改语句（#78 交付物原文）：DROP TABLE / DROP COLUMN / RENAME / ALTER TABLE.*DROP。
// 设计为读本地文件 + 查远程已应用名单；远程查询失败转人工（exit 2，不误放行）。
// EOG_MOCK_APPLIED（测试专用）：设置后不调 wrangler，读该 JSON 当远程名单。
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";

// 测试注入：不落生产路径——只在显式设置时生效，CI 永不设置。
const MOCK = process.env.EOG_MOCK_APPLIED;

const DB = "keitaro-benchmark-db";
// Windows 走 .cmd shim + shell true（CI-4 实证 runner 无 .cmd）；POSIX 直连 bin。
// shim 必须经 resolve() 绝对路径——相对路径 + shell:true 会被 cmd 解释为
// "'node_modules' 不是内部或外部命令"（本机实证）；d1-drift-check.mjs 同型。
import { resolve } from "node:path";
const bin = resolve("node_modules/.bin/" + (process.platform === "win32" ? "wrangler.cmd" : "wrangler"));
const SQL = "SELECT name FROM d1_migrations ORDER BY id";
// Windows SQL 含空格须整体加引号（d1-drift-check 同型）；POSIX 参数数组免 shell。
const args = ["d1", "execute", DB, "--remote", "--json", "--command", process.platform === "win32" ? `"${SQL}"` : SQL];

const local = readdirSync("migrations")
  .filter((f) => f.endsWith(".sql"))
  .sort();

let applied = null;
try {
  if (MOCK) {
    applied = JSON.parse(readFileSync(MOCK, "utf8"));
  } else {
    const out = execFileSync(bin, args, {
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    // wrangler --json 输出混日志行（CI-4 第二跑实证）——取首个 "[" 起的 JSON payload。
    const start = out.indexOf("[");
    if (start < 0) throw new Error("输出无 JSON payload");
    const payload = JSON.parse(out.slice(start));
    const rows = Array.isArray(payload) ? payload[0].results : payload.results;
    applied = rows.map((x) => x.name);
  }
} catch (e) {
  // 远程不可达 ≠ 放行：查询失败按基础设施错误处理，转人工（不误部署）。
  console.error("[expand-only] 远程 d1_migrations 查询失败（转人工，不放行）：" + (e.message || e));
  process.exit(2);
}

const appliedSet = new Set(applied);
const pending = local.filter((f) => !appliedSet.has(f));

if (pending.length === 0) {
  console.log(`[expand-only] OK：无 pending（本地 ${local.length} 条 = 远程已应用），迁移跳过直接部署。`);
  process.exit(0);
}

const BANNED = /\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b|\bRENAME\b|\bALTER\s+TABLE\b[^;]*\bDROP\b/gi;
// Match across whitespace/comments without interpreting keywords inside quoted SQL.
// Preserve newlines for diagnostics and semicolons outside quotes as statement boundaries.
function maskSqlLiteralsAndComments(sql) {
  const chars = [...sql];
  let mode = "code";
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    const next = chars[i + 1];
    if (mode === "line-comment") {
      if (c === "\n") mode = "code";
      else if (c !== "\r") chars[i] = " ";
      continue;
    }
    if (mode === "block-comment") {
      if (c === "*" && next === "/") {
        chars[i] = " ";
        chars[++i] = " ";
        mode = "code";
      } else if (c !== "\n" && c !== "\r") chars[i] = " ";
      continue;
    }
    if (mode !== "code") {
      if (c !== "\n" && c !== "\r") chars[i] = " ";
      if (mode === "bracket" && c === "]") mode = "code";
      else if (mode !== "bracket" && c === mode) {
        if (next === mode) {
          chars[++i] = " ";
        } else {
          mode = "code";
        }
      }
      continue;
    }
    if (c === "-" && next === "-") {
      chars[i] = chars[++i] = " ";
      mode = "line-comment";
    } else if (c === "/" && next === "*") {
      chars[i] = chars[++i] = " ";
      mode = "block-comment";
    } else if (c === "'" || c === '"' || c === "`") {
      chars[i] = " ";
      mode = c;
    } else if (c === "[") {
      chars[i] = " ";
      mode = "bracket";
    }
  }
  return chars.join("");
}

const hits = [];
for (const f of pending) {
  const sql = readFileSync(`migrations/${f}`, "utf8");
  const masked = maskSqlLiteralsAndComments(sql);
  const lines = sql.split(/\r?\n/);
  const matched = [];
  for (const match of masked.matchAll(BANNED)) {
    const line = masked.slice(0, match.index).split("\n").length;
    const text = lines[line - 1]?.trim() ?? match[0];
    matched.push({ line, text });
  }
  if (matched.length > 0) hits.push({ file: f, matched });
}

if (hits.length > 0) {
  console.error(`[expand-only] FAIL：${hits.length} 条待 apply 迁移含禁改语句（转人工，deploy 中止未部署）：`);
  for (const h of hits) {
    console.error(`  ${h.file}:`);
    for (const m of h.matched) console.error(`    L${m.line}: ${m.text}`);
  }
  console.error(
    "处置（宁可误杀）：确认该迁移可安全执行 → runbook 人工 apply 并复核；" +
      "否则改写为 expand-only（新表/新列 + 回填 + 后续收缩迁移）。",
  );
  process.exit(1);
}

console.log(`[expand-only] OK：${pending.length} 条待 apply 全部 expand-only —— ${pending.join(", ")}。放行自动迁移。`);
process.exit(0);
