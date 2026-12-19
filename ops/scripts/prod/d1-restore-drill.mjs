#!/usr/bin/env node
// ops/scripts/prod/d1-restore-drill.mjs —— D1 备份恢复演练（#1185 D5 F3 + D12；季度/发布前手动执行）。
//
// 流程：从私有 R2 桶下载 <db>/<date>/{metadata.json,dump.sql.gz} → 校验 dump 字节数 + sha256 +
// 解压后 sha256 → 生成仅含 SCRATCH 库的临时 wrangler 配置 → 导入 SCRATCH D1（绝不使用生产库）→
// 在 SCRATCH 上抓取行数/收入/迁移链，与 metadata 中「由 dump 本身算出的恢复基线快照」逐项比对 →
// 报告 pass/mismatches；任何不一致或完整性失败均 fail-closed。
//
// 安全边界：
// - 恢复目标必须是 `keitaro-restore-drill-` 前缀的 SCRATCH D1，且名称/ID 均不得等于 wrangler.jsonc 生产库；
//   所有 d1 execute 都显式 `--config <scratch config>`，绝不触碰生产 D1；
// - 不自动创建/删除任何远端 D1 数据库或 R2 对象（owner 在演练前后手动创建/清理 SCRATCH 库）；
// - 凭据只用 CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID（env 或 .dev.vars），错误输出脱敏；
// - 本地明文 SQL / gz 默认演练后清理（--keep-artifacts 保留排障）。
//
// 用法：node ops/scripts/prod/d1-restore-drill.mjs --date YYYY-MM-DD --scratch-db keitaro-restore-drill-YYYYMMDD
//         --scratch-db-id <uuid> [--db NAME] [--bucket NAME] [--prefix P] [--work-dir DIR]
//         [--timeout-ms N] [--import-timeout-ms N] [--keep-artifacts]
// 退出码：0 演练通过；1 完整性校验或快照比对失败；2 配置/凭据/SCRATCH 目标/基础设施错误。
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  BackupConfigError,
  BackupIntegrityError,
  buildBackupKeys,
  buildSnapshotFromRows,
  compareSnapshots,
  DEFAULT_BACKUP_BUCKET,
  DEFAULT_BACKUP_PREFIX,
  DEFAULT_COMMAND_TIMEOUT_MS,
  defaultExec,
  extractRows,
  loadBackupConfig,
  makeWranglerRunner,
  normalizeDateArg,
  normalizePrefix,
  parseCliArgs,
  positiveInt,
  readBackupMetadata,
  redactSecrets,
  snapshotCountsSql,
  snapshotMigrationsSql,
  snapshotRevenueSql,
  validateScratchTarget,
  verifyDump,
  writeScratchConfig,
} from "./backup-common.mjs";

/** 导入超时（默认 30 分钟）：大 dump 导入比导出/下载慢。 */
export const DEFAULT_IMPORT_TIMEOUT_MS = 30 * 60 * 1000;

export const USAGE = `Usage: node ops/scripts/prod/d1-restore-drill.mjs --date YYYY-MM-DD --scratch-db NAME --scratch-db-id UUID [options]

  --date YYYY-MM-DD         backup date to restore (required)
  --scratch-db NAME         SCRATCH D1 name, must start with "keitaro-restore-drill-" (required)
  --scratch-db-id UUID      SCRATCH D1 id (from: wrangler d1 create keitaro-restore-drill-...) (required)
  --db NAME                 source database name (default: wrangler.jsonc production database_name)
  --bucket NAME             R2 bucket (default: ${DEFAULT_BACKUP_BUCKET} or D1_BACKUP_BUCKET)
  --prefix PATH             object key prefix (default: ${DEFAULT_BACKUP_PREFIX} or D1_BACKUP_PREFIX)
  --work-dir DIR            local work dir (default: restore-drill-out)
  --timeout-ms N            per-command timeout (default: ${DEFAULT_COMMAND_TIMEOUT_MS})
  --import-timeout-ms N     import timeout (default: ${DEFAULT_IMPORT_TIMEOUT_MS})
  --keep-artifacts          keep downloaded dump/sql and temp scratch config in work-dir
  --help                    show this help
`;

const ARG_SPEC = {
  "--db": { name: "db" },
  "--bucket": { name: "bucket" },
  "--prefix": { name: "prefix" },
  "--date": { name: "date" },
  "--scratch-db": { name: "scratchDb" },
  "--scratch-db-id": { name: "scratchDbId" },
  "--work-dir": { name: "workDir" },
  "--timeout-ms": { name: "timeoutMs" },
  "--import-timeout-ms": { name: "importTimeoutMs" },
  "--keep-artifacts": { name: "keepArtifacts", flag: true },
};

export function parseRestoreArgs(argv) {
  const parsed = parseCliArgs(argv, ARG_SPEC);
  if (parsed.help) return parsed;
  if (!parsed.date) throw new BackupConfigError("缺少 --date YYYY-MM-DD（恢复演练必须显式指定备份日期）");
  return parsed;
}

/** 退出码：0 通过；1 校验/比对失败；2 配置/基础设施错误。便于单测锁定。 */
export function decideExitCode(report) {
  if (!report || typeof report !== "object") return 2;
  return report.pass === true && report.ok === true ? 0 : 1;
}

/** 从注入的 queryScratch 抓取快照；d1_migrations 查询失败视为 fail-closed（migrations 不通过）。 */
async function collectScratchSnapshot(queryScratch) {
  const countRows = await queryScratch(snapshotCountsSql());
  const revenueRows = await queryScratch(snapshotRevenueSql());
  let migrationRows = [];
  let migrationsError = null;
  try {
    migrationRows = await queryScratch(snapshotMigrationsSql());
  } catch (error) {
    migrationsError = error instanceof Error ? error.message : String(error);
  }
  return {
    actual: buildSnapshotFromRows({ countRows, revenueRows, migrationRows }),
    migrationsError,
  };
}

function buildReport({
  nowMs,
  database,
  prodId,
  bucket,
  date,
  keys,
  scratch,
  gzBytes,
  actualSha,
  uncompressedBytes,
  expected,
  actual,
  migrationsError,
}) {
  let comparison;
  if (migrationsError) {
    comparison = {
      pass: false,
      mismatches: [
        {
          metric: "migrations",
          expected: expected.migrations,
          actual: null,
          detail: `SCRATCH 缺少 d1_migrations，无法校验迁移链（fail-closed）：${migrationsError.slice(0, 240)}`,
        },
      ],
    };
  } else {
    comparison = compareSnapshots(expected, actual);
  }
  const tableMetrics = comparison.mismatches.filter((m) => m.metric.startsWith("table."));
  const revenueMetrics = comparison.mismatches.filter((m) => m.metric.startsWith("revenue."));
  const migrationMetrics = comparison.mismatches.filter((m) => m.metric === "migrations");
  return {
    ok: comparison.pass,
    pass: comparison.pass,
    kind: "d1-restore-drill",
    checkedAt: new Date(nowMs).toISOString(),
    database: { name: database, id: prodId },
    bucket,
    date,
    dumpKey: keys.dumpKey,
    scratch: { name: scratch.name, id: scratch.id },
    integrity: {
      sha256Verified: true,
      bytes: gzBytes,
      sha256: actualSha,
      uncompressedBytes,
    },
    migrations: { pass: migrationMetrics.length === 0, expected: expected.migrations, actual: actual.migrations },
    rowCounts: { pass: tableMetrics.length === 0, expected: expected.tables, actual: actual.tables },
    revenue: { pass: revenueMetrics.length === 0, expected: expected.revenue, actual: actual.revenue },
    mismatches: comparison.mismatches,
  };
}

/**
 * 执行恢复演练。exec 与 hooks（fetchObject/importDump/queryScratch）可注入做确定性测试；
 * 真实运行走 wrangler CLI：所有 d1 execute 都带 --config <scratch config>，不触碰生产库。
 */
export async function runRestoreDrill({
  argv = [],
  args = null,
  cwd = process.cwd(),
  env = process.env,
  nowMs = Date.now(),
  exec = defaultExec,
  hooks = {},
  log = () => {},
} = {}) {
  const parsed = args ?? parseRestoreArgs(argv);
  if (parsed.help) return { help: true, usage: USAGE };
  const cfg = loadBackupConfig({ env, cwd });
  const prod = { name: cfg.databaseName, id: cfg.databaseId };
  const scratch = validateScratchTarget({
    scratchDbName: parsed.scratchDb,
    scratchDbId: parsed.scratchDbId,
    prod,
  });
  const bucket = String(parsed.bucket ?? env.D1_BACKUP_BUCKET ?? DEFAULT_BACKUP_BUCKET).trim();
  if (!bucket || /[\s/]/.test(bucket)) throw new BackupConfigError(`--bucket 非法：${JSON.stringify(bucket)}`);
  const prefix = normalizePrefix(parsed.prefix ?? env.D1_BACKUP_PREFIX ?? DEFAULT_BACKUP_PREFIX);
  const database = String(parsed.db ?? prod.name).trim();
  const date = normalizeDateArg(parsed.date, nowMs);
  const keys = buildBackupKeys({ prefix, database, date });
  const workDir = resolve(cwd, parsed.workDir ?? "restore-drill-out");
  const commandTimeoutMs = positiveInt(
    parsed.timeoutMs ?? env.D1_BACKUP_TIMEOUT_MS,
    DEFAULT_COMMAND_TIMEOUT_MS,
    "--timeout-ms",
  );
  const importTimeoutMs = positiveInt(
    parsed.importTimeoutMs ?? env.D1_RESTORE_IMPORT_TIMEOUT_MS,
    DEFAULT_IMPORT_TIMEOUT_MS,
    "--import-timeout-ms",
  );
  const run = makeWranglerRunner({ cwd, env, exec, timeoutMs: commandTimeoutMs });

  mkdirSync(workDir, { recursive: true });
  const metadataPath = resolve(workDir, "metadata.json");
  const dumpPath = resolve(workDir, "dump.sql.gz");
  const sqlPath = resolve(workDir, "dump.sql");
  const reportPath = resolve(workDir, "restore-drill-report.json");
  let scratchConfigPath = null;

  const fetchObject =
    hooks.fetchObject ??
    (async (key, dest) => {
      await run(["r2", "object", "get", `${bucket}/${key}`, "--file", dest, "--remote"], {
        timeoutMs: commandTimeoutMs,
        label: `r2 object get ${key}`,
      });
    });

  try {
    log(`fetching metadata ${keys.metadataKey}`);
    await fetchObject(keys.metadataKey, metadataPath);
    const metadata = readBackupMetadata(metadataPath);
    if (metadata.database?.name !== database)
      throw new BackupConfigError(
        `metadata 数据库不匹配：metadata=${metadata.database?.name}, expected=${database}（拒绝拿错库演练）`,
      );
    if (metadata.database?.id && metadata.database.id !== prod.id)
      throw new BackupConfigError("metadata 数据库 id 与当前 wrangler.jsonc 生产库不一致，拒绝演练");
    if (metadata.objects?.dump?.key !== keys.dumpKey)
      throw new BackupConfigError(
        `metadata dump key 不匹配：metadata=${metadata.objects?.dump?.key}, expected=${keys.dumpKey}`,
      );

    log(`fetching dump ${keys.dumpKey}`);
    await fetchObject(keys.dumpKey, dumpPath);
    const gz = readFileSync(dumpPath);
    const { sql, actualSha } = verifyDump(gz, metadata);
    writeFileSync(sqlPath, sql);

    scratchConfigPath = hooks.writeScratchConfig
      ? hooks.writeScratchConfig({ dir: workDir, scratchDbName: scratch.name, scratchDbId: scratch.id, prod })
      : writeScratchConfig({ dir: workDir, scratchDbName: scratch.name, scratchDbId: scratch.id, prod });

    const importDump =
      hooks.importDump ??
      (async ({ sqlPath: file, configPath }) => {
        log(`importing dump into SCRATCH ${scratch.name}`);
        await run(["d1", "execute", "SCRATCH_DB", "--remote", "--config", configPath, "--file", file, "--yes"], {
          timeoutMs: importTimeoutMs,
          label: "d1 execute scratch import",
        });
      });
    const queryScratch =
      hooks.queryScratch ??
      (async (sqlText) => {
        const res = await run(
          ["d1", "execute", "SCRATCH_DB", "--remote", "--config", scratchConfigPath, "--json", "--command", sqlText],
          { timeoutMs: commandTimeoutMs, label: "d1 execute scratch query" },
        );
        return extractRows(res.stdout);
      });

    await importDump({ sqlPath, configPath: scratchConfigPath });
    const { actual, migrationsError } = await collectScratchSnapshot(queryScratch);
    const report = buildReport({
      nowMs,
      database,
      prodId: prod.id,
      bucket,
      date,
      keys,
      scratch,
      gzBytes: gz.length,
      actualSha,
      uncompressedBytes: sql.length,
      expected: metadata.snapshot,
      actual,
      migrationsError,
    });
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    return report;
  } finally {
    if (!parsed.keepArtifacts) {
      for (const file of [sqlPath, dumpPath, scratchConfigPath]) {
        if (file) rmSync(file, { force: true });
      }
    }
  }
}

export async function main(argv = process.argv.slice(2), { env = process.env } = {}) {
  let parsed;
  try {
    parsed = parseRestoreArgs(argv);
  } catch (error) {
    console.error(`[d1-restore-drill] ${redactSecrets(error instanceof Error ? error.message : String(error), env)}`);
    return 2;
  }
  if (parsed.help) {
    console.log(USAGE);
    return 0;
  }
  try {
    const report = await runRestoreDrill({
      argv,
      env,
      log: (msg) => console.error(`[d1-restore-drill] ${msg}`),
    });
    console.log(JSON.stringify(report, null, 2));
    if (!report.pass) {
      console.error(`[d1-restore-drill] FAILED: ${report.mismatches.length} mismatch(es)`);
    } else {
      console.error(
        `[d1-restore-drill] PASS: migrations=${report.migrations.actual.count}, tables=${Object.keys(report.rowCounts.actual).length}, approvedRevenue=${report.revenue.actual.approvedRevenue}`,
      );
    }
    return decideExitCode(report);
  } catch (error) {
    const message = redactSecrets(error instanceof Error ? error.message : String(error), env);
    console.error(`[d1-restore-drill] error: ${message}`);
    if (error instanceof BackupConfigError) return 2;
    if (error instanceof BackupIntegrityError) return 1;
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then((code) => process.exit(code));
}
