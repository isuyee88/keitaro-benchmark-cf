#!/usr/bin/env node
// ops/scripts/prod/backup-common.mjs —— D1 备份/恢复演练共享工具（#1185 D5 F3 + D12）。
//
// 约定：
// - 备份对象落专用私有 R2 桶（默认 keitaro-d1-backups），路径 backups/d1/<db>/<YYYY-MM-DD>/；
//   不新增 Worker R2 binding（避免部署风险）：上传/下载/建桶全部走 wrangler CLI（account API）。
// - 凭据只用环境变量 CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID（或 .dev.vars 回退）；
//   任何错误输出都会 redact token；不落盘 token。
// - 备份/恢复脚本只读生产 D1；恢复导入只允许 SCRATCH 库（名称前缀 + id 双重守卫），永不写生产库。
// - 不自动删除任何远端对象/数据库（AGENTS.md §6：删除须逐次批准）：保留策略由 owner 在 R2 lifecycle 配置。
// - 本文件只放纯函数与命令封装，便于 node --test 注入 exec/hooks 做确定性测试。
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";

export const DEFAULT_BACKUP_BUCKET = "keitaro-d1-backups";
export const DEFAULT_BACKUP_PREFIX = "backups/d1";
/** 单次导出 SQL 明文上限（默认 1 GiB）；超出即失败（bounded）。 */
export const DEFAULT_BACKUP_MAX_BYTES = 1024 * 1024 * 1024;
/** 单条 wrangler 命令超时（默认 15 分钟）。 */
export const DEFAULT_COMMAND_TIMEOUT_MS = 15 * 60 * 1000;
/** 恢复导入培养皿库名强制前缀：任何非此前缀的目标一律拒绝。 */
export const SCRATCH_DB_PREFIX = "keitaro-restore-drill-";
export const BACKUP_METADATA_SCHEMA_VERSION = 1;

/** 快照对比覆盖的核心表：行数 + 转化收入 + d1_migrations（失败即 fail-closed）。 */
export const SNAPSHOT_TABLES = [
  "conversions",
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

/** 配置/前置条件错误（脚本退出码 2）；完整性/对比失败用普通 Error 或退出码 1。 */
export class BackupConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "BackupConfigError";
  }
}

export class BackupIntegrityError extends Error {
  constructor(message) {
    super(message);
    this.name = "BackupIntegrityError";
  }
}

/** 解析 .dev.vars（KEY=VALUE，# 注释）；不覆盖已存在的进程环境变量。 */
export function parseDevVars(text) {
  const out = {};
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

/** 从 wrangler.jsonc（带注释 JSON）提取首个匹配键的字符串值（保守正则，配置漂移时报错而非猜错值）。 */
export function extractJsoncValue(text, key) {
  const m = String(text ?? "").match(new RegExp(`"${key}"\\s*:\\s*"([^"]+)"`));
  if (!m) throw new BackupConfigError(`wrangler.jsonc 中找不到 "${key}"`);
  return m[1];
}

/** 读取生产 D1 标识 + 凭据（env 优先，.dev.vars 回退）；不打印/不返回明文以外的任何凭据副本。 */
export function loadBackupConfig({ env = process.env, cwd = process.cwd() } = {}) {
  let devVars = {};
  const devVarsPath = resolve(cwd, ".dev.vars");
  if (existsSync(devVarsPath)) devVars = parseDevVars(readFileSync(devVarsPath, "utf8"));
  const token = env.CLOUDFLARE_API_TOKEN || devVars.CLOUDFLARE_API_TOKEN;
  const account = env.CLOUDFLARE_ACCOUNT_ID || devVars.CLOUDFLARE_ACCOUNT_ID;
  if (!token) throw new BackupConfigError("缺少 CLOUDFLARE_API_TOKEN（环境变量或 .dev.vars）");
  if (!account) throw new BackupConfigError("缺少 CLOUDFLARE_ACCOUNT_ID（环境变量或 .dev.vars）");
  const wranglerPath = resolve(cwd, "wrangler.jsonc");
  if (!existsSync(wranglerPath)) throw new BackupConfigError(`wrangler.jsonc 不存在：${wranglerPath}`);
  const wrangler = readFileSync(wranglerPath, "utf8");
  const databaseName = extractJsoncValue(wrangler, "database_name");
  const databaseId = extractJsoncValue(wrangler, "database_id");
  return { token, account, databaseName, databaseId, wranglerPath };
}

/** 红色脱敏：任何要打印/抛出的 wrangler 输出中抹掉 token 与 Bearer 串。 */
export function redactSecrets(text, env = process.env) {
  let out = String(text ?? "");
  for (const secret of [env.CLOUDFLARE_API_TOKEN, env.CF_API_TOKEN]) {
    if (typeof secret === "string" && secret.length >= 8) out = out.split(secret).join("***");
  }
  return out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer ***");
}

/**
 * 默认命令执行器：优先用本仓 node_modules 的 wrangler JS 入口（跨平台、无需 shell/.cmd），
 * 缺失时回退 `npx wrangler`。ins 测试通过传入 exec 注入替身。
 */
export function defaultExec(args, { cwd, env, timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS } = {}) {
  const wranglerJs = resolve(cwd ?? process.cwd(), "node_modules", "wrangler", "bin", "wrangler.js");
  const useNode = existsSync(wranglerJs);
  const command = useNode ? process.execPath : process.platform === "win32" ? "npx.cmd" : "npx";
  const fullArgs = useNode ? [wranglerJs, ...args] : ["wrangler", ...args];
  const res = spawnSync(command, fullArgs, {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
    shell: !useNode && process.platform === "win32",
  });
  if (res.error) {
    const message = res.error.code === "ETIMEDOUT" ? `timed out after ${timeoutMs}ms` : res.error.message;
    return { status: 124, stdout: res.stdout ?? "", stderr: `failed to run wrangler: ${message}` };
  }
  return { status: res.status ?? 1, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

const NON_RETRYABLE_WRANGLER_RE =
  /\b(401|403|10004)\b|unauthorized|forbidden|authentication|permission|already exists|already owned|not found/i;
const TRANSIENT_WRANGLER_RE =
  /timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|fetch failed|socket hang up|\b(429|502|503|504)\b|rate limit|temporarily unavailable|internal server error|network error/i;

/** 判断 wrangler 非零退出是否属于可重试的瞬态网络/5xx/超时故障（认证/权限/配置错误绝不重试）。 */
export function isTransientWranglerError(status, detail) {
  const text = String(detail ?? "");
  if (NON_RETRYABLE_WRANGLER_RE.test(text)) return false;
  return status === 124 || TRANSIENT_WRANGLER_RE.test(text);
}

/**
 * 构造 wrangler 运行器：args 形如 ["d1","export","keitaro-benchmark-db",...]。
 * 非零退出默认抛错（已脱敏）；瞬态超时/5xx/网络故障按指数退避有界重试；
 * allowFailure 时返回原始结果供调用方判断（如 bucket already exists）。
 */
export function makeWranglerRunner({
  cwd = process.cwd(),
  env = process.env,
  exec = defaultExec,
  timeoutMs,
  maxRetries = 2,
  retryBaseDelayMs = 1500,
  sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)),
  log = () => {},
} = {}) {
  return async function run(args, { allowFailure = false, timeoutMs: perCallTimeout, label, retries } = {}) {
    const effectiveTimeout = perCallTimeout ?? timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
    const effectiveRetries = allowFailure ? 0 : Math.max(0, Number.isInteger(retries) ? retries : maxRetries);
    const cmdLabel = label ?? args.slice(0, 3).join(" ");
    for (let attempt = 0; attempt <= effectiveRetries; attempt += 1) {
      let res;
      try {
        res = await exec(args, { cwd, env, timeoutMs: effectiveTimeout });
      } catch (error) {
        res = { status: 1, stdout: "", stderr: error instanceof Error ? error.message : String(error) };
      }
      const status = typeof res?.status === "number" ? res.status : 1;
      const stdout = String(res?.stdout ?? "");
      const stderr = String(res?.stderr ?? "");
      if (status === 0 || allowFailure) return { status, stdout, stderr };
      const detail = redactSecrets(`${stderr}\n${stdout}`.trim(), env).slice(0, 600);
      if (attempt < effectiveRetries && isTransientWranglerError(status, detail)) {
        const delayMs = retryBaseDelayMs * 2 ** attempt;
        log(
          `wrangler ${cmdLabel} transient failure (attempt ${attempt + 1}/${effectiveRetries + 1}, exit ${status}); retrying in ${delayMs}ms`,
        );
        if (delayMs > 0) await sleep(delayMs);
        continue;
      }
      throw new Error(`wrangler ${cmdLabel} failed (exit ${status}, attempts ${attempt + 1}): ${detail}`);
    }
  };
}

export function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

export function gzipBuffer(buffer) {
  return gzipSync(buffer, { level: 9 });
}

export function gunzipBuffer(buffer) {
  return gunzipSync(buffer);
}

/** UTC 日期 YYYY-MM-DD（时间戳来自 nowMs，便于确定性测试）。 */
export function isoDateUtc(nowMs = Date.now()) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function normalizeDateArg(raw, nowMs = Date.now()) {
  if (raw === undefined || raw === null || raw === "") return isoDateUtc(nowMs);
  const text = String(raw);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new BackupConfigError(`--date 需为 YYYY-MM-DD，收到 ${text}`);
  const parsed = Date.parse(`${text}T00:00:00.000Z`);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== text)
    throw new BackupConfigError(`--date 不是合法日期：${text}`);
  return text;
}

export function normalizePrefix(raw) {
  const prefix = String(raw ?? DEFAULT_BACKUP_PREFIX)
    .trim()
    .replace(/^\/+|\/+$/g, "");
  if (!prefix || prefix.includes("..") || /\s/.test(prefix))
    throw new BackupConfigError(`--prefix 非法：${JSON.stringify(raw)}`);
  return prefix;
}

/** R2 对象键约定：backups/d1/<db>/<YYYY-MM-DD>/{dump.sql.gz,metadata.json}。 */
export function buildBackupKeys({ prefix = DEFAULT_BACKUP_PREFIX, database, date }) {
  if (!database || /[^A-Za-z0-9._-]/.test(database))
    throw new BackupConfigError(`数据库名非法：${JSON.stringify(database)}`);
  const normalizedDate = normalizeDateArg(date);
  const base = `${normalizePrefix(prefix)}/${database}/${normalizedDate}`;
  return {
    base,
    dumpKey: `${base}/dump.sql.gz`,
    metadataKey: `${base}/metadata.json`,
    // wrangler r2 object put/get 的位置参数格式：{bucket}/{key}
    objectPath: (bucket, key) => `${bucket}/${key}`,
  };
}

export function positiveInt(raw, fallback, label) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new BackupConfigError(`${label} 需为正整数，收到 ${JSON.stringify(raw)}`);
  return Math.trunc(n);
}

// ---------- 快照 SQL 与归一化（备份时抓取；恢复演练对 scratch 抓取后比对） ----------

export function snapshotCountsSql() {
  return SNAPSHOT_TABLES.map((table) => `SELECT '${table}' AS tbl, COUNT(*) AS n FROM ${table}`).join(" UNION ALL ");
}

/** 收入口径与报表一致：COALESCE(revenue_account, revenue)（负数退款扣回对称计入）。 */
export function snapshotRevenueSql() {
  return `SELECT status, COUNT(*) AS count, COALESCE(SUM(COALESCE(revenue_account, revenue)), 0) AS revenue FROM conversions GROUP BY status ORDER BY status`;
}

export function snapshotMigrationsSql() {
  return "SELECT name FROM d1_migrations ORDER BY id";
}

/**
 * 从导出的 SQL dump 本身计算恢复基线快照（行数/收入/migrations）。
 * 为什么不在线上 D1 另查：导出与另查之间存在写入窗口（02:30 UTC 仍有转化），
 * 会让恢复演练拿 dump 与「导出后」的生产数字比对而必然误报；从 dump 计算既确定又可复现，
 * 同时顺带验证 dump 能否被真实 SQLite 导入（不能导入就在上传前 fail-closed）。
 */
export async function snapshotFromDumpSql(sqlText) {
  const { DatabaseSync } = await import("node:sqlite");
  let db;
  try {
    db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
    try {
      db.exec(sqlText);
    } catch (error) {
      throw new BackupIntegrityError(
        `dump 无法导入 SQLite（拒绝上传）：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    try {
      const countRows = db.prepare(snapshotCountsSql()).all();
      const revenueRows = db.prepare(snapshotRevenueSql()).all();
      const migrationRows = db.prepare(snapshotMigrationsSql()).all();
      return buildSnapshotFromRows({ countRows, revenueRows, migrationRows });
    } catch (error) {
      throw new BackupIntegrityError(
        `从 dump 计算恢复基线快照失败（缺表或迁移表未导出）：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }
}

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/** wrangler d1 execute --json 输出归一化：兼容 [{results:[...]}]、{results:[...]} 或裸行数组。 */
export function extractRows(stdout) {
  const text = String(stdout ?? "").trim();
  if (!text) return [];
  const start = text.search(/[[{]/);
  if (start < 0) throw new Error(`wrangler --json 输出不是 JSON：${text.slice(0, 200)}`);
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start));
  } catch {
    throw new Error(`wrangler --json 输出解析失败：${text.slice(0, 200)}`);
  }
  if (Array.isArray(parsed)) {
    if (parsed.length > 0 && parsed[0] && Array.isArray(parsed[0].results)) return parsed[0].results;
    return parsed;
  }
  if (parsed && Array.isArray(parsed.results)) return parsed.results;
  return [];
}

/** 把三类查询结果归一化为可比较快照（行数 / 收入 / migrations 名称列表）。 */
export function buildSnapshotFromRows({ countRows = [], revenueRows = [], migrationRows = [] } = {}) {
  const tables = {};
  for (const row of countRows) {
    const name = String(row.tbl ?? row.table ?? "");
    if (!name) continue;
    tables[name] = Number(row.n ?? row.count ?? 0) || 0;
  }
  for (const table of SNAPSHOT_TABLES) {
    if (!(table in tables)) tables[table] = 0;
  }
  const byStatus = {};
  let totalCount = 0;
  let totalRevenue = 0;
  for (const row of revenueRows) {
    const status = String(row.status ?? "");
    const count = Number(row.count ?? row.n ?? 0) || 0;
    const revenue = round2(Number(row.revenue ?? 0) || 0);
    byStatus[status] = { count, revenue };
    totalCount += count;
    totalRevenue += revenue;
  }
  const approved = byStatus.approved ?? { count: 0, revenue: 0 };
  const names = migrationRows.map((row) => String(row.name ?? "")).filter(Boolean);
  return {
    tables,
    revenue: {
      byStatus,
      approvedCount: approved.count,
      approvedRevenue: round2(approved.revenue),
      totalCount,
      totalRevenue: round2(totalRevenue),
    },
    migrations: { count: names.length, names, latest: names.length ? names[names.length - 1] : null },
  };
}

/**
 * 快照对比（fail-closed）：migrations 名称列表精确一致、每表行数一致、收入按状态与合计一致。
 * 返回 { pass, mismatches }；mismatches 每项带 metric/expected/actual，便于排障与报告。
 */
export function compareSnapshots(expected, actual) {
  const mismatches = [];
  const exp = expected ?? {};
  const act = actual ?? {};
  const expMigrations = exp.migrations?.names ?? [];
  const actMigrations = act.migrations?.names ?? [];
  if (expMigrations.length !== actMigrations.length || expMigrations.some((name, i) => name !== actMigrations[i])) {
    mismatches.push({
      metric: "migrations",
      expected: { count: expMigrations.length, latest: exp.migrations?.latest ?? null },
      actual: { count: actMigrations.length, latest: act.migrations?.latest ?? null },
      detail: "d1_migrations 名称列表不一致（迁移链或导入完整性异常）",
    });
  }
  const expTables = exp.tables ?? {};
  const actTables = act.tables ?? {};
  for (const table of [...new Set([...Object.keys(expTables), ...Object.keys(actTables)])].sort()) {
    const e = Number(expTables[table] ?? 0) || 0;
    const a = Number(actTables[table] ?? 0) || 0;
    if (e !== a) mismatches.push({ metric: `table.${table}`, expected: e, actual: a });
  }
  const expRev = exp.revenue ?? {};
  const actRev = act.revenue ?? {};
  if ((expRev.approvedCount ?? 0) !== (actRev.approvedCount ?? 0))
    mismatches.push({
      metric: "revenue.approvedCount",
      expected: expRev.approvedCount ?? 0,
      actual: actRev.approvedCount ?? 0,
    });
  if (round2(expRev.approvedRevenue ?? 0) !== round2(actRev.approvedRevenue ?? 0))
    mismatches.push({
      metric: "revenue.approvedRevenue",
      expected: round2(expRev.approvedRevenue ?? 0),
      actual: round2(actRev.approvedRevenue ?? 0),
    });
  if (round2(expRev.totalRevenue ?? 0) !== round2(actRev.totalRevenue ?? 0))
    mismatches.push({
      metric: "revenue.totalRevenue",
      expected: round2(expRev.totalRevenue ?? 0),
      actual: round2(actRev.totalRevenue ?? 0),
    });
  const expStatuses = expRev.byStatus ?? {};
  const actStatuses = actRev.byStatus ?? {};
  for (const status of [...new Set([...Object.keys(expStatuses), ...Object.keys(actStatuses)])].sort()) {
    const e = expStatuses[status] ?? { count: 0, revenue: 0 };
    const a = actStatuses[status] ?? { count: 0, revenue: 0 };
    if ((e.count ?? 0) !== (a.count ?? 0))
      mismatches.push({ metric: `revenue.status.${status}.count`, expected: e.count ?? 0, actual: a.count ?? 0 });
    if (round2(e.revenue ?? 0) !== round2(a.revenue ?? 0))
      mismatches.push({
        metric: `revenue.status.${status}.revenue`,
        expected: round2(e.revenue ?? 0),
        actual: round2(a.revenue ?? 0),
      });
  }
  return { pass: mismatches.length === 0, mismatches };
}

// ---------- 恢复目标守卫与 metadata 校验 ----------

/** 恢复只允许 SCRATCH 库：名称必须带 keitaro-restore-drill- 前缀，且名称/id 都不得等于生产库。 */
export function validateScratchTarget({ scratchDbName, scratchDbId, prod }) {
  const name = String(scratchDbName ?? "").trim();
  const id = String(scratchDbId ?? "").trim();
  const prodName = String(prod?.name ?? "").trim();
  const prodId = String(prod?.id ?? "").trim();
  if (!name) throw new BackupConfigError("缺少 --scratch-db（恢复目标必须是 SCRATCH D1，禁止生产库）");
  if (!name.startsWith(SCRATCH_DB_PREFIX))
    throw new BackupConfigError(`恢复目标库名必须以 "${SCRATCH_DB_PREFIX}" 开头，拒绝操作：${name}`);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
    throw new BackupConfigError("缺少/非法 --scratch-db-id（须为 SCRATCH D1 的 UUID）");
  if (name === prodName || id === prodId)
    throw new BackupConfigError(`恢复目标与生产库相同（${prodName} / ${prodId}），拒绝执行`);
  return { name, id };
}

export function readBackupMetadata(path) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    throw new BackupConfigError(`无法读取 metadata：${error instanceof Error ? error.message : String(error)}`);
  }
  let metadata;
  try {
    metadata = JSON.parse(raw);
  } catch {
    throw new BackupIntegrityError("metadata.json 不是合法 JSON");
  }
  if (!metadata || metadata.schemaVersion !== BACKUP_METADATA_SCHEMA_VERSION)
    throw new BackupIntegrityError(`metadata schemaVersion 不兼容：${JSON.stringify(metadata?.schemaVersion)}`);
  if (!metadata.objects?.dump?.key || !metadata.objects.dump.sha256 || !metadata.snapshot)
    throw new BackupIntegrityError("metadata 缺少 objects.dump 或 snapshot 字段（fail-closed）");
  return metadata;
}

/** 恢复前校验下载的 .sql.gz：存在、字节数、sha256、解压后大小与 sha256 全部匹配才继续。 */
export function verifyDump(gzBuffer, metadata) {
  const expected = metadata.objects?.dump ?? {};
  if (gzBuffer.length === 0) throw new BackupIntegrityError("下载的备份对象为空");
  if (typeof expected.bytes === "number" && gzBuffer.length !== expected.bytes)
    throw new BackupIntegrityError(`dump 字节数不一致：expected ${expected.bytes}, actual ${gzBuffer.length}`);
  const actualSha = sha256Hex(gzBuffer);
  if (actualSha !== expected.sha256)
    throw new BackupIntegrityError(`dump sha256 不一致：expected ${expected.sha256}, actual ${actualSha}`);
  let sql;
  try {
    sql = gunzipBuffer(gzBuffer);
  } catch {
    throw new BackupIntegrityError("dump gzip 解压失败（对象损坏或非 gzip）");
  }
  const rawExpected = metadata.dump ?? {};
  if (typeof rawExpected.uncompressedBytes === "number" && sql.length !== rawExpected.uncompressedBytes)
    throw new BackupIntegrityError(
      `dump 解压后字节数不一致：expected ${rawExpected.uncompressedBytes}, actual ${sql.length}`,
    );
  if (rawExpected.sha256Uncompressed && sha256Hex(sql) !== rawExpected.sha256Uncompressed)
    throw new BackupIntegrityError("dump 解压后 sha256 不一致");
  if (sql.length === 0) throw new BackupIntegrityError("dump 解压后为空");
  return { sql, actualSha, rawSha: sha256Hex(sql) };
}

/** 为 SCRATCH 库生成独立 wrangler 配置（d1 execute 只认配置内的绑定；绝不使用生产 wrangler.jsonc）。 */
export function writeScratchConfig({ dir, scratchDbName, scratchDbId, prod }) {
  const target = validateScratchTarget({ scratchDbName, scratchDbId, prod });
  const path = resolve(dir, "restore-drill.wrangler.jsonc");
  const config = {
    name: "keitaro-restore-drill",
    compatibility_date: "2026-01-01",
    d1_databases: [{ binding: "SCRATCH_DB", database_name: target.name, database_id: target.id }],
  };
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  return path;
}

/** 解析 CLI 参数：未知参数直接报错（避免拼写错误被静默忽略）。 */
export function parseCliArgs(argv, spec) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i]);
    if (arg === "--help" || arg === "-h") {
      out.help = true;
      continue;
    }
    const key = spec[arg];
    if (!key) throw new BackupConfigError(`未知参数：${arg}`);
    if (key.flag) {
      out[key.name] = true;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || String(value).startsWith("--")) throw new BackupConfigError(`参数 ${arg} 缺少取值`);
    i += 1;
    out[key.name] = value;
  }
  return out;
}
