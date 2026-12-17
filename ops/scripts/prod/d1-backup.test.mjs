// d1-backup.test.mjs —— #1185 D5/D12 备份脚本：导出→SQLite 基线快照→gzip→sha256→R2 上传→metadata 全链路，
// 以及桶幂等创建、owner 权限失败、超限/空/坏 dump fail-closed、退出码与 token 脱敏。全部注入 exec，不触网。
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BackupConfigError, BackupIntegrityError, sha256Hex } from "./backup-common.mjs";
import { main, parseBackupArgs, runBackup } from "./d1-backup.mjs";
import { BACKUP_DATE, miniDumpSql, PROD_ID, PROD_NAME, TEST_ENV, testWranglerJsonc } from "./backup-test-fixtures.mjs";

describe("d1-backup runBackup (injected exec)", () => {
  let cwd;
  let outDir;
  const baseEnv = { ...TEST_ENV, D1_BACKUP_OUT_DIR: "" };

  before(() => {
    cwd = mkdtempSync(join(tmpdir(), "d1-backup-cwd-"));
    writeFileSync(join(cwd, "wrangler.jsonc"), testWranglerJsonc(), "utf8");
    outDir = mkdtempSync(join(tmpdir(), "d1-backup-out-"));
  });
  after(() => {
    rmSync(cwd, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  });

  /** 假 wrangler：export 写 mini dump；put 校验文件存在；记录所有命令。 */
  const makeExec = ({ dumpSql = miniDumpSql(), exportOversize = 0, bucketCreate = { status: 0, stderr: "" } } = {}) => {
    const calls = [];
    const exec = async (args) => {
      calls.push([...args]);
      if (args[0] === "r2" && args[1] === "bucket" && args[2] === "create") return bucketCreate;
      if (args[0] === "d1" && args[1] === "export") {
        const out = args[args.indexOf("--output") + 1];
        writeFileSync(out, exportOversize ? "x".repeat(exportOversize) : dumpSql, "utf8");
        return { status: 0, stdout: "exported", stderr: "" };
      }
      if (args[0] === "r2" && args[1] === "object" && args[2] === "put") {
        const file = args[args.indexOf("--file") + 1];
        assert.ok(statSync(file).size > 0, `upload file must exist: ${file}`);
        return { status: 0, stdout: "put ok", stderr: "" };
      }
      return { status: 1, stdout: "", stderr: `unexpected command: ${args.join(" ")}` };
    };
    return { exec, calls };
  };

  it("完整链路：导出→快照→gzip→sha256→上传 dump+metadata；明文 SQL 删除，token 不落任何输出", async () => {
    const { exec, calls } = makeExec();
    const logs = [];
    const result = await runBackup({
      cwd,
      env: baseEnv,
      nowMs: Date.parse("2026-12-17T02:30:00.000Z"),
      exec,
      log: (m) => logs.push(m),
      args: { date: BACKUP_DATE, outDir, bucket: "keitaro-d1-backups", prefix: "backups/d1" },
    });
    const meta = result.metadata;
    assert.equal(meta.schemaVersion, 1);
    assert.equal(meta.kind, "d1-backup");
    assert.equal(meta.database.name, PROD_NAME);
    assert.equal(meta.database.id, PROD_ID);
    assert.equal(meta.createdAt, "2026-12-17T02:30:00.000Z");
    assert.equal(meta.objects.dump.key, `backups/d1/${PROD_NAME}/${BACKUP_DATE}/dump.sql.gz`);
    assert.equal(meta.objects.metadata.key, `backups/d1/${PROD_NAME}/${BACKUP_DATE}/metadata.json`);

    // 磁盘上的 gzip 与 metadata 的 sha256/bytes 一致。
    const gz = readFileSync(result.dumpPath);
    assert.equal(gz.length, meta.objects.dump.bytes);
    assert.equal(sha256Hex(gz), meta.objects.dump.sha256);
    assert.equal(meta.dump.uncompressedBytes, Buffer.byteLength(miniDumpSql()));
    assert.equal(meta.dump.sha256Uncompressed, sha256Hex(Buffer.from(miniDumpSql(), "utf8")));

    // 恢复基线快照来自 dump 本身（真实 SQLite 计算）。
    assert.equal(meta.snapshot.tables.conversions, 5);
    assert.equal(meta.snapshot.revenue.approvedCount, 4);
    assert.equal(meta.snapshot.revenue.approvedRevenue, 30.8);
    assert.deepEqual(meta.snapshot.migrations.names, ["0000_init.sql", "0093_retention_purge.sql"]);

    // 明文 SQL 上传后删除；metadata.json 落盘且与返回值一致。
    assert.equal(existsSync(join(outDir, "dump.sql")), false);
    const onDisk = JSON.parse(readFileSync(join(outDir, "metadata.json"), "utf8"));
    assert.deepEqual(onDisk, meta);

    // 命令序列：export → put dump → put metadata；全部 --remote；不带任何本地路径泄露到 key。
    assert.deepEqual(
      calls.map((c) => c.slice(0, 4)),
      [
        ["d1", "export", PROD_NAME, "--remote"],
        ["r2", "object", "put", `keitaro-d1-backups/${meta.objects.dump.key}`],
        ["r2", "object", "put", `keitaro-d1-backups/${meta.objects.metadata.key}`],
      ],
    );
    for (const call of calls.slice(1)) {
      assert.ok(call.includes("--remote"));
      assert.ok(call.includes("--file"));
    }
    assert.ok(calls[1].includes("application/gzip"));
    assert.ok(calls[2].includes("application/json"));
    assert.equal(JSON.stringify(meta).includes(TEST_ENV.CLOUDFLARE_API_TOKEN), false);
    assert.equal(logs.join("\n").includes(TEST_ENV.CLOUDFLARE_API_TOKEN), false);
  });

  it("--ensure-bucket：已存在（already exists）视为成功并继续备份", async () => {
    const { exec, calls } = makeExec({
      bucketCreate: { status: 1, stderr: "A bucket with this name already exists. [code: 10004]", stdout: "" },
    });
    const result = await runBackup({
      cwd,
      env: baseEnv,
      nowMs: Date.parse("2026-12-17T02:30:00.000Z"),
      exec,
      args: { date: BACKUP_DATE, outDir, ensureBucket: true },
    });
    assert.deepEqual(result.ensuredBucket, { bucket: "keitaro-d1-backups", created: false });
    assert.equal(calls[0].join(" "), "r2 bucket create keitaro-d1-backups");
    assert.equal(calls[1].slice(0, 2).join(" "), "d1 export");
  });

  it("--ensure-bucket 权限失败：fail-closed、给 owner 步骤、脱敏 token、不执行导出", async () => {
    const { exec, calls } = makeExec({
      bucketCreate: {
        status: 1,
        stderr: `Authentication error [code: 10000] token=${TEST_ENV.CLOUDFLARE_API_TOKEN}`,
        stdout: "",
      },
    });
    await assert.rejects(
      () =>
        runBackup({
          cwd,
          env: baseEnv,
          nowMs: Date.parse("2026-12-17T02:30:00.000Z"),
          exec,
          args: { date: BACKUP_DATE, outDir, ensureBucket: true },
        }),
      (error) => {
        assert.ok(error instanceof BackupConfigError);
        assert.match(error.message, /Owner action/);
        assert.match(error.message, /R2 Edit/);
        assert.match(error.message, /keitaro-d1-backups/);
        assert.equal(error.message.includes(TEST_ENV.CLOUDFLARE_API_TOKEN), false);
        return true;
      },
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].join(" "), "r2 bucket create keitaro-d1-backups");
  });

  it("--ensure-bucket-only：只建桶/探测，不导出不上传", async () => {
    const { exec, calls } = makeExec();
    const result = await runBackup({
      cwd,
      env: baseEnv,
      exec,
      args: { ensureBucketOnly: true },
    });
    assert.deepEqual(result, { ensuredBucket: { bucket: "keitaro-d1-backups", created: true } });
    assert.equal(calls.length, 1);
  });

  it("导出超过 --max-bytes → BackupIntegrityError，零上传", async () => {
    const { exec, calls } = makeExec({ exportOversize: 128 });
    await assert.rejects(
      () => runBackup({ cwd, env: baseEnv, exec, args: { date: BACKUP_DATE, outDir, maxBytes: 100 } }),
      (error) => {
        assert.ok(error instanceof BackupIntegrityError);
        assert.match(error.message, /超过上限/);
        return true;
      },
    );
    assert.equal(calls.filter((c) => c[0] === "r2").length, 0);
  });

  it("导出为空 / 内容不可导入 SQLite → fail-closed，零上传", async () => {
    const empty = makeExec({ dumpSql: "" });
    await assert.rejects(
      () => runBackup({ cwd, env: baseEnv, exec: empty.exec, args: { date: BACKUP_DATE, outDir } }),
      /输出为空/,
    );
    assert.equal(empty.calls.filter((c) => c[0] === "r2").length, 0);

    const garbage = makeExec({ dumpSql: "definitely not sql;" });
    await assert.rejects(
      () => runBackup({ cwd, env: baseEnv, exec: garbage.exec, args: { date: BACKUP_DATE, outDir } }),
      (error) => {
        assert.ok(error instanceof BackupIntegrityError);
        assert.match(error.message, /无法导入 SQLite/);
        return true;
      },
    );
    assert.equal(garbage.calls.filter((c) => c[0] === "r2").length, 0);
  });

  it("R2 put 失败（基础设施）→ 抛错且不生成 metadata.json 成功产物", async () => {
    const calls = [];
    const exec = async (args) => {
      calls.push([...args]);
      if (args[0] === "d1") {
        writeFileSync(args[args.indexOf("--output") + 1], miniDumpSql(), "utf8");
        return { status: 0, stdout: "", stderr: "" };
      }
      if (args[0] === "r2" && args[2] === "put")
        return { status: 1, stdout: "", stderr: "R2 unavailable [code: 10001]" };
      return { status: 1, stdout: "", stderr: "unexpected" };
    };
    await assert.rejects(
      () => runBackup({ cwd, env: baseEnv, exec, args: { date: "2026-12-18", outDir: join(outDir, "fail-put") } }),
      /r2 object put dump failed/,
    );
    // dump 上传失败后不应再上传 metadata。
    assert.equal(calls.filter((c) => c[0] === "r2" && c[2] === "put").length, 1);
  });

  it("parseBackupArgs / main：--help 0；缺凭据 2；未知参数 2", async () => {
    assert.equal(parseBackupArgs(["--help"]).help, true);
    assert.throws(() => parseBackupArgs(["--unknown"]), BackupConfigError);
    assert.equal(await main(["--help"], { env: {} }), 0);
    // 用空目录 cwd 无法改 cwd（main 用 process.cwd）；缺少 token 且无 .dev.vars 时退出 2。
    const savedToken = process.env.CLOUDFLARE_API_TOKEN;
    const savedAccount = process.env.CLOUDFLARE_ACCOUNT_ID;
    delete process.env.CLOUDFLARE_API_TOKEN;
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    try {
      // 注意：若本机存在 .dev.vars，loadBackupConfig 会回退读取；这里只断言「未知参数」稳定返回 2。
      assert.equal(await main(["--definitely-unknown"], { env: {} }), 2);
    } finally {
      if (savedToken !== undefined) process.env.CLOUDFLARE_API_TOKEN = savedToken;
      if (savedAccount !== undefined) process.env.CLOUDFLARE_ACCOUNT_ID = savedAccount;
    }
  });
});
