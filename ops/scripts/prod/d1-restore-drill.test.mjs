// d1-restore-drill.test.mjs —— #1185 D5/D12 恢复演练：R2 对象→sha256 校验→SCRATCH 导入→
// migrations/行数/收入比对；fail-closed（篡改、缺迁移表、错库 metadata）、SCRATCH 守卫与清理/保留行为。
// 用真实 SQLite 内存库承载导入与查询（不触网、不碰任何远端 D1）。
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BackupConfigError, BackupIntegrityError } from "./backup-common.mjs";
import { decideExitCode, main, parseRestoreArgs, runRestoreDrill } from "./d1-restore-drill.mjs";
import {
  BACKUP_DATE,
  buildBackupArtifacts,
  PROD_ID,
  PROD_NAME,
  SCRATCH_ID,
  SCRATCH_NAME,
  TEST_ENV,
  testWranglerJsonc,
} from "./backup-test-fixtures.mjs";

describe("d1-restore-drill (injected hooks, real SQLite scratch)", () => {
  let cwd;
  const artifacts = {};
  const dbs = [];

  before(async () => {
    cwd = mkdtempSync(join(tmpdir(), "d1-restore-cwd-"));
    writeFileSync(join(cwd, "wrangler.jsonc"), testWranglerJsonc(), "utf8");
    artifacts.default = await buildBackupArtifacts();
  });
  after(() => {
    for (const db of dbs) {
      try {
        db.close();
      } catch {
        /* already closed */
      }
    }
    rmSync(cwd, { recursive: true, force: true });
  });

  const writeFixture = (workRoot, { metadata, gz, keys }) => {
    const fixtureDir = join(workRoot, "r2");
    for (const [key, data] of [
      [keys.metadataKey, Buffer.from(JSON.stringify(metadata))],
      [keys.dumpKey, gz],
    ]) {
      const dest = join(fixtureDir, key);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, data);
    }
    return fixtureDir;
  };

  const makeHooks = ({ fixtureDir, mutateSql = null, failMigrations = false }) => {
    const state = { importCalls: 0, fetchKeys: [], config: null, db: null };
    const hooks = {
      fetchObject: async (key, dest) => {
        state.fetchKeys.push(key);
        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(join(fixtureDir, key), dest);
      },
      importDump: async ({ sqlPath, configPath }) => {
        state.importCalls += 1;
        state.config = JSON.parse(readFileSync(configPath, "utf8"));
        const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
        db.exec(readFileSync(sqlPath, "utf8"));
        if (mutateSql) db.exec(mutateSql);
        state.db = db;
        dbs.push(db);
      },
      queryScratch: async (sql) => {
        if (failMigrations && sql.includes("d1_migrations")) throw new Error("no such table: d1_migrations");
        return state.db.prepare(sql).all();
      },
    };
    return { hooks, state };
  };

  const baseArgv = (workDir, extra = []) => [
    "--date",
    BACKUP_DATE,
    "--scratch-db",
    SCRATCH_NAME,
    "--scratch-db-id",
    SCRATCH_ID,
    "--work-dir",
    workDir,
    ...extra,
  ];

  it("通过：校验 sha256 → 导入 SCRATCH → migrations/行数/收入与 dump 基线完全一致；清理临时明文", async () => {
    const root = mkdtempSync(join(tmpdir(), "d1-restore-pass-"));
    const workDir = join(root, "work");
    const fixtureDir = writeFixture(root, artifacts.default);
    const { hooks, state } = makeHooks({ fixtureDir });
    try {
      const report = await runRestoreDrill({
        cwd,
        env: TEST_ENV,
        nowMs: Date.parse("2026-12-17T03:00:00.000Z"),
        argv: baseArgv(workDir),
        hooks,
      });
      assert.equal(report.kind, "d1-restore-drill");
      assert.equal(report.pass, true);
      assert.equal(report.ok, true);
      assert.equal(decideExitCode(report), 0);
      assert.deepEqual(report.mismatches, []);
      assert.deepEqual(state.fetchKeys, [artifacts.default.keys.metadataKey, artifacts.default.keys.dumpKey]);
      assert.equal(state.importCalls, 1);
      assert.equal(report.integrity.sha256Verified, true);
      assert.equal(report.integrity.sha256, artifacts.default.metadata.objects.dump.sha256);
      assert.equal(report.integrity.bytes, artifacts.default.metadata.objects.dump.bytes);
      assert.equal(report.migrations.pass, true);
      assert.equal(report.migrations.actual.count, 2);
      assert.equal(report.migrations.actual.latest, "0093_retention_purge.sql");
      assert.equal(report.rowCounts.pass, true);
      assert.equal(report.rowCounts.actual.conversions, 5);
      assert.equal(report.revenue.pass, true);
      assert.equal(report.revenue.actual.approvedCount, 4);
      assert.equal(report.revenue.actual.approvedRevenue, 30.8);
      assert.equal(report.revenue.actual.byStatus.rejected.revenue, 5);
      assert.deepEqual(report.scratch, { name: SCRATCH_NAME, id: SCRATCH_ID });

      // 导入临时配置只绑定 SCRATCH 库（绝不等于生产库 id/name）。
      assert.equal(state.config.d1_databases.length, 1);
      assert.equal(state.config.d1_databases[0].binding, "SCRATCH_DB");
      assert.equal(state.config.d1_databases[0].database_id, SCRATCH_ID);
      assert.equal(state.config.d1_databases[0].database_name, SCRATCH_NAME);
      assert.notEqual(state.config.d1_databases[0].database_id, PROD_ID);
      assert.notEqual(state.config.d1_databases[0].database_name, PROD_NAME);

      // 报告落盘；临时明文 SQL / gz / scratch config 清理；metadata 保留供排障。
      const onDisk = JSON.parse(readFileSync(join(workDir, "restore-drill-report.json"), "utf8"));
      assert.deepEqual(onDisk, report);
      assert.equal(existsSync(join(workDir, "dump.sql")), false);
      assert.equal(existsSync(join(workDir, "dump.sql.gz")), false);
      assert.equal(existsSync(join(workDir, "restore-drill.wrangler.jsonc")), false);
      assert.equal(existsSync(join(workDir, "metadata.json")), true);
      assert.equal(report.database.name, PROD_NAME);
      assert.equal(report.database.id, PROD_ID);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("--keep-artifacts：保留下载的 dump/SQL/scratch config 供排障", async () => {
    const root = mkdtempSync(join(tmpdir(), "d1-restore-keep-"));
    const workDir = join(root, "work");
    const fixtureDir = writeFixture(root, artifacts.default);
    const { hooks } = makeHooks({ fixtureDir });
    try {
      const report = await runRestoreDrill({
        cwd,
        env: TEST_ENV,
        argv: baseArgv(workDir, ["--keep-artifacts"]),
        hooks,
      });
      assert.equal(report.pass, true);
      assert.equal(existsSync(join(workDir, "dump.sql")), true);
      assert.equal(existsSync(join(workDir, "dump.sql.gz")), true);
      assert.equal(existsSync(join(workDir, "restore-drill.wrangler.jsonc")), true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("比对失败（fail-closed）：行数/收入被改动 → pass=false、exit 1、报告列出 metric", async () => {
    const root = mkdtempSync(join(tmpdir(), "d1-restore-mismatch-"));
    const workDir = join(root, "work");
    const fixtureDir = writeFixture(root, artifacts.default);
    const { hooks } = makeHooks({
      fixtureDir,
      mutateSql:
        "UPDATE conversions SET revenue = 999 WHERE conversion_id = 'cv-2'; DELETE FROM conversions WHERE conversion_id = 'cv-5';",
    });
    try {
      const report = await runRestoreDrill({
        cwd,
        env: TEST_ENV,
        argv: baseArgv(workDir),
        hooks,
      });
      assert.equal(report.pass, false);
      assert.equal(report.ok, false);
      assert.equal(decideExitCode(report), 1);
      const metrics = report.mismatches.map((m) => m.metric);
      assert.ok(metrics.includes("table.conversions"));
      assert.ok(metrics.includes("revenue.approvedCount"));
      assert.ok(metrics.includes("revenue.approvedRevenue"));
      assert.ok(metrics.includes("revenue.status.approved.count"));
      assert.ok(metrics.includes("revenue.status.approved.revenue"));
      // 迁移链与未涉及表仍通过。
      assert.equal(report.migrations.pass, true);
      assert.equal(report.rowCounts.pass, false);
      assert.equal(report.revenue.pass, false);
      assert.equal(JSON.parse(readFileSync(join(workDir, "restore-drill-report.json"), "utf8")).pass, false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("完整性失败：R2 对象被篡改 → sha256 不匹配，拒绝导入、不写报告、清理临时文件", async () => {
    const root = mkdtempSync(join(tmpdir(), "d1-restore-tamper-"));
    const workDir = join(root, "work");
    const fixtureDir = writeFixture(root, artifacts.default);
    // 篡改已上传的 gz 对象（metadata 不变）→ 恢复必须拒绝。
    const tampered = Buffer.from(artifacts.default.gz);
    tampered[tampered.length - 1] ^= 0xff;
    writeFileSync(join(fixtureDir, artifacts.default.keys.dumpKey), tampered);
    const { hooks, state } = makeHooks({ fixtureDir });
    try {
      await assert.rejects(
        () => runRestoreDrill({ cwd, env: TEST_ENV, argv: baseArgv(workDir), hooks }),
        (error) => {
          assert.ok(error instanceof BackupIntegrityError);
          assert.match(error.message, /sha256 不一致/);
          return true;
        },
      );
      assert.equal(state.importCalls, 0);
      assert.equal(existsSync(join(workDir, "restore-drill-report.json")), false);
      assert.equal(existsSync(join(workDir, "dump.sql.gz")), false);
      assert.equal(existsSync(join(workDir, "metadata.json")), true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("SCRATCH 守卫：生产库名/id、无前缀目标、非法 id 一律在触网前拒绝", async () => {
    const root = mkdtempSync(join(tmpdir(), "d1-restore-guard-"));
    const workDir = join(root, "work");
    const fixtureDir = writeFixture(root, artifacts.default);
    const cases = [
      ["--scratch-db", PROD_NAME, "--scratch-db-id", SCRATCH_ID],
      ["--scratch-db", SCRATCH_NAME, "--scratch-db-id", PROD_ID],
      ["--scratch-db", "my-scratch", "--scratch-db-id", SCRATCH_ID],
      ["--scratch-db", SCRATCH_NAME, "--scratch-db-id", "not-a-uuid"],
    ];
    try {
      for (const extra of cases) {
        const { hooks, state } = makeHooks({ fixtureDir });
        await assert.rejects(
          () =>
            runRestoreDrill({
              cwd,
              env: TEST_ENV,
              argv: ["--date", BACKUP_DATE, "--work-dir", workDir, ...extra],
              hooks,
            }),
          BackupConfigError,
        );
        assert.deepEqual(state.fetchKeys, [], `no object should be fetched for ${extra.join(" ")}`);
        assert.equal(state.importCalls, 0);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("metadata 守护：数据库 id 不匹配 / dump key 不匹配 → 拒绝演练", async () => {
    const root = mkdtempSync(join(tmpdir(), "d1-restore-meta-"));
    try {
      // 1) metadata 指向另一个 D1 id
      const other = await buildBackupArtifacts({ databaseId: "99999999-8888-4777-8666-555555555555" });
      const rootA = join(root, "a");
      const fixtureA = writeFixture(rootA, other);
      const { hooks: hooksA, state: stateA } = makeHooks({ fixtureDir: fixtureA });
      await assert.rejects(
        () => runRestoreDrill({ cwd, env: TEST_ENV, argv: baseArgv(join(rootA, "work")), hooks: hooksA }),
        /数据库 id 与当前 wrangler\.jsonc 生产库不一致/,
      );
      assert.equal(stateA.importCalls, 0);
      assert.equal(stateA.fetchKeys.length, 1);

      // 2) metadata.objects.dump.key 与请求日期不一致
      const rootB = join(root, "b");
      const metadata = JSON.parse(JSON.stringify(artifacts.default.metadata));
      metadata.objects.dump.key = `backups/d1/${PROD_NAME}/2026-12-16/dump.sql.gz`;
      const fixtureB = writeFixture(rootB, { ...artifacts.default, metadata });
      const { hooks: hooksB, state: stateB } = makeHooks({ fixtureDir: fixtureB });
      await assert.rejects(
        () => runRestoreDrill({ cwd, env: TEST_ENV, argv: baseArgv(join(rootB, "work")), hooks: hooksB }),
        /dump key 不匹配/,
      );
      assert.equal(stateB.importCalls, 0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("SCRATCH 缺 d1_migrations：迁移链校验 fail-closed（不因 0=0 而误过）", async () => {
    const root = mkdtempSync(join(tmpdir(), "d1-restore-nomig-"));
    const workDir = join(root, "work");
    const fixtureDir = writeFixture(root, artifacts.default);
    const { hooks, state } = makeHooks({ fixtureDir, failMigrations: true });
    try {
      const report = await runRestoreDrill({ cwd, env: TEST_ENV, argv: baseArgv(workDir), hooks });
      assert.equal(report.pass, false);
      assert.equal(decideExitCode(report), 1);
      assert.equal(report.migrations.pass, false);
      assert.equal(report.mismatches[0].metric, "migrations");
      assert.match(report.mismatches[0].detail, /d1_migrations/);
      assert.equal(report.rowCounts.pass, true);
      assert.equal(state.importCalls, 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("参数与退出码：缺 --date/未知参数报 BackupConfigError；decideExitCode 0/1/2", async () => {
    assert.throws(() => parseRestoreArgs([]), /--date/);
    assert.throws(() => parseRestoreArgs(["--nope"]), BackupConfigError);
    assert.equal(parseRestoreArgs(["--help"]).help, true);
    assert.equal(decideExitCode({ ok: true, pass: true }), 0);
    assert.equal(decideExitCode({ ok: false, pass: false }), 1);
    assert.equal(decideExitCode(null), 2);
    assert.equal(await main(["--help"], { env: {} }), 0);
    assert.equal(await main(["--date", "2026-12-17"], { env: {} }), 2);
  });
});
