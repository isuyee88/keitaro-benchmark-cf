import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { assertReadOnly, executeReadOnly, parseCfJson, resolveCfEntry, runDoctor } from "./cloudflare-doctor.mjs";

const databaseId = "3f392432-adad-40b5-8203-d2ee2c8e7c0b";
const accountId = "a".repeat(32);
const config = {
  d1_databases: [{ binding: "DB", database_name: "keitaro-benchmark-db", database_id: databaseId }],
  analytics_engine_datasets: [{ binding: "CLICK_AE", dataset: "keitaro_click_events" }],
  analytics: { binding: "ANALYTICS_SQL" },
};
const env = { CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_API_TOKEN: "test-secret-never-output" };
const d1 = JSON.stringify({ uuid: databaseId, name: "keitaro-benchmark-db" });
const ae = JSON.stringify({ meta: [{ name: "readable", type: "UInt8" }], data: [], rows: 0 });
const ok = (stdout) => ({ status: 0, stdout, stderr: "" });

test("requires the fixed SELECT 1 LIMIT 1 response rather than any row-shaped envelope", async () => {
  for (const response of [
    { meta: [{ name: "readable" }], data: [{}], rows: 1 },
    { meta: [{ name: "readable" }], data: [{ readable: 0 }], rows: 1 },
    { meta: [{ name: "readable" }], data: [{ readable: 1 }, { readable: 1 }], rows: 2 },
    { meta: [{ name: "readable" }, { name: "other" }], data: [], rows: 0 },
  ]) {
    const result = await runDoctor({
      config,
      env,
      cfEntry: "/tools/cf/bin/cf",
      run: async (args) => ok(args[0] === "d1" ? d1 : JSON.stringify(response)),
    });
    assert.equal(result.exitCode, 2);
    assert.equal(result.checks[1].code, "invalid_response");
  }
});

test("diagnoses the configured D1 and AE with bounded account-scoped read commands", async () => {
  const calls = [];
  const result = await runDoctor({
    config,
    env,
    cfEntry: "/tools/cf/bin/cf",
    timeoutMs: 1200,
    run: async (args, options) => {
      calls.push({ args, options });
      return ok(args[0] === "d1" ? d1 : ae);
    },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.schemaVersion, 1);
  assert.deepEqual(
    result.checks.map((check) => check.status),
    ["pass", "pass"],
  );
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].args, ["d1", "get", databaseId, "--fields", "uuid,name"]);
  assert.equal(calls[0].options.env.CLOUDFLARE_ACCOUNT_ID, accountId);
  assert.equal(calls[0].options.timeoutMs, 1200);
  assert.match(calls[1].args[4], /^SELECT /);
  assert.match(calls[1].args[4], /keitaro_click_events/);
});

test("rejects missing/invalid explicit account without running a command", async () => {
  for (const badEnv of [{}, { CLOUDFLARE_ACCOUNT_ID: "wrong-account" }]) {
    let called = false;
    const result = await runDoctor({
      config,
      env: badEnv,
      run: async () => {
        called = true;
      },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(called, false);
    assert.equal(result.checks[0].code, "invalid_account");
  }
});

test("rejects invalid binding targets and dataset injection before remote calls", async () => {
  for (const badConfig of [
    { ...config, d1_databases: [{ ...config.d1_databases[0], database_id: "invalid" }] },
    { ...config, d1_databases: [] },
    { ...config, analytics_engine_datasets: [{ binding: "CLICK_AE", dataset: "x; DROP TABLE x" }] },
  ]) {
    let called = false;
    const result = await runDoctor({
      config: badConfig,
      env,
      run: async () => {
        called = true;
      },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(called, false);
  }
});

test("wrong database identity never passes", async () => {
  for (const value of [
    { uuid: "b".repeat(36), name: "keitaro-benchmark-db" },
    { uuid: databaseId, name: "other-db" },
  ]) {
    const result = await runDoctor({
      config,
      env,
      run: async (args) => ok(args[0] === "d1" ? JSON.stringify(value) : ae),
    });
    assert.equal(result.exitCode, 1);
    assert.equal(result.checks[0].code, "target_mismatch");
  }
});

test("authentication errors, timeout, missing CLI and malformed results are environment failures", async () => {
  for (const response of [
    { status: 1, stderr: "Authentication error 10000 Bearer test-secret-never-output" },
    { status: null, error: { code: "ETIMEDOUT" }, stdout: "" },
    { status: null, error: { code: "ENOENT" }, stdout: "" },
    ok("not JSON"),
    ok(JSON.stringify({ success: false, errors: [{ message: "denied" }] })),
  ]) {
    const result = await runDoctor({ config, env, run: async () => response });
    assert.equal(result.exitCode, 2);
    assert.doesNotMatch(JSON.stringify(result), /test-secret-never-output|Bearer|denied/);
  }
});

test("thrown runner errors produce only safe structured diagnostics", async () => {
  const result = await runDoctor({
    config,
    env,
    run: async () => {
      throw new Error("token=test-secret-never-output");
    },
  });
  assert.equal(result.exitCode, 2);
  assert.equal(result.checks.length, 2);
  assert.doesNotMatch(JSON.stringify(result), /test-secret-never-output|token=/);
});

test("rejects writes, arbitrary SQL, extra flags and shell-looking identifiers", () => {
  for (const args of [
    ["d1", "delete", databaseId],
    ["d1", "get", databaseId, "--profile", "other"],
    ["d1", "get", `${databaseId};echo secret`],
    ["analytics_engine", "sql", "query", "--body", "DELETE FROM test"],
  ])
    assert.throws(() => assertReadOnly(args));
  assert.doesNotThrow(() => assertReadOnly(["d1", "get", databaseId, "--fields", "uuid,name"]));
});

test("JSON parsing is strict and accepts API envelopes only on success", () => {
  assert.deepEqual(parseCfJson(d1), JSON.parse(d1));
  assert.deepEqual(parseCfJson(JSON.stringify({ success: true, result: JSON.parse(d1) })), JSON.parse(d1));
  for (const raw of ["prefix\n" + d1, "", "{} garbage", JSON.stringify({ success: false, result: {} })]) {
    assert.throws(() => parseCfJson(raw));
  }
});

test("cf entry resolution supports explicit trusted paths and local installs", () => {
  assert.equal(
    resolveCfEntry({
      cwd: "/repo",
      env: { CF_CLI_PATH: "/tools/cf/bin/cf" },
      exists: (path) => path === "/tools/cf/bin/cf",
    }),
    "/tools/cf/bin/cf",
  );
  assert.equal(
    resolveCfEntry({
      cwd: "/repo",
      env: {},
      exists: (path) => path.replaceAll("\\", "/") === "/repo/node_modules/cf/bin/cf",
    }).replaceAll("\\", "/"),
    "/repo/node_modules/cf/bin/cf",
  );
  assert.equal(resolveCfEntry({ cwd: "/repo", env: {}, exists: () => false }), null);
});

test("runner uses direct Node execution with a bounded timeout and no shell", () => {
  const args = ["d1", "get", databaseId, "--fields", "uuid,name"];
  const result = executeReadOnly(args, {
    env,
    timeoutMs: 1500,
    cfEntry: "/tools/cf/bin/cf",
    spawn: (command, actualArgs, options) => {
      assert.equal(command, process.execPath);
      assert.deepEqual(actualArgs, ["/tools/cf/bin/cf", ...args]);
      assert.equal(options.shell, false);
      assert.equal(options.timeout, 1500);
      assert.equal(options.windowsHide, true);
      assert.equal(options.maxBuffer, 1024 * 1024);
      assert.equal(options.env.CI, "true");
      assert.equal(options.env.CLOUDFLARE_ACCOUNT_ID, accountId);
      return ok(d1);
    },
  });
  assert.equal(result.status, 0);
});

test("rejects invalid timeout and reports missing tools without prompting", async () => {
  for (const timeoutMs of [0, -1, 60_001, NaN, "1000"]) {
    const result = await runDoctor({ config, env, timeoutMs });
    assert.equal(result.exitCode, 1);
    assert.equal(result.checks[0].code, "invalid_timeout");
  }
  const result = await runDoctor({ config, env: { ...env, CF_CLI_PATH: "/does-not-exist/cf" } });
  assert.equal(result.exitCode, 2);
  assert.equal(result.checks[0].code, "cli_missing");
});

test("invalid AE shape never passes a connection check", async () => {
  for (const value of [{}, { meta: [], data: [], rows: 0 }, { meta: [{ name: "readable" }], data: [], rows: 1 }]) {
    const result = await runDoctor({
      config,
      env,
      run: async (args) => ok(args[0] === "d1" ? d1 : JSON.stringify(value)),
    });
    assert.equal(result.exitCode, 2);
    assert.equal(result.checks[1].code, "invalid_response");
  }
});

test("CLI returns only structured diagnostics for invalid usage and missing explicit account", () => {
  const script = fileURLToPath(new URL("./cloudflare-doctor.mjs", import.meta.url));
  for (const flags of [["--unsupported"], []]) {
    const result = spawnSync(process.execPath, [script, ...flags], {
      encoding: "utf8",
      // The missing-account case imports Wrangler before producing diagnostics.
      // Allow bounded process startup under the parallel ops suite; this is not a remote timeout.
      timeout: 45_000,
      env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: "" },
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.equal(result.status, 1);
    const report = JSON.parse(result.stdout);
    assert.equal(report.exitCode, 1);
    assert.equal(report.checks[0].code, flags.length ? "unsupported_arguments" : "invalid_account");
  }
});
