#!/usr/bin/env node
// ops/scripts/dev/expand-only-guard.test.mjs —— 守卫判据单元测试（EOG_MOCK_APPLIED 注入远程名单，不碰远程）。
// 覆盖：① 无 pending exit 0；② pending 无命中 exit 0；③ pending 命中禁改 exit 1（#78 验收 ② 红路径判据）；
// ④ 注释行豁免（-- 开头命中不算）；⑤ 远程查询失败 exit 2；
// ⑥ 0057 未登记 + users 同定义 → 放行 0 / 定义不一致或无取证 → 拦截 1（docs/0057-users-reconcile-plan 验收 ①）。
// 运行：node ops/scripts/dev/expand-only-guard.test.mjs（exit 0 = 全绿）。
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const GUARD = join(dirname(fileURLToPath(import.meta.url)), "expand-only-guard.mjs");
let pass = 0;
let fail = 0;

function run(appliedNames, files) {
  const dir = mkdtempSync(join(tmpdir(), "eog-"));
  mkdirSync(join(dir, "migrations"));
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, "migrations", name), sql);
  writeFileSync(join(dir, "applied.json"), JSON.stringify(appliedNames));
  let code;
  let out;
  try {
    out = execFileSync(process.execPath, [GUARD], {
      encoding: "utf8",
      cwd: dir,
      env: { ...process.env, EOG_MOCK_APPLIED: join(dir, "applied.json") },
    });
    code = 0;
  } catch (e) {
    code = e.status;
    out = (e.stdout || "") + (e.stderr || "");
  }
  rmSync(dir, { recursive: true, force: true });
  return { code, out };
}

const usersMigration = "0057_users_roles.sql";
// 迁移文件侧已幂等化（IF NOT EXISTS + 追加 UPDATE 语句），模拟真实文件形状。
const usersFiles = {
  [usersMigration]: "CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY);\nUPDATE app_meta SET value = '1';",
};
// 远端 sqlite_schema.sql 里登记前的原始建表文本（无 IF NOT EXISTS、无尾分号）。
const usersTableSql = "CREATE TABLE users (id INTEGER PRIMARY KEY)";

const cases = [
  {
    name: "pending users migration with same-definition table passes (0057 方案A 放行)",
    applied: { names: [], usersTablePresent: true, usersSql: usersTableSql },
    files: usersFiles,
    want: 0,
    output: /定义一致/,
  },
  {
    name: "pending users migration with mismatched table definition fails",
    applied: { names: [], usersTablePresent: true, usersSql: "CREATE TABLE users (id TEXT NOT NULL)" },
    files: usersFiles,
    want: 1,
    output: /0057_users_roles\.sql.*users/,
  },
  {
    name: "pending users migration conflicts with existing table without schema evidence",
    applied: { names: [], usersTablePresent: true },
    files: usersFiles,
    want: 1,
    output: /0057_users_roles\.sql.*users/,
  },
  {
    name: "pending users migration can create absent table",
    applied: { names: [], usersTablePresent: false },
    files: usersFiles,
    want: 0,
  },
  {
    name: "applied users migration does not conflict",
    applied: { names: [usersMigration], usersTablePresent: true },
    files: usersFiles,
    want: 0,
  },
  { name: "missing schema evidence fails closed", applied: { names: [] }, files: usersFiles, want: 2 },
  {
    name: "invalid schema evidence fails closed",
    applied: { names: [], usersTablePresent: "false" },
    files: usersFiles,
    want: 2,
  },
  {
    name: "无 pending → 0",
    applied: ["0000_init.sql", "0001_x.sql"],
    files: { "0000_init.sql": "CREATE TABLE t(id TEXT);", "0001_x.sql": "ALTER TABLE t ADD COLUMN c TEXT;" },
    want: 0,
  },
  {
    name: "pending 无禁改 → 0",
    applied: ["0000_init.sql"],
    files: {
      "0000_init.sql": "CREATE TABLE t(id TEXT);",
      "0001_new.sql": "CREATE TABLE t2(id TEXT);\nALTER TABLE t ADD COLUMN c TEXT;",
    },
    want: 0,
  },
  {
    name: "pending 含 DROP TABLE → 1（#78 验收② 红路径）",
    applied: ["0000_init.sql"],
    files: {
      "0000_init.sql": "CREATE TABLE t(id TEXT);",
      "0001_bad.sql": "CREATE TABLE t2(id TEXT);\nDROP TABLE IF EXISTS offers;\nDROP TABLE IF EXISTS campaigns;",
    },
    want: 1,
  },
  {
    name: "pending 含 DROP COLUMN / RENAME / ALTER..DROP → 1",
    applied: [],
    files: {
      "0001_a.sql": "ALTER TABLE t DROP COLUMN c;",
      "0002_b.sql": "ALTER TABLE t RENAME TO t2;",
      "0003_c.sql": "ALTER TABLE t DROP CONSTRAINT k;",
    },
    want: 1,
  },
  {
    name: "注释行命中豁免 → 0",
    applied: [],
    files: { "0001_ok.sql": "-- DROP TABLE 旧表已由 0000 处理\nCREATE TABLE t(id TEXT);" },
    want: 0,
  },
];

for (const c of cases) {
  const { code, out } = run(c.applied, c.files);
  if (code === c.want && (!c.output || c.output.test(out))) {
    pass++;
    console.log(`✅ ${c.name} (exit ${code})`);
  } else {
    fail++;
    console.log(`❌ ${c.name}: want ${c.want} got ${code}\n${out}`);
  }
}

console.log(`[expand-only-guard.test] ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
