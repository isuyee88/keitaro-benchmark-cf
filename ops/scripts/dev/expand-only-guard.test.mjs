#!/usr/bin/env node
// ops/scripts/dev/expand-only-guard.test.mjs —— 守卫判据单元测试（EOG_MOCK_APPLIED 注入远程名单，不碰远程）。
// 覆盖：① 无 pending exit 0；② pending 无命中 exit 0；③ pending 命中禁改 exit 1（#78 验收 ② 红路径判据）；
// ④ 注释行豁免（-- 开头命中不算）；⑤ 远程查询失败 exit 2；
// ⑥ 0057 未登记 + users 同定义 → 放行 0 / 定义不一致或无取证 → 拦截 1（docs/0057-users-reconcile-plan 验收 ①）。
// 运行：node ops/scripts/dev/expand-only-guard.test.mjs（exit 0 = 全绿）。
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const GUARD = join(dirname(fileURLToPath(import.meta.url)), "expand-only-guard.mjs");
let pass = 0;
let fail = 0;

function run(appliedNames, files, remoteExit) {
  const dir = mkdtempSync(join(tmpdir(), "eog-"));
  mkdirSync(join(dir, "migrations"));
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, "migrations", name), sql);
  writeFileSync(join(dir, "applied.json"), JSON.stringify(appliedNames));
  const env = { ...process.env, EOG_MOCK_APPLIED: join(dir, "applied.json") };
  if (remoteExit !== undefined) {
    delete env.EOG_MOCK_APPLIED;
    const bin = join(dir, "node_modules/.bin");
    mkdirSync(bin, { recursive: true });
    const shim = join(bin, process.platform === "win32" ? "wrangler.cmd" : "wrangler");
    writeFileSync(
      shim,
      process.platform === "win32"
        ? `@echo off\r\necho PRIVATE_DIAGNOSTIC_FIXTURE 1>&2\r\necho []\r\nexit /b ${remoteExit}\r\n`
        : `#!/bin/sh\necho PRIVATE_DIAGNOSTIC_FIXTURE >&2\necho '[]'\nexit ${remoteExit}\n`,
    );
    if (process.platform !== "win32") chmodSync(shim, 0o755);
  }
  let code;
  let out;
  try {
    out = execFileSync(process.execPath, [GUARD], {
      encoding: "utf8",
      cwd: dir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    code = 0;
  } catch (e) {
    code = e.status;
    out = (e.stdout || "") + (e.stderr || "");
  }
  rmSync(dir, { recursive: true, force: true });
  return { code, out };
}

const cases = [
  {
    name: "0057 users 定义一致且仅含 UNIQUE 自动索引 → 0",
    applied: {
      names: [],
      usersObjects: [
        {
          type: "table",
          name: "users",
          tbl_name: "users",
          sql: "CREATE TABLE users (\n  id INTEGER PRIMARY KEY,\n  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member'))\n)",
        },
        { type: "index", name: "sqlite_autoindex_users_1", tbl_name: "users", sql: null },
      ],
    },
    files: {
      "0057_users_roles.sql":
        "-- 0057 header\nCREATE TABLE IF NOT EXISTS users (\n  id INTEGER PRIMARY KEY,\n  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member'))\n);\nUPDATE app_meta SET value='1.33.0' WHERE key='schema_version';\n",
    },
    want: 0,
    output: /远端 users 定义及关联对象一致/,
  },
  {
    name: "0057 users 不存在 → 0",
    applied: { names: [], usersObjects: [] },
    files: {
      "0057_users_roles.sql":
        "-- 0057 header\nCREATE TABLE IF NOT EXISTS users (\n  id INTEGER PRIMARY KEY,\n  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member'))\n);\nUPDATE app_meta SET value='1.33.0' WHERE key='schema_version';\n",
    },
    want: 0,
  },
  {
    name: "0057 users 少 DEFAULT → 1",
    applied: {
      names: [],
      usersObjects: [
        {
          type: "table",
          name: "users",
          tbl_name: "users",
          sql: "CREATE TABLE users (\n  id INTEGER PRIMARY KEY,\n  role TEXT NOT NULL CHECK (role IN ('member'))\n)",
        },
        { type: "index", name: "sqlite_autoindex_users_1", tbl_name: "users", sql: null },
      ],
    },
    files: {
      "0057_users_roles.sql":
        "-- 0057 header\nCREATE TABLE IF NOT EXISTS users (\n  id INTEGER PRIMARY KEY,\n  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member'))\n);\nUPDATE app_meta SET value='1.33.0' WHERE key='schema_version';\n",
    },
    want: 1,
    output: /定义不一致/,
  },
  {
    name: "0057 users 少 CHECK → 1",
    applied: {
      names: [],
      usersObjects: [
        {
          type: "table",
          name: "users",
          tbl_name: "users",
          sql: "CREATE TABLE users (\n  id INTEGER PRIMARY KEY,\n  role TEXT NOT NULL DEFAULT 'member'\n)",
        },
        { type: "index", name: "sqlite_autoindex_users_1", tbl_name: "users", sql: null },
      ],
    },
    files: {
      "0057_users_roles.sql":
        "-- 0057 header\nCREATE TABLE IF NOT EXISTS users (\n  id INTEGER PRIMARY KEY,\n  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member'))\n);\nUPDATE app_meta SET value='1.33.0' WHERE key='schema_version';\n",
    },
    want: 1,
    output: /定义不一致/,
  },
  {
    name: "0057 users 字面量大小写不同 → 1",
    applied: {
      names: [],
      usersObjects: [
        {
          type: "table",
          name: "users",
          tbl_name: "users",
          sql: "CREATE TABLE users (\n  id INTEGER PRIMARY KEY,\n  role TEXT NOT NULL DEFAULT 'MEMBER' CHECK (role IN ('member'))\n)",
        },
        { type: "index", name: "sqlite_autoindex_users_1", tbl_name: "users", sql: null },
      ],
    },
    files: {
      "0057_users_roles.sql":
        "-- 0057 header\nCREATE TABLE IF NOT EXISTS users (\n  id INTEGER PRIMARY KEY,\n  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member'))\n);\nUPDATE app_meta SET value='1.33.0' WHERE key='schema_version';\n",
    },
    want: 1,
    output: /定义不一致/,
  },
  {
    name: "0057 users 是 view → 1",
    applied: {
      names: [],
      usersObjects: [{ type: "view", name: "users", tbl_name: "users", sql: "CREATE VIEW users AS SELECT 1" }],
    },
    files: {
      "0057_users_roles.sql":
        "-- 0057 header\nCREATE TABLE IF NOT EXISTS users (\n  id INTEGER PRIMARY KEY,\n  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member'))\n);\nUPDATE app_meta SET value='1.33.0' WHERE key='schema_version';\n",
    },
    want: 1,
    output: /其他对象 1 个/,
  },
  {
    name: "0057 users 多 trigger → 1",
    applied: {
      names: [],
      usersObjects: [
        {
          type: "table",
          name: "users",
          tbl_name: "users",
          sql: "CREATE TABLE users (\n  id INTEGER PRIMARY KEY,\n  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member'))\n)",
        },
        { type: "index", name: "sqlite_autoindex_users_1", tbl_name: "users", sql: null },
        { type: "trigger", name: "t", tbl_name: "users", sql: "CREATE TRIGGER t" },
      ],
    },
    files: {
      "0057_users_roles.sql":
        "-- 0057 header\nCREATE TABLE IF NOT EXISTS users (\n  id INTEGER PRIMARY KEY,\n  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member'))\n);\nUPDATE app_meta SET value='1.33.0' WHERE key='schema_version';\n",
    },
    want: 1,
    output: /其他对象 1 个/,
  },
  {
    name: "0057 缺 users 证据 → 2",
    applied: { names: [] },
    files: {
      "0057_users_roles.sql":
        "-- 0057 header\nCREATE TABLE IF NOT EXISTS users (\n  id INTEGER PRIMARY KEY,\n  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member'))\n);\nUPDATE app_meta SET value='1.33.0' WHERE key='schema_version';\n",
    },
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
    output: /含禁改语句/,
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
    output: /含禁改语句/,
  },
  {
    name: "注释行命中豁免 → 0",
    applied: [],
    files: { "0001_ok.sql": "-- DROP TABLE 旧表已由 0000 处理\nCREATE TABLE t(id TEXT);" },
    want: 0,
  },
];

const sameUsers = cases[0];
for (const [name, sql, want] of [
  [
    "non-SQLite whitespace changes constraint",
    "CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT\u00a0NOT NULL DEFAULT 'member' CHECK (role IN ('member')))",
    1,
  ],
  [
    "formatting and comments",
    "CREATE TABLE users( id INTEGER PRIMARY KEY, /* formatting */ role TEXT NOT NULL DEFAULT 'member' CHECK(role IN('member')) )",
    0,
  ],
  [
    "literal whitespace remains significant",
    "CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT NOT NULL DEFAULT 'mem  ber' CHECK (role IN ('member')))",
    1,
  ],
  [
    "quoted semicolon is not a statement boundary",
    "CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT NOT NULL DEFAULT 'member;ignored' CHECK (role IN ('member')))",
    1,
  ],
  [
    "quoted comment is not removed",
    "CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT NOT NULL DEFAULT 'member--ignored' CHECK (role IN ('member')))",
    1,
  ],
]) {
  cases.push({
    ...sameUsers,
    name: `0057 ${name}`,
    output: undefined,
    want,
    applied: {
      names: [],
      usersObjects: sameUsers.applied.usersObjects.map((o) => (o.type === "table" ? { ...o, sql } : o)),
    },
  });
}
for (const [name, objects] of [
  ["missing unique index", sameUsers.applied.usersObjects.slice(0, 1)],
  [
    "extra unique index",
    [
      ...sameUsers.applied.usersObjects,
      { type: "index", name: "sqlite_autoindex_users_2", tbl_name: "users", sql: null },
    ],
  ],
  [
    "wrong table owner",
    sameUsers.applied.usersObjects.map((o) => (o.type === "table" ? { ...o, tbl_name: "elsewhere" } : o)),
  ],
  [
    "custom index",
    [
      ...sameUsers.applied.usersObjects,
      { type: "index", name: "custom", tbl_name: "users", sql: "CREATE INDEX custom ON users(role)" },
    ],
  ],
])
  cases.push({
    ...sameUsers,
    name: `0057 ${name}`,
    output: undefined,
    want: 1,
    applied: { names: [], usersObjects: objects },
  });

cases.push({
  name: "applied 0057 does not reconcile a later schema",
  applied: { names: ["0057_users_roles.sql"], usersObjects: [] },
  files: sameUsers.files,
  want: 0,
});

for (const remoteExit of [0, 1])
  cases.push({
    name: `remote stderr redacted (exit ${remoteExit})`,
    applied: [],
    files: {},
    remoteExit,
    want: 2,
    redacted: true,
  });

for (const c of cases) {
  const { code, out } = run(c.applied, c.files, c.remoteExit);
  if (
    code === c.want &&
    (!c.output || c.output.test(out)) &&
    (!c.redacted || !out.includes("PRIVATE_DIAGNOSTIC_FIXTURE"))
  ) {
    pass++;
    console.log(`✅ ${c.name} (exit ${code})`);
  } else {
    fail++;
    console.log(`❌ ${c.name}: want ${c.want} got ${code}\n${out}`);
  }
}

console.log(`[expand-only-guard.test] ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
