import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { recoveryFixture, businessFixture } from "./local-reader-floor-recovery.fixtures.mjs";
import { APPROVED_FLOOR as floor } from "./local-reader-floor-recovery.mjs";
import { runReaderFloorStage } from "./reader-floor-stage.mjs";

const base = "http://127.0.0.1:8815";
const config = {
  name: floor.workerName,
  d1_databases: [{ binding: "DB", database_id: "3f392432-adad-40b5-8203-d2ee2c8e7c0b" }],
  kv_namespaces: [{ binding: "IP_DB_CACHE", id: "1".repeat(32) }],
  analytics_engine_datasets: [{ binding: "CLICK_AE", dataset: "keitaro_click_events" }],
  analytics: { binding: "ANALYTICS_SQL" },
};
const remoteConfig = () => ({
  ...config,
  vars: { ENVIRONMENT: "prod" },
  d1_databases: config.d1_databases.map((b) => ({ ...b, remote: true })),
  kv_namespaces: config.kv_namespaces.map((b) => ({ ...b, remote: true })),
  analytics_engine_datasets: config.analytics_engine_datasets.map((b) => ({ ...b, remote: true })),
  analytics: { ...config.analytics, remote: true },
});

function fixture(t) {
  const f = recoveryFixture(t);
  const business = businessFixture(f.context, f.gitRead);
  const root = dirname(f.common);
  const installedRoot = join(root, "installed-fixture");
  const report = join(f.businessDirectory, "report.json");
  const generated = join(root, ".wrangler.dev-remote.jsonc");
  const credentialsFile = join(root, "test-credentials.env");
  const routes = [];
  let starts = 0;
  let closes = 0;
  const artifact = f.original.records["do-lifecycle-artifact.json"];
  const artifactFile = join(installedRoot, "dist", artifact.deployConfigPath);
  f.write(artifactFile, readFileSync(join(f.artifactDirectory, artifact.deployConfigPath)));
  f.write(report, business.seal());
  for (const file of business.report.files)
    f.write(join(f.businessDirectory, file.path), business.readObservationBytes(file.path));
  f.write(credentialsFile, "ADMIN_USERNAME=test-user\nADMIN_PASSWORD=test-pass\n");
  const checks = business.report.observations;
  const rows = (path) => business.observations[path].response.body.rows;
  const schema = f.original.records["verification.json"].evidence.snapshot.health.db;
  const state = {
    candidate: { head: f.context.tool.sha, tree: f.context.tool.tree, clean: true },
    installed: { head: floor.sha, tree: floor.tree, clean: true },
    generated: remoteConfig(),
    health: { status: "ok", environment: "prod", db: schema },
    clickRows: {
      [checks.fixture.campaignId]: rows(checks.clickQuery.file),
      [checks.landing.campaignId]: rows(checks.landing.clickQueryFile),
    },
    conversionRows: [...rows(checks.conversionQuery.file), ...rows(checks.landing.conversionQueryFile)],
  };
  // The shared recovery fixture uses the same campaign for direct and Landing clicks.
  state.clickRows[checks.fixture.campaignId] = [
    ...rows(checks.clickQuery.file),
    ...rows(checks.landing.clickQueryFile),
  ];
  const io = {
    inspect: (path) => (path === root ? state.candidate : state.installed),
    gitRead: (args) => (args[1]?.endsWith(":wrangler.jsonc") ? JSON.stringify(config) : f.gitRead(args)),
    start: async ({ host, port }) => {
      assert.equal(host, "127.0.0.1");
      assert.equal(port, 8815);
      starts++;
      f.write(generated, JSON.stringify(state.generated));
      return {
        address: { address: host, port },
        close: async () => {
          closes++;
        },
      };
    },
    fetchImpl: async (url, options) => {
      assert.equal(url.origin, base);
      assert.equal(options.redirect, "error");
      routes.push([options.method, url.pathname, options.headers?.authorization]);
      if (url.pathname === "/api/health") return Response.json(state.health, { status: state.healthStatus ?? 200 });
      if (url.pathname === "/api/admin/auth/login") {
        assert.deepEqual(JSON.parse(options.body), { username: "test-user", password: "test-pass" });
        return Response.json({ ok: true, token: "test-session-token" }, { status: state.loginStatus ?? 200 });
      }
      assert.equal(options.headers.authorization, "Bearer test-session-token");
      const queried =
        url.pathname === "/api/admin/clicks"
          ? state.clickRows[url.searchParams.get("campaign_id")]
          : state.conversionRows.filter((r) => r.conversionId === url.searchParams.get("conversion_id"));
      return Response.json({ ok: true, rows: queried }, { status: state.queryStatus ?? 200 });
    },
  };
  return {
    ...f,
    artifactFile,
    io,
    state,
    routes,
    business,
    starts: () => starts,
    closes: () => closes,
    options: {
      root,
      base,
      head: state.candidate.head,
      tree: state.candidate.tree,
      common: f.common,
      installedRoot,
      report,
      credentialsFile,
    },
  };
}

test("stage validates original bytes and rereads the same installed click and conversion rows through owned loopback", async (t) => {
  const f = fixture(t);
  const result = await runReaderFloorStage(f.options, f.io);
  assert.equal(result.base, base);
  assert.equal(result.sourceTree, f.options.tree);
  assert.equal(result.environment, "remote");
  assert.equal(result.remoteBindings, true);
  assert.equal(result.mocked, false);
  assert.deepEqual(
    result.checks.map(({ name, status }) => [name, status]),
    [
      ["installed-artifact-and-business-evidence", 0],
      ["candidate-loopback-production-bindings", 0],
      ["installed-click-and-conversion-readback", 0],
    ],
  );
  assert.equal(f.routes.filter(([method]) => method === "POST").length, 1);
  assert.deepEqual(f.routes[1].slice(0, 2), ["POST", "/api/admin/auth/login"]);
  assert.equal(f.routes.filter(([, path]) => path === "/api/admin/conversions").length, 2);
  assert.equal(f.starts(), 1);
  assert.equal(f.closes(), 1);
  assert.doesNotMatch(JSON.stringify(result), /test-user|test-pass|test-session-token/);
});

test("rejects invalid source, installed artifact, and raw observation before starting Vite", async (t) => {
  for (const fault of ["candidate", "installed", "artifact", "raw", "origin"]) {
    const f = fixture(t);
    if (fault === "candidate") f.state.candidate.clean = false;
    if (fault === "installed") f.state.installed.head = "f".repeat(40);
    if (fault === "artifact") {
      writeFileSync(f.artifactFile, "{}");
    }
    if (fault === "raw") writeFileSync(join(f.businessDirectory, "postback.json"), "{}");
    if (fault === "origin") f.options.base = "https://example.com:8815";
    await assert.rejects(runReaderFloorStage(f.options, f.io));
    assert.equal(f.starts(), 0);
    assert.deepEqual(f.routes, []);
  }
});

test("rejects local, redirected or changed resources and closes Vite before login", async (t) => {
  for (const fault of [
    "local-D1",
    "changed-KV",
    "changed-AE",
    "named-analytics",
    "health-degraded",
    "health-redirect",
    "wrong-schema",
  ]) {
    const f = fixture(t);
    if (fault === "local-D1") f.state.generated.d1_databases[0].remote = false;
    if (fault === "changed-KV") f.state.generated.kv_namespaces[0].id = "2".repeat(32);
    if (fault === "changed-AE") f.state.generated.analytics_engine_datasets[0].dataset = "different";
    if (fault === "named-analytics") f.state.generated.analytics.binding = "OTHER_AE";
    if (fault === "health-degraded") f.state.health = { status: "degraded", environment: "prod", db: "unreachable" };
    if (fault === "health-redirect") f.state.healthStatus = 302;
    if (fault === "wrong-schema") f.state.health.db = "9.99.0";
    await assert.rejects(runReaderFloorStage(f.options, f.io));
    assert.equal(f.closes(), 1);
    assert.ok(!f.routes.some(([method]) => method === "POST"));
  }
});

test("rejects login and query failures, mismatched attribution or worker version, and source changes during queries", async (t) => {
  for (const fault of ["login", "query", "conversion", "version", "changed-source"]) {
    const f = fixture(t);
    if (fault === "login") f.state.loginStatus = 401;
    if (fault === "query") f.state.queryStatus = 502;
    if (fault === "conversion") f.state.conversionRows[0].offerId = "999";
    if (fault === "version") f.state.clickRows["43"][0].context.workerVersion = "wrong-version";
    if (fault === "changed-source") {
      const fetchImpl = f.io.fetchImpl;
      f.io.fetchImpl = (...args) => {
        if (args[0].pathname === "/api/admin/clicks") f.state.candidate.clean = false;
        return fetchImpl(...args);
      };
    }
    await assert.rejects(runReaderFloorStage(f.options, f.io));
    assert.equal(f.closes(), 1);
  }
});

test("sanitizes rejected transport and malformed JSON from the owned server", async (t) => {
  for (const [fetchImpl, expected] of [
    [
      async () => {
        throw Error("sensitive transport details");
      },
      "reader_stage_loopback_transport",
    ],
    [async () => new Response("<html>sensitive response body</html>"), "reader_stage_loopback_json"],
  ]) {
    const f = fixture(t);
    f.io.fetchImpl = fetchImpl;
    await assert.rejects(runReaderFloorStage(f.options, f.io), { message: expected });
    assert.equal(f.closes(), 1);
  }
});

test("CLI fails closed without the stage runner source identity and produces no evidence file", (t) => {
  const f = fixture(t);
  const evidence = join(f.businessDirectory, "stage-result.json");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^LOCAL_STAGE_/i.test(key)));
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("./reader-floor-stage.mjs", import.meta.url))], {
    env: { ...env, LOCAL_STAGE_EVIDENCE_FILE: evidence },
    encoding: "utf8",
    timeout: 10_000,
    windowsHide: true,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /\[reader-floor-stage\] FAIL: reader_stage_required_environment/);
  assert.equal(existsSync(evidence), false);
});

test("CLI exits only after completed verification and cleanup despite retained runtime handles", () => {
  const moduleUrl = new URL("./reader-floor-stage.mjs", import.meta.url).href;
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import * as stage from ${JSON.stringify(moduleUrl)};
       setInterval(() => {}, 1000);
       await stage.runReaderFloorStageCli(async () => {
         await new Promise(resolve => setTimeout(resolve, 30));
         process.stdout.write('verification-and-cleanup-complete');
       });`,
    ],
    { encoding: "utf8", timeout: 5000, windowsHide: true },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "verification-and-cleanup-complete");
});

test("CLI exits unsuccessfully and sanitizes verification or cleanup failure despite retained handles", () => {
  const moduleUrl = new URL("./reader-floor-stage.mjs", import.meta.url).href;
  for (const message of ["reader_stage_health", "private-token-in-cleanup-error"]) {
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import * as stage from ${JSON.stringify(moduleUrl)};
         setInterval(() => {}, 1000);
         await stage.runReaderFloorStageCli(async () => { throw Error(${JSON.stringify(message)}); });`,
      ],
      { encoding: "utf8", timeout: 5000, windowsHide: true },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /\[reader-floor-stage\] FAIL: (reader_stage_health|verification unavailable)/);
    assert.doesNotMatch(result.stderr, /private-token/);
  }
});
