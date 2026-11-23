#!/usr/bin/env node
// ops/scripts/dev/expand-only-guard.mjs —— CI-5（#78）D1 迁移 expand-only 守卫。
// 判据（docs/cicd-automation-plan.md §5，issue #78 交付物 1）：
//   待 apply 的迁移文件命中禁改语句 → exit 1（deploy job fail，转人工；宁可误杀）
//   无 pending → exit 0；无命中 → exit 0。
// 禁改语句（#78 交付物原文）：DROP TABLE / DROP COLUMN / RENAME / ALTER TABLE.*DROP。
// 设计为读本地文件 + 查远程已应用名单；远程查询失败转人工（exit 2，不误放行）。
// 0057 特例（docs/0057-users-reconcile-plan-2026-11-23.md 方案 A）：未登记但库内 users 表
// 与迁移文本归一化后同定义 → 放行（幂等 IF NOT EXISTS 重放）；不一致仍 exit 1 转人工。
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
const USERS_MIGRATION = "0057_users_roles.sql";
const SQL = `SELECT
  (SELECT json_group_array(name) FROM d1_migrations) AS names_json,
  EXISTS(SELECT 1 FROM main.sqlite_schema WHERE name = 'users' COLLATE NOCASE AND type IN ('table', 'view', 'index')) AS users_present,
  (SELECT coalesce(sql, '') FROM main.sqlite_schema WHERE name = 'users' COLLATE NOCASE AND type = 'table') AS users_sql`;
// Windows cmd requires a single-line, quoted SQL argument.
const query = SQL.replaceAll("\n", " ");
const args = [
  "d1",
  "execute",
  DB,
  "--remote",
  "--json",
  "--command",
  process.platform === "win32" ? `"${query}"` : query,
];

const local = readdirSync("migrations")
  .filter((f) => f.endsWith(".sql"))
  .sort();

let pending;
let usersObjectPresent;
let usersSql;
try {
  let applied;
  if (MOCK) {
    const fixture = JSON.parse(readFileSync(MOCK, "utf8"));
    applied = Array.isArray(fixture) ? fixture : fixture?.names;
    usersObjectPresent = fixture?.usersTablePresent;
    usersSql = fixture?.usersSql;
  } else {
    const out = execFileSync(bin, args, {
      encoding: "utf8",
      shell: process.platform === "win32",
      timeout: 30_000,
    });
    // Wrangler may prefix its structured output with a log line.
    const start = out.search(/^\s*\[/m);
    if (start < 0) throw new Error("missing JSON payload");
    const payload = JSON.parse(out.slice(start));
    if (!Array.isArray(payload) || payload.length !== 1 || payload[0]?.success !== true)
      throw new Error("invalid D1 response");
    const rows = payload[0].results;
    const row = rows?.[0];
    if (
      !Array.isArray(rows) ||
      rows.length !== 1 ||
      typeof row?.names_json !== "string" ||
      typeof row?.users_sql !== "string" ||
      (row.users_present !== 0 && row.users_present !== 1)
    )
      throw new Error("invalid D1 evidence");
    applied = JSON.parse(row.names_json);
    usersObjectPresent = row.users_present === 1;
    usersSql = row.users_sql;
  }
  if (!Array.isArray(applied) || !applied.every((name) => typeof name === "string" && name.length > 0))
    throw new Error("invalid migration names");
  const appliedSet = new Set(applied);
  pending = local.filter((file) => !appliedSet.has(file));
  if (pending.includes(USERS_MIGRATION) && typeof usersObjectPresent !== "boolean")
    throw new Error("missing users schema evidence");
} catch {
  console.error("[expand-only] 无法取得有效的 D1 迁移台账与结构证据，停止迁移。");
  process.exit(2);
}

/** 归一化 CREATE TABLE 语句：去注释、IF NOT EXISTS、空白与尾分号差异，
 * 供「0057 未登记但 users 表已存在」场景的同定义比对（docs/0057-users-reconcile-plan-2026-11-23.md 方案 A）。 */
function normalizeCreateTable(sql) {
  if (typeof sql !== "string") return null;
  const noComments = sql.replace(/--[^\n]*/g, " ");
  const statement = noComments.split(";")[0];
  const normalized = statement
    .replace(/\bCREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\b/i, "CREATE TABLE")
    .replace(/\s+/g, " ")
    .trim();
  return normalized || null;
}

if (pending.includes(USERS_MIGRATION) && usersObjectPresent) {
  const want = normalizeCreateTable(readFileSync(`migrations/${USERS_MIGRATION}`, "utf8"));
  const got = normalizeCreateTable(usersSql);
  if (want && got && want === got) {
    console.log(
      `[expand-only] OK：${USERS_MIGRATION} 未登记，但已存在同名 users 表且定义一致` +
        `（0057 已幂等化，重放将跳过建表）→ 放行自动迁移。`,
    );
  } else {
    console.error(
      `[expand-only] FAIL：${USERS_MIGRATION} 尚未登记，但已存在名为 users 的数据库对象，且定义不一致或无法取证` +
        `（迁移侧 ${want ? "可解析" : "不可解析"} / 库内 ${got ? "可解析" : "不可解析"}）；请先对账，未运行迁移。`,
    );
    process.exit(1);
  }
}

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
