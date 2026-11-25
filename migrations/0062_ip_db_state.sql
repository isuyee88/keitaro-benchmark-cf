-- 0062_ip_db_state.sql —— Geo & IP DBs 抓取状态表（spec §7）。
-- 每个 source 一行（source_id 即目录 id），记录最近一次抓取尝试/成功的结果元数据。
-- 锁不在此表——并发互斥由 KV（Task 4）承担，本表只存结果快照。
-- updated_at 由 INSERT/UPDATE 用 strftime 覆盖为当前时间。

CREATE TABLE IF NOT EXISTS ip_db_state (
  source_id       TEXT PRIMARY KEY,
  status          TEXT NOT NULL DEFAULT 'never',
  last_attempt_at TEXT,
  last_success_at TEXT,
  etag            TEXT,
  last_modified   TEXT,
  bytes           INTEGER,
  records         INTEGER,
  sha256          TEXT,
  http_status     INTEGER,
  error           TEXT,
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

UPDATE app_meta
   SET value = '1.60.0',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE key = 'schema_version';
