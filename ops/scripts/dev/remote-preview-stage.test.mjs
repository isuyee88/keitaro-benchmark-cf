import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import {
  BOT_PREVIEW_CHECK,
  buildPreviewConfig,
  verifyPreviewScope,
  validPreviewEvidence,
  previewHealthMatches,
  verifyPreviewReleaseArchive,
  verifyInstalledResources,
  readPreviewHealth,
} from "./remote-preview-stage.mjs";

test("preview health reconnects once after a reset and still rejects unavailable or invalid responses", async () => {
  for (const scenario of ["reset-once", "reset-always", "http-error", "invalid-json", "wrong-schema"]) {
    let requests = 0;
    const server = createServer((request, response) => {
      requests++;
      if (scenario === "reset-always" || (scenario === "reset-once" && requests === 1)) {
        request.socket.resetAndDestroy();
        return;
      }
      response.statusCode = scenario === "http-error" ? 503 : 200;
      response.end(
        scenario === "invalid-json"
          ? "{"
          : JSON.stringify({
              environment: "prod",
              status: "ok",
              db: scenario === "wrong-schema" ? "wrong-schema" : "1.60.0",
              cloudflareVersion: { id: "", tag: "", timestamp: "0001-01-01T00:00:00Z" },
            }),
      );
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const url = `http://127.0.0.1:${server.address().port}/api/health`;
      if (scenario === "reset-once" || scenario === "wrong-schema") {
        const body = await readPreviewHealth(url);
        assert.equal(previewHealthMatches(body, "1.60.0"), scenario === "reset-once");
      } else {
        await assert.rejects(readPreviewHealth(url));
      }
      assert.equal(requests, scenario.startsWith("reset-") ? 2 : 1, scenario);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  }
});

const production = {
  name: "keitaro-benchmark-cf",
  routes: [{ pattern: "p.isuyee.com", custom_domain: true }],
  d1_databases: [{ binding: "DB", database_id: "db" }],
  kv_namespaces: [{ binding: "DOMAIN_CONFIG_CACHE", id: "kv" }],
  analytics_engine_datasets: [{ binding: "CLICK_AE", dataset: "clicks" }],
  durable_objects: {
    bindings: [
      { name: "UNIQUE_DO", class_name: "UniqueShard" },
      { name: "CLICK_CONTEXT_DO", class_name: "ClickContextShard" },
      { name: "GLOBAL_UNIQUE_DO", class_name: "GlobalUniqueShard" },
    ],
  },
  migrations: [{ tag: "initial", new_sqlite_classes: ["UniqueShard"] }],
  analytics: { binding: "ANALYTICS_SQL" },
  version_metadata: { binding: "CF_VERSION_METADATA" },
  vars: { TRACKER_ORIGIN: "https://p.isuyee.com" },
};
const built = { ...production, no_bundle: true, main: "index.js", assets: { directory: "../client" } };
const name = "keitaro-benchmark-cf-ua-preview-0123456789abcdef";
const paths = { main: "/dist/keitaro_benchmark_cf/index.js", assets: "/dist/client" };

test("remote preview retains artifact and native bindings and uses three external DOs", () => {
  const config = buildPreviewConfig(production, built, name, paths);
  assert.equal(config.name, name);
  assert.equal(config.no_bundle, true);
  assert.equal(config.main, paths.main);
  assert.equal(config.assets.directory, paths.assets);
  assert.equal(config.vars.ENVIRONMENT, "prod");
  assert.equal(config.triggers, undefined);
  assert.equal(config.migrations, undefined);
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.ok(config.durable_objects.bindings.every((x) => x.script_name === production.name));
  assert.equal(production.durable_objects.bindings[0].script_name, undefined);
  for (const invalid of [
    { ...built, no_bundle: false },
    { ...built, main: "../../src/index.ts" },
    { ...built, d1_databases: [{ ...production.d1_databases[0], preview_database_id: "other" }] },
    { ...built, analytics_engine_datasets: [{ binding: "CLICK_AE", dataset: "other" }] },
  ])
    assert.throws(() => buildPreviewConfig(production, invalid, name, paths));
  assert.throws(() => buildPreviewConfig(production, built, production.name, paths));
});

test("preview profile admits only the Bot UA runtime diff", () => {
  assert.doesNotThrow(() => verifyPreviewScope(["src/routes/click.ts", "shared/bot-ua.ts"]));
  for (const file of [
    "src/durable/UniqueShard.ts",
    "src/lib/click-context-store.ts",
    "shared/landing-delivery-release.ts",
    "migrations/0080.sql",
    "wrangler.jsonc",
    "vite.config.ts",
    "index.html",
    "package-lock.json",
    "web/src/app.tsx",
  ])
    assert.throws(() => verifyPreviewScope(["shared/bot-ua.ts", file]));
  assert.throws(() => verifyPreviewScope([]));
});

test("health must come from the candidate preview with the expected real schema", () => {
  const body = {
    environment: "prod",
    status: "ok",
    db: "1.60.0",
    cloudflareVersion: { id: "", tag: "", timestamp: "0001-01-01T00:00:00Z" },
  };
  assert.equal(previewHealthMatches(body, "1.60.0"), true);
  assert.equal(
    previewHealthMatches({ ...body, cloudflareVersion: { ...body.cloudflareVersion, id: "version" } }, "1.60.0"),
    false,
  );
  assert.equal(previewHealthMatches(body, "1.61.0"), false);
  assert.equal(previewHealthMatches({ ...body, db: "unreachable" }, "1.60.0"), false);
  assert.equal(validPreviewEvidence({}, { check: { path: BOT_PREVIEW_CHECK } }), false);
});

const hash = (value) => createHash("sha256").update(value).digest("hex");
const makeHash = (letter) => letter.repeat(64);
const d1 = production.d1_databases[0];
const kv = production.kv_namespaces[0];
const ae = production.analytics_engine_datasets[0];
const resources = {
  d1: [{ binding: d1.binding, database_id: d1.database_id }],
  kv: [{ binding: kv.binding, id: kv.id }],
  ae: [{ binding: ae.binding, dataset: ae.dataset }],
  analyticsSql: "ANALYTICS_SQL",
  durableObjects: production.durable_objects.bindings.map((binding) => ({ ...binding, script_name: production.name })),
};
const installedBindings = [
  { name: d1.binding, type: "d1", database_id: d1.database_id },
  { name: kv.binding, type: "kv_namespace", namespace_id: kv.id },
  { name: ae.binding, type: "analytics_engine", dataset: ae.dataset },
  { name: "ANALYTICS_SQL", type: "analytics" },
  ...production.durable_objects.bindings.map(({ name, class_name }, index) => ({
    name,
    class_name,
    type: "durable_object_namespace",
    namespace_id: String(index).repeat(32),
  })),
];

test("actual installed resources must match config and include a valid identity for each external DO", () => {
  assert.equal(verifyInstalledResources(installedBindings, resources), true);
  const changes = [
    (rows) => {
      rows[0].database_id = "another";
    },
    (rows) => {
      rows[1].namespace_id = "another";
    },
    (rows) => {
      rows[2].dataset = "another";
    },
    (rows) => {
      rows[3].type = "plain_text";
    },
    (rows) => {
      rows[4].namespace_id = "";
    },
    (rows) => {
      rows[5].class_name = "AnotherClass";
    },
    (rows) => {
      rows[6].name = rows[5].name;
    },
  ];
  for (const change of changes) {
    const rows = structuredClone(installedBindings);
    change(rows);
    assert.equal(verifyInstalledResources(rows, resources), false);
  }
});

test("release rechecks preview bytes, business script and installed source scope", (t) => {
  const common = mkdtempSync(join(tmpdir(), "remote-preview-archive-test-"));
  t.after(() => rmSync(common, { recursive: true, force: true }));
  const installedHead = "a".repeat(40),
    installedTree = "b".repeat(40);
  const head = "c".repeat(40),
    tree = "d".repeat(40);
  const releaseId = "e1111111-1111-4111-8111-111111111111";
  const versionId = "f2222222-2222-4222-8222-222222222222";
  const deploymentId = "a3333333-3333-4333-8333-333333333333";
  const versionTag = "gh-" + installedHead;
  const versionMessage = `commit=${installedHead} source=local pr=https://github.com/isuyee88/keitaro-benchmark-cf/pull/597 release=${releaseId}`;
  const releaseIdentity = {
    deployment_id: deploymentId,
    version_id: versionId,
    version_tag: versionTag,
    version_message: versionMessage,
  };
  const releaseBytes = JSON.stringify({
    ...releaseIdentity,
    status: "success",
    releaseId,
    sha: installedHead,
    tree: installedTree,
  });
  const installedPath = join(common, "local-releases", releaseId);
  mkdirSync(installedPath, { recursive: true });
  writeFileSync(join(installedPath, "release.json"), releaseBytes);
  writeFileSync(join(installedPath, "cloudflare-release.json"), JSON.stringify(releaseIdentity));
  const receiptRoot = join(common, "local-release-evidence");
  const artifactSha256 = makeHash("e"),
    uploadConfigSha256 = makeHash("f"),
    moduleSha256 = makeHash("a");
  const preview = {
    version: 1,
    workerName: name,
    host: "p.isuyee.com",
    transport: "wrangler-edge-preview",
    environment: "prod",
    noBundle: true,
    sourceHead: head,
    sourceTree: tree,
    artifactSha256,
    uploadConfigSha256,
    moduleSha256,
    schema: "1.60.0",
    resources,
    changedPaths: ["shared/bot-ua.ts"],
    installed: {
      deploymentId,
      versionId,
      versionTag,
      versionMessage,
      releaseId,
      head: installedHead,
      tree: installedTree,
      archiveSha256: hash(releaseBytes),
      migrationTag: "v4-global-unique",
      bindings: installedBindings,
    },
  };
  const observations = [false, true, false, false].map((isBot, index) => ({
    clickId: `c0000000-0000-4000-8000-00000000000${index}`,
    flowId: isBot ? "75" : "76",
    isBot,
    listUa: isBot,
  }));
  const business = {
    base: "http://127.0.0.1:8814",
    environment: "remote",
    sourceTree: tree,
    remoteBindings: true,
    mocked: false,
    checks: [
      { name: "candidate-remote-preview", configurationSha256: uploadConfigSha256, schema: preview.schema, status: 0 },
      ...[
        "saved-disabled-rule-and-repeat-import",
        "edited-and-reopened-literal-rule",
        "four-click-redirects",
        "analytics-engine-bot-and-flow-readback",
        "test-rule-disabled",
      ].map((name) => ({
        name,
        status: 0,
        ...(name === "analytics-engine-bot-and-flow-readback" ? { campaignId: "53", observations } : {}),
      })),
    ],
  };
  const archive = { business: JSON.stringify(business), preview: JSON.stringify(preview) };
  const script = "console.log('reviewed stage checker');\n";
  const stage = {
    head,
    tree,
    build: { artifactSha256 },
    check: { path: BOT_PREVIEW_CHECK, sha256: hash(script) },
    business: { ...business, evidenceSha256: hash(archive.business) },
    previewSha256: hash(archive.preview),
  };
  const git = (args) => {
    if (args[0] === "diff") {
      assert.ok(args.includes("index.html"), "build entry must be in the actual Git scope query");
      return "shared/bot-ua.ts\0";
    }
    if (args[0] === "rev-parse") return installedTree;
    if (args[1].endsWith(":wrangler.jsonc"))
      return JSON.stringify({ ...production, migrations: [{ tag: "v4-global-unique" }] });
    assert.equal(args[1], `${head}:${BOT_PREVIEW_CHECK}`);
    return script;
  };
  assert.doesNotThrow(() => verifyPreviewReleaseArchive(stage, archive, receiptRoot, git));
  // Changing both copies and recomputing their hashes cannot substitute for the four required AE rows.
  for (const mutate of [
    (check) => delete check.observations,
    (check) => check.observations.pop(),
    (check) => (check.observations[1].clickId = check.observations[0].clickId.toUpperCase()),
    (check) => check.observations.reverse(),
    (check) => (check.observations[1].listUa = false),
    (check) => (check.observations[1].flowId = check.observations[0].flowId),
    (check) => (check.observations[3].flowId = check.observations[1].flowId),
    (check) => (check.campaignId = ""),
    (check) => (check.status = 1),
  ]) {
    const changed = structuredClone(business);
    mutate(changed.checks.find(({ name }) => name === "analytics-engine-bot-and-flow-readback"));
    const changedArchive = { ...archive, business: JSON.stringify(changed) };
    const changedStage = { ...stage, business: { ...changed, evidenceSha256: hash(changedArchive.business) } };
    assert.throws(() => verifyPreviewReleaseArchive(changedStage, changedArchive, receiptRoot, git));
  }
  assert.throws(() =>
    verifyPreviewReleaseArchive(stage, { ...archive, preview: archive.preview + " " }, receiptRoot, git),
  );
  assert.throws(() => verifyPreviewReleaseArchive(stage, { ...archive, business: "{}" }, receiptRoot, git));
  assert.throws(() =>
    verifyPreviewReleaseArchive(stage, archive, receiptRoot, (args) =>
      args[0] === "diff" ? "shared/bot-ua.ts\0src/durable/UniqueShard.ts\0" : git(args),
    ),
  );
  assert.throws(() =>
    verifyPreviewReleaseArchive(stage, archive, receiptRoot, (args) =>
      args[1]?.endsWith(BOT_PREVIEW_CHECK) ? script + " " : git(args),
    ),
  );
  writeFileSync(join(installedPath, "release.json"), releaseBytes + " ");
  assert.throws(() => verifyPreviewReleaseArchive(stage, archive, receiptRoot, git));
});
