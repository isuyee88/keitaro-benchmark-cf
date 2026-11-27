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
// One query returns the ledger plus every schema object named users or attached to table users
// (0057 reconcile: the live users table was created outside the ledger; see docs/0057-users-reconcile-plan-2026-11-23.md).
const SQL =
  "SELECT (SELECT json_group_array(name) FROM (SELECT name FROM d1_migrations ORDER BY id)) AS names_json, " +
  "(SELECT json_group_array(json_object('type', type, 'name', name, 'tbl_name', tbl_name, 'sql', sql)) " +
  "FROM main.sqlite_schema WHERE name = 'users' COLLATE NOCASE OR tbl_name = 'users' COLLATE NOCASE) AS users_json";
// Windows SQL 含空格须整体加引号（d1-drift-check 同型）；POSIX 参数数组免 shell。
const args = ["d1", "execute", DB, "--remote", "--json", "--command", process.platform === "win32" ? `"${SQL}"` : SQL];

const local = readdirSync("migrations")
  .filter((f) => f.endsWith(".sql"))
  .sort();

let applied = null;
let usersObjects = null;
try {
  if (MOCK) {
    // Fixture: either a bare array of applied names, or { names, usersObjects }.
    const fixture = JSON.parse(readFileSync(MOCK, "utf8"));
    applied = Array.isArray(fixture) ? fixture : fixture?.names;
    usersObjects = Array.isArray(fixture) ? [] : fixture?.usersObjects;
  } else {
    const out = execFileSync(bin, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
      timeout: 60_000,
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
      typeof row?.users_json !== "string"
    )
      throw new Error("invalid D1 evidence");
    applied = JSON.parse(row.names_json);
    usersObjects = JSON.parse(row.users_json);
  }
  if (!Array.isArray(applied) || !applied.every((name) => typeof name === "string" && name.length > 0))
    throw new Error("invalid migration names");
  if (!Array.isArray(usersObjects)) throw new Error("missing users schema evidence");
} catch {
  console.error("[expand-only] 无法取得有效的 D1 迁移台账与结构证据，停止迁移。");
  process.exit(2);
}

const appliedSet = new Set(applied);
const pending = local.filter((file) => !appliedSet.has(file));

if (pending.length === 0) {
  console.log(`[expand-only] OK：无 pending（本地 ${local.length} 条 = 远程已应用），迁移跳过直接部署。`);
  process.exit(0);
}

/** Compare SQL tokens while preserving quoted literals and identifiers byte-for-byte. */
function normalizeCreate(sql) {
  if (typeof sql !== "string") return null;
  const tokens =
    sql.match(
      /--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[A-Za-z_][A-Za-z_0-9]*|\d+(?:\.\d+)?|[^\t\n\f\r ]/g,
    ) ?? [];
  const code = tokens.filter((token) => !token.startsWith("--") && !token.startsWith("/*"));
  if (code.slice(0, 2).join(" ").toUpperCase() !== "CREATE TABLE") return null;
  const offset = code.slice(2, 5).join(" ").toUpperCase() === "IF NOT EXISTS" ? 5 : 2;
  const statement = [...code.slice(0, 2), ...code.slice(offset)];
  const end = statement.indexOf(";");
  return JSON.stringify(end < 0 ? statement : statement.slice(0, end));
}

/** The CREATE TABLE users statement from the 0057 file, with full-line `--` comments removed. */
function expectedUsersCreate() {
  return normalizeCreate(readFileSync(`migrations/${USERS_MIGRATION}`, "utf8"));
}

// 0057 pending while users already exists: allow only when the live object set is exactly the table 0057
// defines plus its one UNIQUE autoindex, with the same SQL tokens. Anything else stays blocked.
if (pending.includes(USERS_MIGRATION) && usersObjects.length > 0) {
  const tables = usersObjects.filter((o) => o?.type === "table" && o?.name === "users");
  const others = usersObjects.filter(
    (o) =>
      !(o?.type === "table" && o?.name === "users") &&
      !(
        o?.type === "index" &&
        o?.tbl_name === "users" &&
        /^sqlite_autoindex_users_\d+$/.test(o?.name) &&
        o?.sql == null
      ),
  );
  const expected = expectedUsersCreate();
  const live = tables.length === 1 && typeof tables[0].sql === "string" ? normalizeCreate(tables[0].sql) : null;
  const indexes = usersObjects.filter((o) => o?.type === "index");
  if (
    expected === null ||
    tables.length !== 1 ||
    tables[0]?.tbl_name !== "users" ||
    others.length > 0 ||
    indexes.length !== 1 ||
    indexes[0]?.name !== "sqlite_autoindex_users_1" ||
    live !== expected
  ) {
    console.error(
      `[expand-only] FAIL：${USERS_MIGRATION} 尚未登记，但 users 已存在且与迁移定义不一致（` +
        `表 ${tables.length} 个，索引 ${indexes.length} 个，其他对象 ${others.length} 个，` +
        `定义${live === expected ? "一致" : "不一致"}）；请先对账，未运行迁移。`,
    );
    process.exit(1);
  }
  console.log(`[expand-only] ${USERS_MIGRATION}：远端 users 定义及关联对象一致，按 IF NOT EXISTS 幂等放行。`);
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
