import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
const api = await import("./release-verification-profile.mjs").catch(() => ({}));
const hash = (s) => createHash("sha256").update(s).digest("hex");
const uuid = (n) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
export function smokeInput() {
  const sha = "a".repeat(40),
    protocol = { reader: 2, publisher: 1 };
  const configText = JSON.stringify({
    name: "keitaro-benchmark-cf",
    compatibility_date: "2026-11-01",
    compatibility_flags: ["nodejs_compat"],
    vars: { LANDING_DELIVERY_PUBLISHER: "1" },
    migrations: [{ tag: "v3-click-context" }],
    d1_databases: [{ binding: "DB", database_id: uuid(8) }],
    durable_objects: { bindings: [{ name: "CTX", class_name: "ClickContextShard" }] },
  });
  const expected = {
    accountId: "a".repeat(32),
    workerName: "keitaro-benchmark-cf",
    deploymentId: uuid(1),
    versionId: uuid(2),
    versionTag: `gh-${sha}`,
    versionMessage: `commit=${sha} source=local pr=https://github.com/isuyee88/keitaro-benchmark-cf/pull/337 release=${uuid(3)}`,
    migrationTag: "v3-click-context",
  };
  const resources = {
    script: { etag: "script" },
    script_runtime: {
      migration_tag: expected.migrationTag,
      compatibility_date: "2026-11-01",
      compatibility_flags: ["nodejs_compat"],
    },
    bindings: [
      { name: "DB", type: "d1", id: uuid(8) },
      { name: "CTX", type: "durable_object_namespace", namespace_id: "9".repeat(32), class_name: "ClickContextShard" },
      { name: "LANDING_DELIVERY_PUBLISHER", type: "plain_text", text: "1" },
    ],
  };
  resources.bindings.push({ name: "ENVIRONMENT", type: "plain_text", text: "prod" });
  const version = {
    id: expected.versionId,
    annotations: { "workers/tag": expected.versionTag, "workers/message": expected.versionMessage },
    resources,
  };
  return {
    expected,
    protocol,
    configText,
    previousVersionId: uuid(4),
    source: {
      sha,
      tree: "b".repeat(40),
      stageHead: "c".repeat(40),
      stageScriptSha256: "d".repeat(64),
      artifactSha256: "e".repeat(64),
      configSha256: hash(configText),
    },
    snapshot: {
      remote: expected,
      deployment: { id: expected.deploymentId, versions: [{ version_id: version.id, percentage: 100 }] },
      version,
      baselineVersion: { ...structuredClone(version), id: uuid(4) },
      health: {
        status: "ok",
        environment: "prod",
        db: "1.30.0",
        cloudflareVersion: { id: version.id, tag: expected.versionTag },
        landingDeliveryProtocol: protocol,
      },
    },
  };
}
test("deployment smoke defaults explicitly and preserves historical eight-pass archives", () => {
  assert.equal(api.verificationProfile(), "deployment-smoke");
  assert.equal(api.verificationProfile("strict-eight"), "strict-eight");
  assert.throws(() => api.verificationProfile("anything"));
  assert.equal(api.assertReleaseVerification({ status: "all-passed", passed: 8, failed: 0, skipped: 0 }), true);
  assert.throws(() =>
    api.assertReleaseVerification({
      profile: "deployment-smoke",
      status: "all-passed",
      passed: 4,
      failed: 0,
      skipped: 0,
    }),
  );
});
test("smoke proves named checks, exact config, deployment, protocol and stage references", () => {
  const input = smokeInput(),
    record = api.deploymentSmokeVerification(input);
  assert.equal(record.passed, 4);
  assert.equal(
    api.assertReleaseVerification(record, { expected: input.expected, source: input.source, protocol: input.protocol }),
    true,
  );
  assert.deepEqual(api.parseVerificationOutput(api.renderVerificationOutput(record)), {
    ...record,
    outputSha256: hash(api.renderVerificationOutput(record)),
  });
  for (const mutate of [
    (r) => r.checks.pop(),
    (r) => (r.target.versionId = uuid(99)),
    (r) => (r.source.artifactSha256 = "bad"),
    (r) => (r.evidence.snapshot.health.landingDeliveryProtocol.reader = 1),
    (r) => (r.evidence.snapshot.version.resources.bindings.find((b) => b.name === "DB").id = uuid(99)),
    (r) => (r.evidence.snapshot.version.resources.bindings.find((b) => b.name === "CTX").namespace_id = uuid(99)),
    (r) => (r.evidence.configText = "{}"),
  ]) {
    const bad = structuredClone(record);
    mutate(bad);
    assert.throws(() =>
      api.assertReleaseVerification(bad, { expected: input.expected, source: input.source, protocol: input.protocol }),
    );
  }
  assert.throws(() => api.assertReleaseVerification(record, { source: { ...input.source, tree: "0".repeat(40) } }));
});
test("candidate config can add bindings while old DO namespace identity stays fixed", () => {
  const input = smokeInput(),
    config = JSON.parse(input.configText);
  config.kv_namespaces = [{ binding: "NEW_CACHE", id: "f".repeat(32) }];
  input.configText = JSON.stringify(config);
  input.source.configSha256 = hash(input.configText);
  input.snapshot.version.resources.bindings.push({
    name: "NEW_CACHE",
    type: "kv_namespace",
    namespace_id: "f".repeat(32),
  });
  assert.equal(api.deploymentSmokeVerification(input).status, "all-passed");
  input.snapshot.version.resources.bindings[1].namespace_id = uuid(77);
  assert.throws(() => api.deploymentSmokeVerification(input));
});
test("smoke rejects conflicting summaries, forged named counts and strict failure output", () => {
  const record = api.deploymentSmokeVerification(smokeInput()),
    out = api.renderVerificationOutput(record);
  for (const text of [
    out + "\n[prod-verify] PASS — passed=8 failed=0 skipped=0",
    out.replace("✅ health", "❌ health"),
    out.replace("passed=4", "passed=8"),
  ])
    assert.throws(() => api.parseVerificationOutput(text));
});

test("bypass smoke records an explicitly skipped stage and never satisfies strict source binding", () => {
  const input = smokeInput(),
    bypassSource = { ...input.source, stageScriptSha256: null, stageSkipped: true, evidenceMode: "bypass" };
  const record = api.deploymentSmokeVerification({ ...input, source: bypassSource });
  assert.equal(record.evidenceMode, "bypass");
  assert.equal(record.profile, "deployment-smoke");
  assert.equal(record.source.stageSkipped, true);
  assert.equal(record.source.stageScriptSha256, null);
  assert.equal(api.assertReleaseVerification(record), true);
  assert.throws(
    () =>
      api.assertReleaseVerification(record, {
        expected: input.expected,
        source: input.source,
        protocol: input.protocol,
      }),
    /release_smoke_source_binding|smoke_stage/,
  );
  for (const bad of [
    { ...input.source, stageScriptSha256: null },
    { ...input.source, stageSkipped: true },
    { ...input.source, stageSkipped: true, evidenceMode: "strict" },
    { ...bypassSource, stageScriptSha256: "d".repeat(64) },
    { ...bypassSource, evidenceMode: "strict" },
    { ...bypassSource, stageSkipped: undefined },
  ])
    assert.throws(() => api.deploymentSmokeVerification({ ...input, source: bad }));
  const tampered = structuredClone(record);
  tampered.source.stageScriptSha256 = "d".repeat(64);
  assert.throws(() => api.assertReleaseVerification(tampered));
});

test("offline API-shaped bindings cover current D1 KV AE analytics metadata and rate-limit kinds", () => {
  const input = smokeInput(),
    config = JSON.parse(input.configText);
  const kv = Array.from({ length: 3 }, (_, i) => ({ binding: `CACHE_${i}`, id: String(i + 1).repeat(32) }));
  const ae = Array.from({ length: 2 }, (_, i) => ({ binding: `EVENTS_${i}`, dataset: `events_${i}` }));
  const rates = Array.from({ length: 2 }, (_, i) => ({
    name: `LIMIT_${i}`,
    namespace_id: String(1001 + i),
    simple: { limit: 600, period: 60 },
  }));
  Object.assign(config, {
    kv_namespaces: kv,
    analytics_engine_datasets: ae,
    analytics: { binding: "ANALYTICS_SQL" },
    version_metadata: { binding: "CF_VERSION_METADATA" },
    ratelimits: rates,
    vars: { ...config.vars, OPTIONS: { enabled: true } },
  });
  input.configText = JSON.stringify(config);
  input.source.configSha256 = hash(input.configText);
  input.snapshot.version.resources.bindings.push(
    ...kv.map((b) => ({ name: b.binding, type: "kv_namespace", namespace_id: b.id })),
    ...ae.map((b) => ({ name: b.binding, type: "analytics_engine", dataset: b.dataset })),
    ...rates.map((b) => ({ ...b, type: "ratelimit" })),
    { name: "ANALYTICS_SQL", type: "analytics" },
    { name: "CF_VERSION_METADATA", type: "version_metadata" },
    { name: "OPTIONS", type: "json", json: '{"enabled":true}' },
  );
  assert.equal(api.deploymentSmokeVerification(input).passed, 4);
  for (const [name, field, value] of [
    ["CACHE_0", "namespace_id", "bad"],
    ["EVENTS_0", "dataset", "other"],
    ["LIMIT_0", "namespace_id", "wrong"],
    ["LIMIT_1", "simple", { limit: 1, period: 60 }],
    ["ANALYTICS_SQL", "type", "plain_text"],
    ["CF_VERSION_METADATA", "type", "plain_text"],
    ["OPTIONS", "json", '{"enabled":false}'],
  ]) {
    const bad = structuredClone(input);
    bad.snapshot.version.resources.bindings.find((b) => b.name === name)[field] = value;
    assert.throws(() => api.deploymentSmokeVerification(bad));
  }
});

test("smoke binds previous version and rejects removed DO namespaces or a foreign Git source", () => {
  for (const mutate of [
    (i) => (i.previousVersionId = uuid(90)),
    (i) => (i.snapshot.baselineVersion.id = uuid(91)),
    (i) => (i.source.sha = "0".repeat(40)),
    (i) => (i.expected.workerName = "other"),
    (i) => (i.snapshot.deployment.versions[0].percentage = 99),
    (i) => (i.snapshot.health.db = "unreachable"),
    (i) => (i.snapshot.version.resources.script_runtime.compatibility_flags = []),
    (i) => (i.snapshot.version.resources.script_runtime.compatibility_date = "2026-01-01"),
  ]) {
    const input = smokeInput();
    mutate(input);
    assert.throws(() => api.deploymentSmokeVerification(input));
  }
  const input = smokeInput(),
    config = JSON.parse(input.configText);
  config.durable_objects.bindings = [];
  input.configText = JSON.stringify(config);
  input.source.configSha256 = hash(input.configText);
  assert.throws(() => api.deploymentSmokeVerification(input), /smoke_do_removed/);
  const good = smokeInput(),
    record = api.deploymentSmokeVerification(good);
  assert.throws(() => api.assertReleaseVerification(record, { previousVersionId: uuid(99) }));
});

test("smoke archives nonsecret resources without retaining secret binding payloads", () => {
  const input = smokeInput();
  input.snapshot.version.resources.bindings.push({
    name: "SECRET",
    type: "secret_text",
    text: "test-only-secret-value",
  });
  const record = api.deploymentSmokeVerification(input);
  assert.doesNotMatch(JSON.stringify(record), /test-only-secret-value/);
  assert.equal(api.assertReleaseVerification(record), true);
});
