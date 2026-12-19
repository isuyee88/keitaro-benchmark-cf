#!/usr/bin/env node
// ops/scripts/prod/d1-backup.mjs —— D1 周期 R2 备份（#1185 D5 F3 + D12；默认由 .github/workflows/backup.yml 调度）。
//
// 流程：wrangler d1 export --remote → 读取明文 SQL → 用真实 SQLite 计算恢复基线快照（校验可导入）→
// gzip → sha256 → wrangler r2 object put 到私有桶 keitaro-d1-backups 的 backups/d1/<db>/<date>/ →
// 上传 metadata.json（含 sha256/字节数/行数/收入/迁移链基线）。
//
// 安全与边界：
// - 全程只读生产 D1；不写 D1、不删任何 R2 对象（保留策略由 owner 配 R2 lifecycle）。
// - 不新增 Worker R2 binding；上传只用 account API 的 wrangler CLI（CLOUDFLARE_API_TOKEN + ACCOUNT_ID）。
// - 单次导出上限 --max-bytes（默认 1 GiB）、单命令超时 --timeout-ms（默认 15 分钟）；
//   导出文件 sha256 校验后才上传；token 永不打印（错误输出经 redactSecrets）。
// - 桶不存在时 `--ensure-bucket` 幂等创建；创建失败（缺 R2 Edit 权限等）给出明确 owner 步骤并 fail-closed。
// - 退出码：0 成功；1 完整性/上限失败；2 配置/凭据/wrangler 基础设施失败。
//
// 用法：node ops/scripts/prod/d1-backup.mjs [--db NAME] [--bucket NAME] [--prefix P] [--date YYYY-MM-DD]
//         [--out-dir DIR] [--max-bytes N] [--timeout-ms N] [--ensure-bucket] [--ensure-bucket-only]
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  BACKUP_METADATA_SCHEMA_VERSION,
  BackupConfigError,
  BackupIntegrityError,
  buildBackupKeys,
  DEFAULT_BACKUP_BUCKET,
  DEFAULT_BACKUP_MAX_BYTES,
  DEFAULT_BACKUP_PREFIX,
  DEFAULT_COMMAND_TIMEOUT_MS,
  defaultExec,
  gzipBuffer,
  loadBackupConfig,
  makeWranglerRunner,
  normalizeDateArg,
  normalizePrefix,
  parseCliArgs,
  positiveInt,
  redactSecrets,
  sha256Hex,
  snapshotFromDumpSql,
} from "./backup-common.mjs";

export const USAGE = `Usage: node ops/scripts/prod/d1-backup.mjs [options]

  --db NAME               D1 database name (default: wrangler.jsonc first d1_databases.database_name)
  --bucket NAME           R2 bucket (default: ${DEFAULT_BACKUP_BUCKET} or D1_BACKUP_BUCKET)
  --prefix PATH           object key prefix (default: ${DEFAULT_BACKUP_PREFIX} or D1_BACKUP_PREFIX)
  --date YYYY-MM-DD       UTC date for the object path (default: today UTC)
  --out-dir DIR           local work dir (default: backup-out or D1_BACKUP_OUT_DIR)
  --max-bytes N           max raw SQL export size (default: ${DEFAULT_BACKUP_MAX_BYTES})
  --timeout-ms N          per-command timeout (default: ${DEFAULT_COMMAND_TIMEOUT_MS})
  --ensure-bucket         create the bucket if missing before backup (idempotent)
  --ensure-bucket-only    only ensure the bucket exists (used by workflow preflight)
  --help                  show this help
`;

const ARG_SPEC = {
  "--db": { name: "db" },
  "--bucket": { name: "bucket" },
  "--prefix": { name: "prefix" },
  "--date": { name: "date" },
  "--out-dir": { name: "outDir" },
  "--max-bytes": { name: "maxBytes" },
  "--timeout-ms": { name: "timeoutMs" },
  "--ensure-bucket": { name: "ensureBucket", flag: true },
  "--ensure-bucket-only": { name: "ensureBucketOnly", flag: true },
};

export function parseBackupArgs(argv) {
  return parseCliArgs(argv, ARG_SPEC);
}

/**
 * 幂等确保 R2 桶存在：尝试 create；已存在（含并发创建）视为成功；
 * 其他失败（典型：token 无 R2 Edit / 账户无 R2 订阅）抛错并给出 owner 操作步骤。
 */
export async function ensureBucket(run, bucket, { env = process.env } = {}) {
  const res = await run(["r2", "bucket", "create", bucket], { allowFailure: true, label: "r2 bucket create" });
  if (res.status === 0) return { bucket, created: true };
  const text = redactSecrets(`${res.stderr}\n${res.stdout}`.trim(), env);
  if (/already exists|already owned|already have|bucket.*exist|10004/i.test(text)) return { bucket, created: false };
  throw new BackupConfigError(
    `R2 私有桶 "${bucket}" 创建失败（fail-closed）。Owner action：在 Cloudflare Dashboard → R2 手动创建私有桶 ` +
      `"${bucket}"（不要开 Public access），并为仓库 secret CLOUDFLARE_API_TOKEN 授予 R2 Edit（以及 D1 Read）权限。` +
      `wrangler: ${text.slice(0, 400)}`,
  );
}

/**
 * 执行一次备份。可注入 exec/cwd/env/nowMs 做确定性测试（不触网、不落 token）。
 * 返回 metadata（与上传到 R2 的 metadata.json 内容一致）。
 */
export async function runBackup({
  argv = [],
  args = null,
  cwd = process.cwd(),
  env = process.env,
  nowMs = Date.now(),
  exec = defaultExec,
  log = () => {},
} = {}) {
  const parsed = args ?? parseBackupArgs(argv);
  if (parsed.help) return { help: true, usage: USAGE };
  const cfg = loadBackupConfig({ env, cwd });
  const bucket = String(parsed.bucket ?? env.D1_BACKUP_BUCKET ?? DEFAULT_BACKUP_BUCKET).trim();
  if (!bucket || /[\s/]/.test(bucket)) throw new BackupConfigError(`--bucket 非法：${JSON.stringify(bucket)}`);
  const prefix = normalizePrefix(parsed.prefix ?? env.D1_BACKUP_PREFIX ?? DEFAULT_BACKUP_PREFIX);
  const date = normalizeDateArg(parsed.date, nowMs);
  const database = String(parsed.db ?? cfg.databaseName).trim();
  const outDir = resolve(cwd, parsed.outDir ?? env.D1_BACKUP_OUT_DIR ?? "backup-out");
  const maxBytes = positiveInt(parsed.maxBytes ?? env.D1_BACKUP_MAX_BYTES, DEFAULT_BACKUP_MAX_BYTES, "--max-bytes");
  const timeoutMs = positiveInt(
    parsed.timeoutMs ?? env.D1_BACKUP_TIMEOUT_MS,
    DEFAULT_COMMAND_TIMEOUT_MS,
    "--timeout-ms",
  );
  const keys = buildBackupKeys({ prefix, database, date });
  const run = makeWranglerRunner({ cwd, env, exec, timeoutMs, log });

  let ensuredBucket = null;
  if (parsed.ensureBucket || parsed.ensureBucketOnly) {
    ensuredBucket = await ensureBucket(run, bucket, { env });
    log(`bucket ${bucket}: ${ensuredBucket.created ? "created" : "already exists"}`);
    if (parsed.ensureBucketOnly) return { ensuredBucket };
  }

  mkdirSync(outDir, { recursive: true });
  const rawPath = resolve(outDir, "dump.sql");
  const dumpPath = resolve(outDir, "dump.sql.gz");
  const metadataPath = resolve(outDir, "metadata.json");

  log(`exporting ${database} (remote) -> ${rawPath}`);
  await run(["d1", "export", database, "--remote", "--output", rawPath, "--skip-confirmation"], {
    timeoutMs,
    label: "d1 export",
  });
  if (!existsSync(rawPath)) throw new BackupIntegrityError(`d1 export 未生成输出文件：${rawPath}`);
  const rawStat = statSync(rawPath);
  if (rawStat.size <= 0) throw new BackupIntegrityError("d1 export 输出为空（0 字节）");
  if (rawStat.size > maxBytes)
    throw new BackupIntegrityError(`d1 export 输出 ${rawStat.size} 字节超过上限 ${maxBytes}（--max-bytes）`);

  const rawSql = readFileSync(rawPath);
  // 1) 先从 dump 计算恢复基线快照（同时验证 dump 能被真实 SQLite 导入）：不能导入则不上传。
  const snapshot = await snapshotFromDumpSql(rawSql.toString("utf8"));
  // 2) gzip + sha256（校验和上传前已在本地计算；metadata 记录两者）。
  const gz = gzipBuffer(rawSql);
  if (gz.length > maxBytes) throw new BackupIntegrityError(`gzip 后 ${gz.length} 字节超过上限 ${maxBytes}`);
  writeFileSync(dumpPath, gz);
  const dumpSha256 = sha256Hex(gz);
  const rawSha256 = sha256Hex(rawSql);

  const metadata = {
    schemaVersion: BACKUP_METADATA_SCHEMA_VERSION,
    kind: "d1-backup",
    createdAt: new Date(nowMs).toISOString(),
    database: { name: database, id: cfg.databaseId },
    bucket,
    date,
    objects: {
      dump: {
        key: keys.dumpKey,
        bucket,
        bytes: gz.length,
        sha256: dumpSha256,
        contentType: "application/gzip",
      },
      metadata: {
        key: keys.metadataKey,
        bucket,
        contentType: "application/json",
      },
    },
    dump: {
      uncompressedBytes: rawSql.length,
      sha256Uncompressed: rawSha256,
      compatibility: "d1",
      format: "sql",
    },
    snapshot,
    retention: {
      autoDelete: false,
      note: "No automatic deletion: owner manages R2 lifecycle / retention policy; AGENTS.md §6 forbids automated remote deletes.",
    },
    checks: { dumpImportedToSqlite: true, sha256ComputedLocally: true, maxBytes },
  };

  log(`uploading ${keys.dumpKey} (${gz.length} bytes, sha256 ${dumpSha256.slice(0, 12)}…)`);
  await run(
    [
      "r2",
      "object",
      "put",
      keys.objectPath(bucket, keys.dumpKey),
      "--file",
      dumpPath,
      "--remote",
      "--content-type",
      "application/gzip",
    ],
    { timeoutMs, label: "r2 object put dump" },
  );
  const metadataJson = `${JSON.stringify(metadata, null, 2)}\n`;
  writeFileSync(metadataPath, metadataJson, "utf8");
  log(`uploading ${keys.metadataKey}`);
  await run(
    [
      "r2",
      "object",
      "put",
      keys.objectPath(bucket, keys.metadataKey),
      "--file",
      metadataPath,
      "--remote",
      "--content-type",
      "application/json",
    ],
    { timeoutMs, label: "r2 object put metadata" },
  );
  // 明文 SQL 含 PII：上传后即删；本地保留 .sql.gz 与 metadata 供排障/演练。
  rmSync(rawPath, { force: true });

  return { metadata, metadataPath, dumpPath, keys, ensuredBucket };
}

export async function main(argv = process.argv.slice(2), { env = process.env } = {}) {
  let parsed;
  try {
    parsed = parseBackupArgs(argv);
  } catch (error) {
    console.error(`[d1-backup] ${redactSecrets(error instanceof Error ? error.message : String(error), env)}`);
    return 2;
  }
  if (parsed.help) {
    console.log(USAGE);
    return 0;
  }
  try {
    const result = await runBackup({ argv, env, log: (msg) => console.error(`[d1-backup] ${msg}`) });
    const payload = result.metadata
      ? { ...result.metadata, ensuredBucket: result.ensuredBucket }
      : { ensuredBucket: result.ensuredBucket };
    console.log(JSON.stringify(payload, null, 2));
    return 0;
  } catch (error) {
    const message = redactSecrets(error instanceof Error ? error.message : String(error), env);
    console.error(`[d1-backup] error: ${message}`);
    if (error instanceof BackupConfigError) return 2;
    if (error instanceof BackupIntegrityError) return 1;
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then((code) => process.exit(code));
}
