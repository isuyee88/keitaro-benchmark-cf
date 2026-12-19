// backup-common.test.mjs —— #1185 D5/D12 备份/恢复共享工具单测：纯函数 + 真实 SQLite 解析 dump 快照。
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  BackupConfigError,
  BackupIntegrityError,
  buildBackupKeys,
  buildSnapshotFromRows,
  compareSnapshots,
  extractJsoncValue,
  extractRows,
  gzipBuffer,
  gunzipBuffer,
  isTransientWranglerError,
  loadBackupConfig,
  makeWranglerRunner,
  normalizeDateArg,
  parseCliArgs,
  parseDevVars,
  positiveInt,
  redactSecrets,
  sha256Hex,
  snapshotFromDumpSql,
  validateScratchTarget,
  verifyDump,
  writeScratchConfig,
} from "./backup-common.mjs";
import {
  BACKUP_DATE,
  buildBackupArtifacts,
  expectedMiniSnapshot,
  miniDumpSql,
  PROD_ID,
  PROD_NAME,
  SCRATCH_ID,
  SCRATCH_NAME,
  testWranglerJsonc,
} from "./backup-test-fixtures.mjs";

describe("backup-common config & args", () => {
  let dir;
  before(() => {
    dir = mkdtempSync(join(tmpdir(), "backup-common-"));
    writeFileSync(join(dir, "wrangler.jsonc"), testWranglerJsonc(), "utf8");
    writeFileSync(
      join(dir, ".dev.vars"),
      'CLOUDFLARE_API_TOKEN="devvars-token-0123456789"\nCLOUDFLARE_ACCOUNT_ID=devvars-account\n# comment\n',
      "utf8",
    );
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it("parseDevVars 解析引号/注释值", () => {
    assert.deepEqual(parseDevVars('A="x y"\nB=2\n# C=3\nBAD\n'), { A: "x y", B: "2" });
  });

  it("extractJsoncValue 缺失键报 BackupConfigError", () => {
    assert.equal(extractJsoncValue('{ "database_name": "x" }', "database_name"), "x");
    assert.throws(() => extractJsoncValue("{ }", "database_name"), BackupConfigError);
  });

  it("loadBackupConfig：env 优先，.dev.vars 回退；缺凭据 fail-closed", () => {
    const fromEnv = loadBackupConfig({
      cwd: dir,
      env: { CLOUDFLARE_API_TOKEN: "env-token-0123456789", CLOUDFLARE_ACCOUNT_ID: "env-acct" },
    });
    assert.equal(fromEnv.token, "env-token-0123456789");
    assert.equal(fromEnv.databaseName, PROD_NAME);
    assert.equal(fromEnv.databaseId, PROD_ID);
    assert.equal(fromEnv.account, "env-acct");
    const fromFile = loadBackupConfig({ cwd: dir, env: {} });
    assert.equal(fromFile.token, "devvars-token-0123456789");
    assert.equal(fromFile.account, "devvars-account");
    const emptyDir = mkdtempSync(join(tmpdir(), "backup-common-empty-"));
    writeFileSync(join(emptyDir, "wrangler.jsonc"), testWranglerJsonc(), "utf8");
    try {
      assert.throws(() => loadBackupConfig({ cwd: emptyDir, env: {} }), /CLOUDFLARE_API_TOKEN/);
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  it("真实仓库 wrangler.jsonc 可解析出生产库标识（配置漂移守卫）", () => {
    const cfg = loadBackupConfig({
      cwd: process.cwd(),
      env: { CLOUDFLARE_API_TOKEN: "repo-check-token-0123456789", CLOUDFLARE_ACCOUNT_ID: "repo-check-account" },
    });
    assert.equal(cfg.databaseName, "keitaro-benchmark-db");
    assert.match(cfg.databaseId, /^[0-9a-f-]{36}$/);
  });

  it("redactSecrets 抹掉 token 与 Bearer 串", () => {
    const env = { CLOUDFLARE_API_TOKEN: "super-secret-token-value" };
    const out = redactSecrets("authorization: Bearer abc.def-123 token=super-secret-token-value", env);
    assert.ok(!out.includes("super-secret-token-value"));
    assert.ok(!out.includes("abc.def-123"));
    assert.ok(out.includes("Bearer ***"));
  });

  it("buildBackupKeys 路径约定 + 非法输入拒绝", () => {
    const keys = buildBackupKeys({ database: PROD_NAME, date: BACKUP_DATE });
    assert.equal(keys.dumpKey, `backups/d1/${PROD_NAME}/${BACKUP_DATE}/dump.sql.gz`);
    assert.equal(keys.metadataKey, `backups/d1/${PROD_NAME}/${BACKUP_DATE}/metadata.json`);
    assert.equal(keys.objectPath("keitaro-d1-backups", keys.dumpKey), `keitaro-d1-backups/${keys.dumpKey}`);
    assert.throws(() => buildBackupKeys({ database: "bad name", date: BACKUP_DATE }), BackupConfigError);
    assert.throws(() => buildBackupKeys({ database: PROD_NAME, date: "2026-13-40" }), BackupConfigError);
    assert.throws(() => buildBackupKeys({ database: PROD_NAME, date: BACKUP_DATE, prefix: "../x" }), BackupConfigError);
    assert.equal(normalizeDateArg(undefined, Date.parse("2026-12-17T02:30:00.000Z")), "2026-12-17");
    assert.throws(() => normalizeDateArg("17-12-2026"), BackupConfigError);
    assert.equal(positiveInt(undefined, 7, "x"), 7);
    assert.throws(() => positiveInt("0", 7, "x"), BackupConfigError);
  });

  it("parseCliArgs 支持 flag/value 并拒绝未知参数与缺值", () => {
    const spec = { "--date": { name: "date" }, "--flag": { name: "flag", flag: true } };
    assert.deepEqual(parseCliArgs(["--date", "2026-12-17", "--flag"], spec), { date: "2026-12-17", flag: true });
    assert.throws(() => parseCliArgs(["--nope"], spec), BackupConfigError);
    assert.throws(() => parseCliArgs(["--date"], spec), BackupConfigError);
    assert.throws(() => parseCliArgs(["--date", "--flag"], spec), BackupConfigError);
  });
});

describe("backup-common dump snapshot & integrity", () => {
  it("sha256 / gzip roundtrip", () => {
    const raw = Buffer.from("hello dump", "utf8");
    assert.equal(sha256Hex(raw), sha256Hex(Buffer.from("hello dump", "utf8")));
    assert.deepEqual(gunzipBuffer(gzipBuffer(raw)), raw);
  });

  it("snapshotFromDumpSql 从真实 SQLite dump 计算行数/收入/迁移链", async () => {
    const snapshot = await snapshotFromDumpSql(miniDumpSql());
    assert.deepEqual(snapshot, expectedMiniSnapshot());
    assert.equal(snapshot.tables.conversions, 5);
    assert.equal(snapshot.revenue.approvedCount, 4);
    assert.equal(snapshot.revenue.approvedRevenue, 30.8);
    assert.equal(snapshot.revenue.byStatus.rejected.revenue, 5);
    assert.equal(snapshot.revenue.totalCount, 5);
    assert.equal(snapshot.revenue.totalRevenue, 35.8);
    assert.deepEqual(snapshot.migrations.names, ["0000_init.sql", "0093_retention_purge.sql"]);
    assert.equal(snapshot.migrations.latest, "0093_retention_purge.sql");
  });

  it("snapshotFromDumpSql：不可导入 / 缺 d1_migrations / 缺核心表 → fail-closed", async () => {
    await assert.rejects(() => snapshotFromDumpSql("NOT SQL AT ALL;"), BackupIntegrityError);
    await assert.rejects(
      () => snapshotFromDumpSql("CREATE TABLE conversions (id INTEGER PRIMARY KEY);"),
      BackupIntegrityError,
    );
    const noMigrations = miniDumpSql()
      .replace(/CREATE TABLE d1_migrations[\s\S]*?;/, "")
      .replace(/INSERT INTO d1_migrations[^;]*;/, "");
    await assert.rejects(() => snapshotFromDumpSql(noMigrations), /d1_migrations|快照失败/);
  });

  it("verifyDump 校验字节数、sha256、解压后大小/sha；任一项不符即拒绝", async () => {
    const { metadata, gz, sql } = await buildBackupArtifacts();
    const verified = verifyDump(gz, metadata);
    assert.equal(verified.actualSha, metadata.objects.dump.sha256);
    assert.equal(verified.rawSha, metadata.dump.sha256Uncompressed);
    assert.equal(verified.sql.toString("utf8"), sql);

    const tampered = Buffer.from(gz);
    tampered[tampered.length - 1] ^= 0xff;
    assert.throws(() => verifyDump(tampered, metadata), /sha256|字节数|解压/);
    assert.throws(() => verifyDump(Buffer.alloc(0), metadata), BackupIntegrityError);
    assert.throws(
      () =>
        verifyDump(gz, {
          ...metadata,
          objects: { ...metadata.objects, dump: { ...metadata.objects.dump, sha256: "0".repeat(64) } },
        }),
      /sha256/,
    );
    assert.throws(
      () => verifyDump(gz, { ...metadata, dump: { ...metadata.dump, uncompressedBytes: 1 } }),
      /解压后字节数/,
    );
  });

  it("extractRows 兼容 wrangler --json 多种输出形状，空输出返回 []", () => {
    assert.deepEqual(extractRows(""), []);
    assert.deepEqual(extractRows('[{"results":[{"tbl":"conversions","n":2}],"success":true}]'), [
      { tbl: "conversions", n: 2 },
    ]);
    assert.deepEqual(extractRows('{"results":[{"a":1}]}'), [{ a: 1 }]);
    assert.deepEqual(extractRows('[{"a":1}]'), [{ a: 1 }]);
    assert.throws(() => extractRows("not json"), /不是 JSON|解析失败/);
  });
});

describe("backup-common snapshot compare", () => {
  it("一致时 pass；行数/收入/迁移任一不一致均 fail 并给出 metric", async () => {
    const expected = await snapshotFromDumpSql(miniDumpSql());
    assert.deepEqual(compareSnapshots(expected, expected), { pass: true, mismatches: [] });

    const actual = await snapshotFromDumpSql(miniDumpSql());
    actual.tables.conversions = 4;
    actual.revenue.approvedCount = 3;
    actual.revenue.approvedRevenue = 30.5;
    actual.revenue.byStatus.approved.count = 3;
    actual.migrations.names = ["0000_init.sql"];
    actual.migrations.count = 1;
    actual.migrations.latest = "0000_init.sql";
    const result = compareSnapshots(expected, actual);
    assert.equal(result.pass, false);
    const metrics = result.mismatches.map((m) => m.metric);
    assert.ok(metrics.includes("table.conversions"));
    assert.ok(metrics.includes("revenue.approvedRevenue"));
    assert.ok(metrics.includes("revenue.approvedCount"));
    assert.ok(metrics.includes("revenue.status.approved.count"));
    assert.ok(metrics.includes("migrations"));
  });

  it("浮点收入按分四舍五入后比较（0.1+0.2 不误报）", () => {
    const base = buildSnapshotFromRows({
      countRows: [{ tbl: "conversions", n: 2 }],
      revenueRows: [{ status: "approved", count: 2, revenue: 0.1 + 0.2 }],
      migrationRows: [{ name: "m" }],
    });
    const other = buildSnapshotFromRows({
      countRows: [{ tbl: "conversions", n: 2 }],
      revenueRows: [{ status: "approved", count: 2, revenue: 0.3 }],
      migrationRows: [{ name: "m" }],
    });
    assert.equal(base.revenue.byStatus.approved.revenue, 0.3);
    assert.equal(compareSnapshots(base, other).pass, true);
  });
});

describe("backup-common scratch guard & config", () => {
  const prod = { name: PROD_NAME, id: PROD_ID };

  it("validateScratchTarget：只接受 keitaro-restore-drill- 前缀且与生产库名称/id 均不同", () => {
    const ok = validateScratchTarget({ scratchDbName: SCRATCH_NAME, scratchDbId: SCRATCH_ID, prod });
    assert.deepEqual(ok, { name: SCRATCH_NAME, id: SCRATCH_ID });
    assert.throws(
      () => validateScratchTarget({ scratchDbName: PROD_NAME, scratchDbId: SCRATCH_ID, prod }),
      /keitaro-restore-drill-/,
    );
    assert.throws(
      () => validateScratchTarget({ scratchDbName: "keitaro-restore-drill-x", scratchDbId: PROD_ID, prod }),
      /与生产库相同/,
    );
    assert.throws(
      () => validateScratchTarget({ scratchDbName: PROD_NAME, scratchDbId: PROD_ID, prod }),
      BackupConfigError,
    );
    assert.throws(
      () => validateScratchTarget({ scratchDbName: SCRATCH_NAME, scratchDbId: "nope", prod }),
      /scratch-db-id/,
    );
    assert.throws(() => validateScratchTarget({ scratchDbName: "", scratchDbId: SCRATCH_ID, prod }), /scratch-db/);
  });

  it("writeScratchConfig 只写 SCRATCH 绑定并拒绝生产目标", () => {
    const dir = mkdtempSync(join(tmpdir(), "scratch-config-"));
    try {
      const path = writeScratchConfig({ dir, scratchDbName: SCRATCH_NAME, scratchDbId: SCRATCH_ID, prod });
      const config = JSON.parse(readFileSync(path, "utf8"));
      assert.equal(config.d1_databases[0].binding, "SCRATCH_DB");
      assert.equal(config.d1_databases[0].database_name, SCRATCH_NAME);
      assert.equal(config.d1_databases[0].database_id, SCRATCH_ID);
      assert.notEqual(config.d1_databases[0].database_id, PROD_ID);
      assert.throws(
        () => writeScratchConfig({ dir, scratchDbName: PROD_NAME, scratchDbId: PROD_ID, prod }),
        BackupConfigError,
      );
      mkdirSync(join(dir, "sub"), { recursive: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("相对路径导入健康（resolve 与 node:path 正常）", () => {
    assert.ok(resolve("a", "b").endsWith(join("a", "b")));
  });
});

describe("backup-common wrangler transient retry (CI-B6)", () => {
  it("isTransientWranglerError 区分瞬态超时/5xx 与 403/权限错误", () => {
    assert.equal(isTransientWranglerError(124, "timed out after 900000ms"), true);
    assert.equal(isTransientWranglerError(1, "HTTP 503 Service Temporarily Unavailable"), true);
    assert.equal(isTransientWranglerError(1, "fetch failed: ECONNRESET"), true);
    assert.equal(isTransientWranglerError(1, "403 Forbidden: permission denied"), false);
    assert.equal(isTransientWranglerError(1, "10004 bucket already exists"), false);
  });

  it("makeWranglerRunner 对瞬态故障指数退避重试，非瞬态错误立即失败", async () => {
    let calls = 0;
    const delays = [];
    const logs = [];
    const run = makeWranglerRunner({
      env: { CLOUDFLARE_API_TOKEN: "secret-token-value-1234" },
      maxRetries: 2,
      retryBaseDelayMs: 100,
      sleep: async (ms) => delays.push(ms),
      log: (msg) => logs.push(msg),
      exec: async () => {
        calls += 1;
        if (calls === 1) return { status: 1, stdout: "", stderr: "502 Bad Gateway" };
        return { status: 0, stdout: "ok", stderr: "" };
      },
    });
    const okRes = await run(["d1", "export", "db"], { label: "d1 export" });
    assert.equal(okRes.status, 0);
    assert.equal(calls, 2);
    assert.deepEqual(delays, [100]);
    assert.equal(logs.length, 1);

    let authCalls = 0;
    const authRun = makeWranglerRunner({
      env: { CLOUDFLARE_API_TOKEN: "secret-token-value-1234" },
      maxRetries: 2,
      sleep: async () => {},
      exec: async () => {
        authCalls += 1;
        return { status: 1, stdout: "", stderr: "403 Forbidden token=secret-token-value-1234" };
      },
    });
    await assert.rejects(
      () => authRun(["r2", "object", "put", "x"]),
      (err) => {
        assert.match(err.message, /attempts 1/);
        assert.ok(!err.message.includes("secret-token-value-1234"));
        return true;
      },
    );
    assert.equal(authCalls, 1);
  });
});
