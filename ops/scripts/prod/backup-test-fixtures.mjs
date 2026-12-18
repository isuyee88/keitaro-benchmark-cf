// ops/scripts/prod/backup-test-fixtures.mjs —— 备份/恢复演练测试夹具（仅测试 import；不是 .test.mjs，不被 ops 测试发现）。
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { buildBackupKeys, buildSnapshotFromRows, snapshotFromDumpSql } from "./backup-common.mjs";

export const PROD_NAME = "keitaro-benchmark-db";
export const PROD_ID = "3f392432-adad-40b5-8203-d2ee2c8e7c0b";
export const SCRATCH_NAME = "keitaro-restore-drill-20261217";
export const SCRATCH_ID = "11111111-2222-4333-8444-555555555555";
export const BACKUP_DATE = "2026-12-17";
export const TEST_ENV = {
  CLOUDFLARE_API_TOKEN: "test-token-secret-0123456789",
  CLOUDFLARE_ACCOUNT_ID: "test-account-id-0123456789",
};

export function testWranglerJsonc({ name = PROD_NAME, id = PROD_ID } = {}) {
  return `{
  // test wrangler config (fixture)
  "name": "keitaro-benchmark-cf-fixture",
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "${name}",
      "database_id": "${id}",
      "migrations_dir": "migrations",
    },
  ],
}
`;
}

const SNAPSHOT_EXTRA_TABLES = [
  "click_stats_hourly",
  "admin_logs",
  "conversion_click_context",
  "conversion_status_history",
  "postback_outbox",
  "offers",
  "campaigns",
  "flows",
  "landings",
  "sources",
  "networks",
  "domains",
  "app_settings",
];

/** 最小可导入 SQL dump：含 d1_migrations + 全部快照表 + 4 条 conversions（含负值/退款口径外的普通行）。 */
export function miniDumpSql() {
  const tables = SNAPSHOT_EXTRA_TABLES.map((t) => `CREATE TABLE ${t} (id INTEGER PRIMARY KEY);`).join("\n");
  return `PRAGMA defer_foreign_keys=TRUE;
CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL);
INSERT INTO d1_migrations (id, name) VALUES (1, '0000_init.sql'), (2, '0093_retention_purge.sql');
CREATE TABLE conversions (id INTEGER PRIMARY KEY AUTOINCREMENT, conversion_id TEXT, click_id TEXT, campaign_id TEXT, status TEXT, status_raw TEXT, revenue REAL DEFAULT 0, revenue_account REAL, created_at TEXT);
INSERT INTO conversions (conversion_id, click_id, campaign_id, status, status_raw, revenue, revenue_account, created_at) VALUES
  ('cv-1', 'clk-1', '1', 'approved', 'sale', 10.5, 10.5, '2026-12-16T01:00:00.000Z'),
  ('cv-2', 'clk-2', '1', 'approved', 'sale', 20, NULL, '2026-12-16T02:00:00.000Z'),
  ('cv-3', 'clk-3', '1', 'rejected', 'rejected', 5, NULL, '2026-12-16T03:00:00.000Z'),
  ('cv-4', 'clk-4', '1', 'approved', 'sale', 0.1, NULL, '2026-12-16T04:00:00.000Z'),
  ('cv-5', 'clk-5', '1', 'approved', 'sale', 0.2, NULL, '2026-12-16T05:00:00.000Z');
${tables}
`;
}

export function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

/** 由 dump 生成完整备份产物（metadata + gzip），与 d1-backup.mjs 写出的结构一致。 */
export async function buildBackupArtifacts({
  sql = miniDumpSql(),
  database = PROD_NAME,
  databaseId = PROD_ID,
  bucket = "keitaro-d1-backups",
  prefix = "backups/d1",
  date = BACKUP_DATE,
  createdAt = "2026-12-17T02:30:00.000Z",
} = {}) {
  const snapshot = await snapshotFromDumpSql(sql);
  const gz = gzipSync(Buffer.from(sql, "utf8"), { level: 9 });
  const raw = Buffer.from(sql, "utf8");
  const keys = buildBackupKeys({ prefix, database, date });
  const metadata = {
    schemaVersion: 1,
    kind: "d1-backup",
    createdAt,
    database: { name: database, id: databaseId },
    bucket,
    date,
    objects: {
      dump: {
        key: keys.dumpKey,
        bucket,
        bytes: gz.length,
        sha256: sha256Hex(gz),
        contentType: "application/gzip",
      },
      metadata: { key: keys.metadataKey, bucket, contentType: "application/json" },
    },
    dump: {
      uncompressedBytes: raw.length,
      sha256Uncompressed: sha256Hex(raw),
      compatibility: "d1",
      format: "sql",
    },
    snapshot,
    retention: { autoDelete: false, note: "test fixture" },
    checks: { dumpImportedToSqlite: true, sha256ComputedLocally: true, maxBytes: 1024 * 1024 },
  };
  return { metadata, gz, sql, keys };
}

/** 测试期望快照（与 miniDumpSql 内容对应）：approved 3 行收入 30.8；rejected 1 行收入 5。 */
export function expectedMiniSnapshot() {
  return buildSnapshotFromRows({
    countRows: [
      { tbl: "conversions", n: 5 },
      { tbl: "click_stats_hourly", n: 0 },
      { tbl: "admin_logs", n: 0 },
      { tbl: "conversion_click_context", n: 0 },
      { tbl: "conversion_status_history", n: 0 },
      { tbl: "postback_outbox", n: 0 },
      { tbl: "offers", n: 0 },
      { tbl: "campaigns", n: 0 },
      { tbl: "flows", n: 0 },
      { tbl: "landings", n: 0 },
      { tbl: "sources", n: 0 },
      { tbl: "networks", n: 0 },
      { tbl: "domains", n: 0 },
      { tbl: "app_settings", n: 0 },
    ],
    revenueRows: [
      { status: "approved", count: 4, revenue: 30.8 },
      { status: "rejected", count: 1, revenue: 5 },
    ],
    migrationRows: [{ name: "0000_init.sql" }, { name: "0093_retention_purge.sql" }],
  });
}
