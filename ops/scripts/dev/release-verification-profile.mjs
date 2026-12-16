import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import ts from "typescript";
import { nonsecretResources, verifyDeliveryProtocolHealth, parseReleaseProvenance } from "../ci/do-lifecycle.mjs";
import { releaseFromCloudflare } from "../ci/release-record.mjs";

const canonical = (v) =>
  Array.isArray(v)
    ? `[${v.map(canonical).join(",")}]`
    : v && typeof v === "object"
      ? `{${Object.keys(v)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
          .join(",")}}`
      : JSON.stringify(v);
const digest = (v) => createHash("sha256").update(v).digest("hex");
const same = (a, b, label) => assert.equal(canonical(a), canonical(b), label);
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const SHA = /^[a-f0-9]{40}$/,
  HASH = /^[a-f0-9]{64}$/;
export const SMOKE_CHECKS = Object.freeze(["release-version", "health", "key-bindings", "do-continuity"]);
const STRICT_CHECKS = Object.freeze([
  "health",
  "spa-deeplink",
  "static-asset",
  "anon-401",
  "login",
  "me",
  "conversions-authed",
  "click-302",
]);

export function verificationProfile(value) {
  const profile = value ?? "deployment-smoke";
  assert.ok(["deployment-smoke", "strict-eight"].includes(profile), "release_verification_profile");
  return profile;
}

function verifyBindings(config, version, baselineVersion, environment) {
  const resources = nonsecretResources(version),
    bindings = resources.bindings;
  same(resources.script_runtime.compatibility_date, config.compatibility_date, "smoke_compatibility_date");
  same(
    [...resources.script_runtime.compatibility_flags].sort(),
    [...(config.compatibility_flags ?? [])].sort(),
    "smoke_compatibility_flags",
  );
  same(resources.script_runtime.migration_tag, config.migrations?.at(-1)?.tag, "smoke_migration_tag");
  const find = (name, type) => {
    const b = bindings.find((b) => b.name === name);
    assert.equal(b?.type, type, "smoke_binding_type:" + name);
    return b;
  };
  for (const b of config.d1_databases ?? [])
    assert.equal(find(b.binding, "d1").id, b.database_id, "smoke_d1:" + b.binding);
  for (const b of config.kv_namespaces ?? [])
    assert.equal(find(b.binding, "kv_namespace").namespace_id, b.id, "smoke_kv:" + b.binding);
  for (const b of config.analytics_engine_datasets ?? [])
    assert.equal(find(b.binding, "analytics_engine").dataset, b.dataset, "smoke_ae:" + b.binding);
  for (const [name, value] of Object.entries({ ...config.vars, ENVIRONMENT: environment })) {
    const b = find(name, typeof value === "string" ? "plain_text" : "json");
    same(
      typeof value === "string" ? b.text : typeof b.json === "string" ? JSON.parse(b.json) : b.json,
      value,
      "smoke_var:" + name,
    );
  }
  if (config.analytics?.binding) find(config.analytics.binding, "analytics");
  if (config.version_metadata?.binding) find(config.version_metadata.binding, "version_metadata");
  for (const b of config.ratelimits ?? []) {
    const actual = find(b.name, "ratelimit");
    assert.equal(String(actual.namespace_id), String(b.namespace_id), "smoke_rate_namespace:" + b.name);
    same(actual.simple, b.simple, "smoke_rate_limit:" + b.name);
  }
  const previous = nonsecretResources(baselineVersion).bindings;
  for (const old of previous.filter((b) => b.type === "durable_object_namespace")) {
    assert.ok(
      config.durable_objects?.bindings?.some((b) => b.name === old.name),
      "smoke_do_removed:" + old.name,
    );
    const actual = find(old.name, old.type);
    for (const key of ["namespace_id", "class_name", "script_name"])
      same(actual[key] ?? null, old[key] ?? null, "smoke_do_continuity:" + old.name + ":" + key);
  }
  for (const b of config.durable_objects?.bindings ?? []) {
    const actual = find(b.name, "durable_object_namespace"),
      old = previous.find((x) => x.name === b.name);
    assert.ok(
      (UUID.test(actual.namespace_id ?? "") || /^[a-f0-9]{32}$/i.test(actual.namespace_id ?? "")) &&
        actual.class_name === b.class_name,
      "smoke_do_binding:" + b.name,
    );
    assert.equal(actual.script_name ?? config.name, b.script_name ?? config.name, "smoke_do_script:" + b.name);
    if (old) {
      assert.equal(old.type, actual.type, "smoke_do_type:" + b.name);
      assert.equal(old.namespace_id, actual.namespace_id, "smoke_do_continuity:" + b.name);
      assert.equal(old.class_name, actual.class_name, "smoke_do_class:" + b.name);
    }
  }
}

/** Pure verification of existing read-only observations; never fetches or writes data. */
export function deploymentSmokeVerification({
  expected,
  protocol,
  source,
  configText,
  snapshot,
  previousVersionId,
  environment = "prod",
}) {
  assert.ok(expected && source && snapshot && ["prod", "staging"].includes(environment), "smoke_evidence_required");
  for (const key of ["deploymentId", "versionId"]) assert.match(expected[key] ?? "", UUID, "smoke_target_identity");
  assert.match(expected.accountId ?? "", /^[a-f0-9]{32}$/i, "smoke_target_account");
  assert.equal(expected.workerName, "keitaro-benchmark-cf", "smoke_target_worker");
  for (const key of ["sha", "tree", "stageHead"]) assert.match(source[key] ?? "", SHA, "smoke_stage_source");
  if (source.stageSkipped === true) {
    // Explicit bypass: no stage script ran, so no script hash may be fabricated.
    assert.equal(source.evidenceMode, "bypass", "smoke_stage_skipped_mode");
    assert.equal(source.stageScriptSha256, null, "smoke_stage_skipped_script");
  } else {
    assert.equal(source.evidenceMode, undefined, "smoke_stage_bypass_mode");
    assert.equal(source.stageSkipped, undefined, "smoke_stage_bypass_skip");
    assert.match(source.stageScriptSha256 ?? "", HASH, "smoke_stage_artifact");
  }
  for (const key of ["artifactSha256", "configSha256"]) assert.match(source[key] ?? "", HASH, "smoke_stage_artifact");
  assert.equal(digest(configText), source.configSha256, "smoke_git_config_hash");
  const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", configText);
  assert.ok(!parsed.error && parsed.config?.name === expected.workerName, "smoke_git_config");
  const provenance = parseReleaseProvenance(expected.versionTag, expected.versionMessage);
  assert.ok(provenance?.source === "local" && provenance.sha === source.sha, "smoke_source_provenance");
  same(snapshot.remote, expected, "smoke_remote_identity");
  assert.match(previousVersionId ?? "", UUID, "smoke_baseline_identity");
  assert.equal(snapshot.baselineVersion?.id, previousVersionId, "smoke_baseline_version");
  const actual = releaseFromCloudflare(snapshot.deployment, snapshot.version, {
    tag: expected.versionTag,
    message: expected.versionMessage,
  });
  assert.ok(
    actual.version_id === expected.versionId && actual.deployment_id === expected.deploymentId,
    "smoke_deployment_identity",
  );
  assert.equal(
    snapshot.version.resources?.script_runtime?.migration_tag,
    expected.migrationTag,
    "smoke_service_migration",
  );
  verifyDeliveryProtocolHealth(snapshot.health, expected.versionId, expected.versionTag, protocol);
  assert.equal(snapshot.health.environment, environment, "smoke_health_environment");
  assert.ok(typeof snapshot.health.db === "string" && snapshot.health.db.length > 0, "smoke_health_database");
  verifyBindings(parsed.config, snapshot.version, snapshot.baselineVersion, environment);
  const safeSnapshot = {
    ...snapshot,
    version: { ...snapshot.version, resources: nonsecretResources(snapshot.version) },
    baselineVersion: { ...snapshot.baselineVersion, resources: nonsecretResources(snapshot.baselineVersion) },
  };
  return {
    schemaVersion: 1,
    profile: "deployment-smoke",
    ...(source.evidenceMode === "bypass" ? { evidenceMode: "bypass" } : {}),
    status: "all-passed",
    passed: SMOKE_CHECKS.length,
    failed: 0,
    skipped: 0,
    checks: SMOKE_CHECKS.map((name) => ({ name, status: "pass" })),
    target: expected,
    protocol,
    source,
    previousVersionId,
    evidence: { configText, snapshot: safeSnapshot, environment },
  };
}

/** Legacy eight-pass archives remain valid; smoke always requires complete recomputable evidence. */
export function assertReleaseVerification(record, expected = {}) {
  assert.ok(
    record?.status === "all-passed" && record.failed === 0 && record.skipped === 0,
    "release_verification_incomplete",
  );
  if (record.profile === undefined || record.profile === "strict-eight") {
    assert.equal(record.passed, 8, "release_strict_incomplete");
    return true;
  }
  assert.equal(record.profile, "deployment-smoke", "release_verification_profile");
  const actual = deploymentSmokeVerification({
    expected: record.target,
    protocol: record.protocol,
    source: record.source,
    previousVersionId: record.previousVersionId,
    ...record.evidence,
  });
  const { outputSha256, ...withoutOutput } = record;
  same(withoutOutput, actual, "release_smoke_evidence");
  if (expected.expected) same(record.target, expected.expected, "release_smoke_target_binding");
  if (expected.source) same(record.source, expected.source, "release_smoke_source_binding");
  if (expected.protocol) same(record.protocol, expected.protocol, "release_smoke_protocol_binding");
  if (expected.previousVersionId)
    same(record.previousVersionId, expected.previousVersionId, "release_smoke_baseline_binding");
  return true;
}

export function renderVerificationOutput(record) {
  assertReleaseVerification(record);
  const names = record.profile === "deployment-smoke" ? SMOKE_CHECKS : STRICT_CHECKS;
  return (
    names.map((n) => `[prod-verify] ✅ ${n} — verified`).join("\n") +
    `\n[prod-verify] RESULT ${JSON.stringify(record)}\n[prod-verify] PASS — passed=${record.passed} failed=0 skipped=0\n`
  );
}

export function parseVerificationOutput(output) {
  const names = [...output.matchAll(/^\[prod-verify\] ✅ (.+?) — /gm)].map((m) => m[1]);
  const summaries = [...output.matchAll(/^\[prod-verify\] (?:PASS|FAIL|PARTIAL) — .*$/gm)].map((m) => m[0]);
  const records = [...output.matchAll(/^\[prod-verify\] RESULT (.+)$/gm)];
  assert.ok(records.length <= 1 && !/\[prod-verify\] (?:❌|SKIP)/.test(output), "release_verification_output");
  const record = records.length
    ? JSON.parse(records[0][1])
    : { status: "all-passed", passed: 8, failed: 0, skipped: 0 };
  assertReleaseVerification(record);
  const required = record.profile === "deployment-smoke" ? SMOKE_CHECKS : STRICT_CHECKS;
  same([...names].sort(), [...required].sort(), "release_verification_named_checks");
  same(
    summaries,
    [`[prod-verify] PASS — passed=${required.length} failed=0 skipped=0`],
    "release_verification_summary",
  );
  // Preserve the historical confirmation proof shape exactly.
  return record.profile === "deployment-smoke"
    ? { ...record, outputSha256: digest(output) }
    : { passed: 8, failed: 0, skipped: 0, outputSha256: digest(output) };
}
