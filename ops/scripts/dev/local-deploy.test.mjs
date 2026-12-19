import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { deliveryProtocolSource } from "../ci/do-lifecycle.mjs";
import { BYPASS_STAGE_REASON } from "./local-release-evidence.mjs";
const local = await import("./local-deploy.mjs").catch(() => ({}));
const syntheticBypassDigest = createHash("sha256").update("user-approved-gate-bypass").digest("hex");
const sha = "a".repeat(40),
  tree = "b".repeat(40);
const identity = {
  sha,
  tree,
  prNumber: 309,
  releaseId: "f7343320-4e60-4b18-9568-473f6e4c1990",
  message: `commit=${sha} source=local pr=https://github.com/isuyee88/keitaro-benchmark-cf/pull/309 release=f7343320-4e60-4b18-9568-473f6e4c1990`,
};
function fixture({ fail, action = "rollback", rollbackAllowed = true, floorKind } = {}) {
  const calls = [];
  const records = [];
  const step =
    (name, result) =>
    async (...args) => {
      calls.push(name);
      if (fail === name) throw new Error(`${name} failed`);
      return typeof result === "function" ? result(...args) : result;
    };
  const io = {
    acquireLock: step("lock"),
    releaseLock: step("unlock"),
    assertPrerequisites: step("prerequisites"),
    assertMain: step("main"),
    snapshot: step("snapshot", { id: "previous", versions: [{ version_id: "old", percentage: 100 }] }),
    lifecycle: async (name) => {
      calls.push(name);
      if (fail === name) throw new Error(`${name} failed`);
      return name === "recover"
        ? { action }
        : name === "prepare"
          ? { rollbackAllowed, ...(floorKind ? { floorKind } : {}) }
          : undefined;
    },
    drift: step("drift"),
    migrate: step("migrate"),
    assertArtifact: step("artifact-check"),
    revoke: step("revoke"),
    upload: step("upload"),
    readRelease: step("release", {
      version_id: "new",
      deployment_id: "deployment",
      version_tag: `gh-${sha}`,
      version_message: identity.message,
    }),
    verifyStrict: step("verify"),
    register: step("register"),
    rollback: step("rollback"),
    confirmRollback: step("confirm-rollback"),
    writeRecord: step("record", (value) => records.push(value)),
  };
  return { calls, io, records };
}
test("verified-installed-floor never authorizes a new automatic rollback deployment", async () => {
  const f = fixture({ fail: "verify", floorKind: "verified-installed-floor" });
  await assert.rejects(local.executeLocalDeploy({ identity, proof: {} }, f.io), /recovery=manual/);
  assert.ok(!f.calls.includes("rollback") && !f.calls.includes("confirm-rollback"));
  assert.equal(f.calls.filter((c) => c === "revoke").length, 1);
  assert.equal(f.records.at(-1).recovery.action, "manual");
});
test("local deployment preserves ordered guards and uploads exactly once", async () => {
  const f = fixture();
  assert.equal(typeof local.executeLocalDeploy, "function");
  const result = await local.executeLocalDeploy({ identity, proof: {} }, f.io);
  assert.equal(result.sha, sha);
  assert.equal(result.version_id, "new");
  assert.deepEqual(f.calls, [
    "lock",
    "prerequisites",
    "main",
    "snapshot",
    "prepare",
    "artifact-check",
    "artifact",
    "drift",
    "migrate",
    "revoke",
    "main",
    "before-upload",
    "upload",
    "after-upload",
    "release",
    "verify",
    "register",
    "record",
    "unlock",
  ]);
});

test("release identity retains the selected stage mode independently of attachments", async () => {
  const f = fixture();
  const result = await local.executeLocalDeploy({ identity, proof: { stage: { mode: "remote-preview" } } }, f.io);
  assert.equal(result.stageMode, "remote-preview");
  assert.equal(f.records.at(-1).stageMode, "remote-preview");
});
test("rejects a release identity whose message is not valid provenance before touching IO", async () => {
  const f = fixture();
  await assert.rejects(
    local.executeLocalDeploy(
      { identity: { ...identity, message: identity.message + " gate=bypass" }, proof: {} },
      f.io,
    ),
    /not valid provenance/,
  );
  assert.deepEqual(f.calls, []);
});

test("bypass mode records the evidence mode while preserving every safety step", async () => {
  const f = fixture();
  f.io.bypass = true;
  const result = await local.executeLocalDeploy(
    { identity: { ...identity, bypassReasons: ["user-approved"] }, proof: {} },
    f.io,
  );
  assert.equal(result.evidenceMode, "bypass");
  assert.deepEqual(result.bypassReasons, ["user-approved"]);
  assert.equal(result.stage, null);
  assert.equal(result.floorEvidenceSha256, null);
  assert.equal(Object.hasOwn(result, "stageMode"), false);
  assert.deepEqual(f.calls, [
    "lock",
    "prerequisites",
    "main",
    "snapshot",
    "prepare",
    "artifact-check",
    "artifact",
    "drift",
    "migrate",
    "revoke",
    "main",
    "before-upload",
    "upload",
    "after-upload",
    "release",
    "verify",
    "register",
    "record",
    "unlock",
  ]);
});

test("bypass failure record honestly identifies the bypass mode and reasons", async () => {
  const f = fixture({ fail: "upload", action: "manual" });
  f.io.bypass = true;
  await assert.rejects(
    local.executeLocalDeploy({ identity: { ...identity, bypassReasons: ["user-approved"] }, proof: {} }, f.io),
  );
  const record = f.records.at(-1);
  assert.equal(record.status, "failure");
  assert.equal(record.evidenceMode, "bypass");
  assert.deepEqual(record.bypassReasons, ["user-approved"]);
});

for (const fail of [
  "prerequisites",
  "main",
  "snapshot",
  "prepare",
  "drift",
  "migrate",
  "artifact-check",
  "artifact",
  "revoke",
  "before-upload",
]) {
  test(`failure at ${fail} prevents upload and releases lock`, async () => {
    const f = fixture({ fail });
    assert.equal(typeof local.executeLocalDeploy, "function");
    await assert.rejects(local.executeLocalDeploy({ identity, proof: {} }, f.io));
    assert.ok(!f.calls.includes("upload"));
    assert.equal(f.calls.at(-1), "unlock");
  });
}
for (const fail of ["upload", "after-upload", "release", "verify", "register"]) {
  test(`failure at ${fail} reconciles before same-boundary rollback`, async () => {
    const f = fixture({ fail });
    assert.equal(typeof local.executeLocalDeploy, "function");
    await assert.rejects(local.executeLocalDeploy({ identity, proof: {} }, f.io));
    assert.equal(f.calls.filter((c) => c === "upload").length, 1);
    assert.ok(f.calls.indexOf("recover") < f.calls.indexOf("before-rollback"));
    assert.ok(f.calls.indexOf("before-rollback") < f.calls.indexOf("rollback"));
    assert.equal(f.calls.at(-1), "unlock");
  });
}
for (const action of ["none", "manual", "forward"]) {
  test(`recovery ${action} never rolls back`, async () => {
    const f = fixture({ fail: "upload", action });
    assert.equal(typeof local.executeLocalDeploy, "function");
    await assert.rejects(local.executeLocalDeploy({ identity, proof: {} }, f.io));
    assert.ok(!f.calls.includes("rollback"));
  });
}
test("bootstrap never rolls back even if a malformed recovery suggests rollback", async () => {
  const f = fixture({ fail: "upload", rollbackAllowed: false });
  assert.equal(typeof local.executeLocalDeploy, "function");
  await assert.rejects(local.executeLocalDeploy({ identity, proof: {} }, f.io));
  assert.ok(!f.calls.includes("rollback"));
});
test("failed lock acquisition never unlocks another publisher's lock", async () => {
  const f = fixture({ fail: "lock" });
  assert.equal(typeof local.executeLocalDeploy, "function");
  await assert.rejects(local.executeLocalDeploy({ identity, proof: {} }, f.io));
  assert.deepEqual(f.calls, ["lock"]);
});

test("unconfirmed recovery is retained as manual and never retries upload", async () => {
  const f = fixture({ fail: "recover" });
  f.io.upload = async () => {
    f.calls.push("upload");
    throw new Error("unconfirmed upload");
  };
  await assert.rejects(local.executeLocalDeploy({ identity, proof: {} }, f.io), /recovery=manual/);
  assert.ok(!f.calls.includes("rollback"));
  assert.equal(f.calls.filter((call) => call === "upload").length, 1);
});

test("non-error platform failure still records a safe failure and unlocks", async () => {
  const f = fixture({ action: "manual" });
  f.io.upload = async () => {
    throw "unknown platform result";
  };
  await assert.rejects(local.executeLocalDeploy({ identity, proof: {} }, f.io), /Operation failed/);
  assert.equal(f.calls.at(-1), "unlock");
});

for (const [failure, expectedStep] of [
  ["prerequisites", "prerequisites"],
  ["main", "main-before-prepare"],
  ["snapshot", "snapshot"],
  ["prepare", "lifecycle-prepare"],
  ["artifact-check", "artifact-check"],
  ["artifact", "lifecycle-artifact"],
  ["drift", "drift"],
  ["migrate", "migrate"],
  ["revoke", "capture-revoke"],
  ["before-upload", "lifecycle-before-upload"],
  ["upload", "upload"],
  ["after-upload", "lifecycle-after-upload"],
  ["release", "release-record"],
  ["verify", "verify-strict"],
  ["register", "capture-register"],
]) {
  test(`failure record identifies fixed stage ${expectedStep} without serializing the original error`, async () => {
    const f = fixture({ fail: failure, action: "manual" });
    await assert.rejects(local.executeLocalDeploy({ identity, proof: {} }, f.io));
    const record = f.records.at(-1);
    assert.equal(record.failedStep, expectedStep);
    assert.equal(record.errorCode, "LOCAL_RELEASE_STEP_FAILED");
    assert.ok(!JSON.stringify(record).includes(`${failure} failed`));
  });
}

test("untrusted error codes and credentials never enter retained failure evidence", async () => {
  const f = fixture();
  const secret = "credential-and-response-must-not-be-retained";
  f.io.drift = async () => {
    throw Object.assign(new Error(secret), { code: secret, response: { body: secret } });
  };
  await assert.rejects(local.executeLocalDeploy({ identity, proof: {} }, f.io));
  assert.equal(f.records.at(-1).failedStep, "drift");
  assert.equal(f.records.at(-1).errorCode, "LOCAL_RELEASE_STEP_FAILED");
  assert.ok(!JSON.stringify(f.records).includes(secret));
});

function adapterFixture(
  t,
  {
    status = "PASS — passed=8 failed=0 skipped=0",
    failCommand,
    dirty = false,
    main = sha,
    writeFile,
    healthPatch,
    healthStatus = 200,
    publisher = "1",
    deliveryProtocol = { reader: 2, publisher: Number(publisher) },
    baselineSha = "c680e05290be95207f189fe89824a6aa70b96e90",
    baselineProtocol,
    acceptedFloor = false,
    uploadActivatedFailure = false,
    smoke = false,
    failRegister = false,
    bypass = false,
    proofShape,
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "local-deploy-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const path of ["dist", ".wrangler/deploy", "common"]) mkdirSync(join(root, path), { recursive: true });
  const config = {
    name: "keitaro-benchmark-cf",
    vars: { LANDING_DELIVERY_PUBLISHER: publisher },
    migrations: [{ tag: "v3-click-context", new_sqlite_classes: ["ClickContextShard"] }],
    durable_objects: { bindings: [] },
    d1_databases: [
      { binding: "DB", database_name: "keitaro-benchmark-db", database_id: "a1343320-4e60-4b18-9568-473f6e4c1990" },
    ],
  };
  if (smoke) Object.assign(config, { compatibility_date: "2026-11-01", compatibility_flags: ["nodejs_compat"] });
  writeFileSync(join(root, "wrangler.jsonc"), JSON.stringify(config));
  writeFileSync(join(root, "dist/wrangler.json"), JSON.stringify(config));
  writeFileSync(join(root, "dist/index.js"), "export default {};");
  writeFileSync(join(root, ".wrangler/deploy/config.json"), JSON.stringify({ configPath: "../../dist/wrangler.json" }));
  writeFileSync(join(root, "auth.vars"), "ADMIN_USERNAME=test\nADMIN_PASSWORD=fixture-only\n");
  writeFileSync(
    join(root, "smoke.json"),
    JSON.stringify({
      campaignId: "test",
      flowId: "flow",
      offerId: "offer",
      expectedLocationOrigin: "https://example.com",
    }),
  );
  const env = {
    RELEASE_VERIFICATION_PROFILE: "strict-eight",
    CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
    CLOUDFLARE_API_TOKEN: "fixture-only",
    AUTH_VARS_FILE: join(root, "auth.vars"),
    SMOKE_CLICK_FIXTURE_FILE: join(root, "smoke.json"),
    PROXY_URL: "",
  };
  if (smoke) delete env.RELEASE_VERIFICATION_PROFILE;
  const before = "b1343320-4e60-4b18-9568-473f6e4c1990",
    after = "c1343320-4e60-4b18-9568-473f6e4c1990";
  const floorReleaseId = "a7343320-4e60-4b18-9568-473f6e4c1990";
  const baseConfig = { ...config, vars: { LANDING_DELIVERY_PUBLISHER: String(baselineProtocol?.publisher ?? 1) } };
  const baselineMessage = baselineProtocol
    ? `commit=${baselineSha} source=local pr=https://github.com/isuyee88/keitaro-benchmark-cf/pull/332 release=${floorReleaseId}`
    : `commit=${baselineSha} run=https://github.com/isuyee88/keitaro-benchmark-cf/actions/runs/123`;
  const protocolSource = readFileSync(new URL("../../../shared/landing-delivery-release.ts", import.meta.url), "utf8");
  const healthSource = readFileSync(new URL("../../../src/routes/health.ts", import.meta.url), "utf8");
  const canonical = (value) =>
    Array.isArray(value)
      ? `[${value.map(canonical).join(",")}]`
      : value && typeof value === "object"
        ? `{${Object.keys(value)
            .sort()
            .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
            .join(",")}}`
        : JSON.stringify(value);
  const hash = (value) => createHash("sha256").update(canonical(value)).digest("hex");
  const deploymentBefore = "d1343320-4e60-4b18-9568-473f6e4c1990",
    deploymentAfter = "e1343320-4e60-4b18-9568-473f6e4c1990";
  let active = before,
    registered = false,
    rolledBack = false;
  const calls = [];
  const snapshot = () => ({
    id: active === before ? (rolledBack ? "f1343320-4e60-4b18-9568-473f6e4c1990" : deploymentBefore) : deploymentAfter,
    versions: [{ version_id: active, percentage: 100 }],
  });
  const version = (requested = active) => ({
    id: requested,
    annotations: {
      "workers/tag": `gh-${requested === before ? baselineSha : sha}`,
      "workers/message": requested === before ? baselineMessage : identity.message,
    },
    ...(smoke
      ? {
          resources: {
            script: { etag: "offline-api-shape" },
            script_runtime: {
              migration_tag: "v3-click-context",
              compatibility_date: config.compatibility_date,
              compatibility_flags: config.compatibility_flags,
            },
            bindings: [
              { name: "DB", type: "d1", id: config.d1_databases[0].database_id },
              { name: "ENVIRONMENT", type: "plain_text", text: "prod" },
              {
                name: "LANDING_DELIVERY_PUBLISHER",
                type: "plain_text",
                text: requested === before ? String(baselineProtocol?.publisher ?? 1) : publisher,
              },
            ],
          },
        }
      : {}),
  });
  const invoke = (program, args, options) => {
    calls.push({ program, args, options });
    if (program === "git") {
      let stdout = "";
      if (args[0] === "status") stdout = dirty ? " M source" : "";
      else if (args[0] === "rev-parse")
        stdout = args[1] === "--git-common-dir" ? join(root, "common") : args[1].includes("tree") ? tree : sha;
      else if (args[0] === "show")
        stdout = args[1].endsWith("wrangler.jsonc")
          ? JSON.stringify(args[1].startsWith(baselineSha) ? baseConfig : config)
          : args[1].endsWith("shared/landing-delivery-release.ts")
            ? protocolSource
            : args[1].endsWith("src/routes/health.ts")
              ? healthSource
              : "export default {};";
      return { status: 0, stdout };
    }
    const script = args[0].replaceAll("\\", "/");
    if (failCommand && (script.includes(failCommand) || args[1] === failCommand))
      return { status: 1, stdout: "SENSITIVE RAW OUTPUT", stderr: "SENSITIVE RAW ERROR" };
    if (!script.includes("wrangler.js"))
      return {
        status: 0,
        stdout: script.includes("prod-verify")
          ? ["health", "spa-deeplink", "static-asset", "anon-401", "login", "me", "conversions-authed", "click-302"]
              .map((n) => `[prod-verify] ✅ ${n} — ok`)
              .join("\n") + `\n[prod-verify] ${status}`
          : "ok",
      };
    const a = args.slice(1);
    if (a[0] === "deployments") return { status: 0, stdout: JSON.stringify(snapshot()) };
    if (a[0] === "versions") return { status: 0, stdout: JSON.stringify(version(a[2])) };
    if (a[0] === "deploy") {
      active = after;
      if (uploadActivatedFailure) return { status: 1, stdout: "ambiguous activation result" };
      return { status: 0, stdout: "uploaded" };
    }
    if (a[0] === "rollback") {
      active = before;
      rolledBack = true;
      return { status: 0, stdout: "restored" };
    }
    if (a[0] === "d1" && a[1] === "execute") {
      const sql = a[a.indexOf("--command") + 1];
      if (sql.startsWith("UPDATE")) registered = false;
      if (sql.startsWith("INSERT")) registered = true;
      if (failRegister && sql.startsWith("SELECT id,"))
        return { status: 0, stdout: JSON.stringify([{ success: true, results: [] }]) };
      const results = sql.startsWith("SELECT COUNT")
        ? [{ active: registered ? 1 : 0 }]
        : sql.startsWith("SELECT id,")
          ? [
              {
                id: deploymentAfter,
                resource_role: "production",
                worker_version_id: after,
                worker_version_tag: `gh-${sha}`,
                release_message: identity.message,
                evidence: `deployment:${deploymentAfter}`,
                revoked_at: null,
                active: 1,
              },
            ]
          : [];
      return { status: 0, stdout: JSON.stringify([{ success: true, results }]) };
    }
    return { status: 0, stdout: "ok" };
  };
  const fetchImpl = async (url) => ({
    status: String(url).includes("api.cloudflare.com") ? 200 : rolledBack ? healthStatus : 200,
    json: async () =>
      String(url).includes("api.cloudflare.com")
        ? { success: true, result: { default_environment: { script: { migration_tag: "v3-click-context" } } } }
        : {
            status: "ok",
            environment: "prod",
            db: "1.30.0",
            cloudflareVersion: { id: active, tag: `gh-${active === before ? baselineSha : sha}` },
            ...(active === after
              ? { landingDeliveryProtocol: deliveryProtocol }
              : baselineProtocol
                ? { landingDeliveryProtocol: baselineProtocol }
                : {}),
            ...(rolledBack ? healthPatch : {}),
          },
  });
  const head = "1".repeat(40),
    artifactSha256 = local.builtArtifactSha256(root);
  const honestBypassProof = {
    number: identity.prNumber,
    evidenceMode: "bypass",
    bypassReasons: ["operator requested bypass"],
    mainSha: sha,
    pr: { state: "MERGED", mergeCommit: { oid: sha }, baseRefName: "main", headRefOid: head },
    trees: { head: tree, merge: tree },
    local: { sha: head, statuses: [] },
    build: { artifactSha256 },
    stage: { skipped: true, reason: BYPASS_STAGE_REASON },
    business: null,
    check: null,
    floorEvidenceSha256: null,
  };
  const legacyBypassProof = {
    number: identity.prNumber,
    evidenceMode: "bypass",
    mainSha: sha,
    pr: { state: "MERGED", mergeCommit: { oid: sha }, baseRefName: "main", headRefOid: head },
    trees: { head: tree, merge: tree },
    local: { sha: head, statuses: [] },
    stage: {
      version: 1,
      mode: "local-remote",
      head,
      tree,
      build: { status: 0, artifactSha256 },
      bundle: { status: 0 },
      check: { sha256: "d".repeat(64) },
      business: {
        base: "http://127.0.0.1:8798",
        environment: "remote",
        sourceTree: tree,
        remoteBindings: true,
        mocked: false,
        checks: [{ name: "user-approved-gate-bypass", status: 0 }],
        evidenceSha256: "e".repeat(64),
      },
    },
  };
  const proof =
    proofShape === "legacy-bypass"
      ? legacyBypassProof
      : proofShape === "bypass" || bypass
        ? honestBypassProof
        : smoke
          ? {
              number: identity.prNumber,
              mainSha: sha,
              pr: { state: "MERGED", mergeCommit: { oid: sha }, baseRefName: "main", headRefOid: head },
              local: { sha: head, statuses: [{ context: "local/preflight", state: "success" }] },
              trees: { head: tree, merge: tree },
              receipt: {
                version: 1,
                head,
                tree,
                checks: ["lint", "typecheck", "unit", "scripts", "codex"].map((name) => ({ name, status: 0 })),
              },
              stage: {
                version: 1,
                mode: "local-remote",
                head,
                tree,
                build: { status: 0, artifactSha256 },
                bundle: { status: 0 },
                check: { sha256: "d".repeat(64) },
                business: {
                  environment: "remote",
                  sourceTree: tree,
                  remoteBindings: true,
                  mocked: false,
                  base: "http://127.0.0.1:8798",
                  evidenceSha256: "e".repeat(64),
                  checks: [{ name: "offline-test-synthetic-receipt", status: 0 }],
                },
              },
            }
          : { stage: { build: { artifactSha256 } } };
  const floorDirectory = join(root, "common/local-releases", floorReleaseId);
  if (acceptedFloor) {
    mkdirSync(floorDirectory, { recursive: true });
    const source = deliveryProtocolSource(protocolSource, healthSource, baseConfig);
    const protocolPlan = {
      schemaVersion: 1,
      candidateSha: baselineSha,
      candidateTree: tree,
      source,
      previous: { reader: 1, publisher: 1 },
      candidate: source.protocol,
      rollbackAllowed: true,
    };
    const artifact = {
      schemaVersion: 1,
      candidateSha: baselineSha,
      candidateTree: tree,
      deliveryProtocol: source.protocol,
      artifactSha256: "f".repeat(64),
    };
    const cloudflare = {
      version_id: before,
      version_tag: `gh-${baselineSha}`,
      version_message: baselineMessage,
      deployment_id: deploymentBefore,
    };
    const release = {
      ...cloudflare,
      status: "success",
      mode: "local",
      sha: baselineSha,
      tree,
      releaseId: floorReleaseId,
      prNumber: 332,
      deliveryProtocol: {
        protocol: source.protocol,
        planSha256: hash(protocolPlan),
        artifactSha256: artifact.artifactSha256,
      },
    };
    for (const [name, value] of Object.entries({
      "delivery-protocol-plan.json": protocolPlan,
      "do-lifecycle-artifact.json": artifact,
      "cloudflare-release.json": cloudflare,
      "release.json": release,
      "verification.json": { status: "all-passed", passed: 8, failed: 0, skipped: 0 },
    }))
      writeFileSync(join(floorDirectory, name), JSON.stringify(value));
  }
  const io = local.createLocalDeployIo({
    identity,
    proof,
    root,
    env,
    bypass,
    invoke,
    fetchImpl,
    ...(writeFile ? { writeFile } : {}),
    api: () => ({ object: { sha: main } }),
  });
  return { root, env, proof, io, calls, snapshot, version, config, floorDirectory, hash, invoke, fetchImpl };
}
test("real local adapter executes guarded release using injected transports without Actions", async (t) => {
  const f = adapterFixture(t);
  const result = await local.executeLocalDeploy({ identity, proof: f.proof }, f.io);
  assert.equal(result.status, "success");
  const record = JSON.parse(
    readFileSync(join(f.root, "common/local-releases", identity.releaseId, "release.json"), "utf8"),
  );
  assert.equal(record.version_id, "c1343320-4e60-4b18-9568-473f6e4c1990");
  assert.equal(existsSync(join(f.root, "common/local-release.lock")), false);
  assert.equal(f.calls.filter((call) => call.args[1] === "deploy").length, 1);
  assert.ok(f.calls.every((call) => call.options.shell === false));
  assert.ok(!f.calls.some((call) => call.program === "gh"));
});

test("real adapter completes bypass after-upload without a strict reader floor", async (t) => {
  const f = adapterFixture(t, {
    bypass: true,
    baselineSha: "d".repeat(40),
    baselineProtocol: { reader: 2, publisher: 1 },
  });
  const result = await local.executeLocalDeploy(
    { identity: { ...identity, bypassReasons: ["operator requested bypass"] }, proof: f.proof },
    f.io,
  );
  assert.equal(result.status, "success");
  assert.equal(result.evidenceMode, "bypass");
  assert.deepEqual(result.bypassReasons, ["operator requested bypass"]);
  assert.equal(result.stage, null);
  assert.equal(result.floorEvidenceSha256, null);
  assert.equal(Object.hasOwn(result, "stageMode"), false);
  const directory = join(f.root, "common/local-releases", identity.releaseId);
  const release = JSON.parse(readFileSync(join(directory, "release.json"), "utf8"));
  const protocol = JSON.parse(readFileSync(join(directory, "delivery-protocol-plan.json"), "utf8"));
  assert.equal(release.evidenceMode, "bypass");
  assert.equal(release.stage, null);
  assert.equal(release.floorEvidenceSha256, null);
  assert.equal(Object.hasOwn(release, "stageMode"), false);
  assert.equal(protocol.floorEvidenceSha256, null);
  assert.ok(!JSON.stringify(release).includes('"status":0'));
  assert.ok(!JSON.stringify(release).includes(syntheticBypassDigest));
  assert.ok(!JSON.stringify(protocol).includes('"status":0'));
  assert.ok(!JSON.stringify(protocol).includes(syntheticBypassDigest));
});

test("real adapter records default deployment-smoke bypass with honest skipped-stage verification", async (t) => {
  const f = adapterFixture(t, {
    bypass: true,
    smoke: true,
    baselineSha: "d".repeat(40),
    baselineProtocol: { reader: 2, publisher: 1 },
  });
  delete f.env.AUTH_VARS_FILE;
  delete f.env.SMOKE_CLICK_FIXTURE_FILE;
  const result = await local.executeLocalDeploy(
    { identity: { ...identity, bypassReasons: ["operator explicitly passed --bypass"] }, proof: f.proof },
    f.io,
  );
  assert.equal(result.status, "success");
  assert.equal(result.evidenceMode, "bypass");
  const directory = join(f.root, "common/local-releases", identity.releaseId);
  const read = (name) => JSON.parse(readFileSync(join(directory, name), "utf8"));
  const release = read("release.json");
  const verification = read("verification.json");
  const source = read("local-source-evidence.json");
  const protocol = read("delivery-protocol-plan.json");
  assert.equal(release.evidenceMode, "bypass");
  assert.equal(release.stage, null);
  assert.equal(release.floorEvidenceSha256, null);
  assert.equal(Object.hasOwn(release, "stageMode"), false);
  assert.equal(protocol.floorEvidenceSha256, null);
  assert.deepEqual(source, f.proof);
  assert.equal(verification.evidenceMode, "bypass");
  assert.equal(verification.profile, "deployment-smoke");
  assert.equal(verification.passed, 4);
  assert.equal(verification.source.stageSkipped, true);
  assert.equal(verification.source.stageScriptSha256, null);
  assert.equal(verification.source.evidenceMode, "bypass");
  assert.equal(verification.source.stageHead, f.proof.pr.headRefOid);
  assert.equal(verification.source.artifactSha256, f.proof.build.artifactSha256);
  for (const [name, value] of [
    ["release.json", release],
    ["verification.json", verification],
    ["local-source-evidence.json", source],
    ["delivery-protocol-plan.json", protocol],
  ]) {
    const text = JSON.stringify(value);
    assert.ok(!text.includes('"status":0'), `${name} must not contain pass-shaped status:0`);
    assert.ok(!text.includes(syntheticBypassDigest), `${name} must not contain the synthetic gate-bypass digest`);
    assert.ok(!text.includes('"local-remote"'), `${name} must not claim a local-remote stage`);
  }
  const proofText = JSON.stringify(source);
  assert.ok(!proofText.includes('"mocked"'));
  assert.ok(!proofText.includes('"remoteBindings"'));
});

test("bypass rejects the legacy pass-shaped proof before any remote call", async (t) => {
  const f = adapterFixture(t, { bypass: true, smoke: true, proofShape: "legacy-bypass" });
  await assert.rejects(local.executeLocalDeploy({ identity, proof: f.proof }, f.io), /honest skipped-stage evidence/);
  assert.equal(
    f.calls.some((call) => call.args[0].includes("wrangler.js")),
    false,
  );
  assert.equal(
    f.calls.some((call) => call.args[1] === "deploy"),
    false,
  );
});

test("strict deployment rejects bypass-shaped proof before any remote call", async (t) => {
  const f = adapterFixture(t, { smoke: true, proofShape: "bypass" });
  await assert.rejects(
    local.executeLocalDeploy({ identity, proof: f.proof }, f.io),
    /Verified build artifact required/,
  );
  assert.equal(
    f.calls.some((call) => call.args[0].includes("wrangler.js")),
    false,
  );
  assert.equal(
    f.calls.some((call) => call.args[1] === "deploy"),
    false,
  );
});

test("real adapter blocks v2 publication until the deployed version has an accepted reader floor", async (t) => {
  const f = adapterFixture(t, { publisher: "2" });
  await assert.rejects(local.executeLocalDeploy({ identity, proof: f.proof }, f.io), /protocol|reader|publisher/i);
  assert.equal(
    f.calls.some((call) => call.args[1] === "deploy"),
    false,
  );
});

test("real adapter refuses to confirm a successful upload whose running reader differs from source", async (t) => {
  const f = adapterFixture(t, { deliveryProtocol: { reader: 1, publisher: 1 } });
  await assert.rejects(local.executeLocalDeploy({ identity, proof: f.proof }, f.io), /protocol|reader|recovery/i);
  assert.equal(f.calls.filter((call) => call.args[1] === "deploy").length, 1);
  assert.equal(f.calls.filter((call) => call.args[1] === "rollback").length, 0);
});
test("real adapter admits v2 publication only above the exact accepted reader2 release", async (t) => {
  const f = adapterFixture(t, {
    publisher: "2",
    baselineSha: "d".repeat(40),
    baselineProtocol: { reader: 2, publisher: 1 },
    acceptedFloor: true,
  });
  const result = await local.executeLocalDeploy({ identity, proof: f.proof }, f.io);
  assert.equal(result.status, "success");
  assert.deepEqual(result.deliveryProtocol.protocol, { reader: 2, publisher: 2 });
});
test("real adapter rejects an undeclared unknown legacy release instead of assuming reader1", async (t) => {
  const f = adapterFixture(t, { baselineSha: "d".repeat(40) });
  await assert.rejects(local.executeLocalDeploy({ identity, proof: f.proof }, f.io));
  assert.equal(
    f.calls.some((call) => call.args[1] === "deploy"),
    false,
  );
});
test("real adapter rejects missing or partial reader floor acceptance before upload", async (t) => {
  const f = adapterFixture(t, {
    publisher: "2",
    baselineSha: "d".repeat(40),
    baselineProtocol: { reader: 2, publisher: 1 },
    acceptedFloor: true,
  });
  writeFileSync(
    join(f.floorDirectory, "verification.json"),
    JSON.stringify({ status: "all-passed", passed: 7, failed: 0, skipped: 1 }),
  );
  await assert.rejects(local.executeLocalDeploy({ identity, proof: f.proof }, f.io), /reader floor/);
  assert.equal(
    f.calls.some((call) => call.args[1] === "deploy"),
    false,
  );
});
test("real adapter rejects reader floor evidence whose actual deployment differs", async (t) => {
  const f = adapterFixture(t, {
    publisher: "2",
    baselineSha: "d".repeat(40),
    baselineProtocol: { reader: 2, publisher: 1 },
    acceptedFloor: true,
  });
  for (const name of ["release.json", "cloudflare-release.json"]) {
    const path = join(f.floorDirectory, name),
      value = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({ ...value, deployment_id: "a1343320-4e60-4b18-9568-473f6e4c1990" }));
  }
  await assert.rejects(local.executeLocalDeploy({ identity, proof: f.proof }, f.io), /reader floor/);
  assert.equal(
    f.calls.some((call) => call.args[1] === "deploy"),
    false,
  );
});
test("real adapter rejects a resealed floor receipt with an impossible publication transition", async (t) => {
  const f = adapterFixture(t, {
    publisher: "2",
    baselineSha: "d".repeat(40),
    baselineProtocol: { reader: 2, publisher: 1 },
    acceptedFloor: true,
  });
  const path = join(f.floorDirectory, "delivery-protocol-plan.json"),
    protocolPlan = JSON.parse(readFileSync(path, "utf8"));
  protocolPlan.previous = { reader: 2, publisher: 3 };
  writeFileSync(path, JSON.stringify(protocolPlan));
  const releasePath = join(f.floorDirectory, "release.json"),
    release = JSON.parse(readFileSync(releasePath, "utf8"));
  release.deliveryProtocol.planSha256 = f.hash(protocolPlan);
  writeFileSync(releasePath, JSON.stringify(release));
  await assert.rejects(local.executeLocalDeploy({ identity, proof: f.proof }, f.io), /protocol|publisher|reader/i);
  assert.equal(
    f.calls.some((call) => call.args[1] === "deploy"),
    false,
  );
});
test("real adapter persists a sanitized capture-register diagnostic on registration failure", async (t) => {
  const f = adapterFixture(t, { failRegister: true });
  await assert.rejects(local.executeLocalDeploy({ identity, proof: f.proof }, f.io), /rollback confirmed/);
  const directory = join(f.root, "common/local-releases", identity.releaseId);
  const release = JSON.parse(readFileSync(join(directory, "release.json"), "utf8"));
  assert.equal(release.status, "failure");
  const diagnostic = JSON.parse(readFileSync(join(directory, "capture-register-diagnostic.json"), "utf8"));
  assert.equal(diagnostic.schemaVersion, 1);
  assert.equal(diagnostic.kind, "capture-register-diagnostic");
  assert.equal(diagnostic.releaseId, identity.releaseId);
  assert.equal(diagnostic.substep, "registration-validation");
  assert.equal(diagnostic.category, "d1-unconfirmed");
  assert.equal(diagnostic.cleanup.outcome, "closed");
  assert.equal(diagnostic.release.version_tag, `gh-${sha}`);
  const text = JSON.stringify(diagnostic);
  assert.ok(!text.includes("SENSITIVE"));
  assert.ok(!text.includes("fixture-only"));
  assert.ok(!text.includes("CLOUDFLARE_API_TOKEN"));
});

test("real adapter reconciles failed upload which already activated v2 and restores accepted reader2", async (t) => {
  const f = adapterFixture(t, {
    publisher: "2",
    baselineSha: "d".repeat(40),
    baselineProtocol: { reader: 2, publisher: 1 },
    acceptedFloor: true,
    uploadActivatedFailure: true,
  });
  await assert.rejects(local.executeLocalDeploy({ identity, proof: f.proof }, f.io), /rollback confirmed/);
  assert.equal(f.calls.filter((call) => call.args[1] === "deploy").length, 1);
  assert.equal(f.calls.filter((call) => call.args[1] === "rollback").length, 1);
});
async function restoredReaderFloorFixture(t) {
  const f = adapterFixture(t, {
    publisher: "2",
    baselineSha: "d".repeat(40),
    baselineProtocol: { reader: 2, publisher: 1 },
    acceptedFloor: true,
    uploadActivatedFailure: true,
  });
  const acceptedA = JSON.parse(readFileSync(join(f.floorDirectory, "release.json"), "utf8"));
  assert.equal(acceptedA.status, "success");
  await assert.rejects(local.executeLocalDeploy({ identity, proof: f.proof }, f.io), /rollback confirmed/);
  const releaseB = join(f.root, "common/local-releases", identity.releaseId);
  const failedB = JSON.parse(readFileSync(join(releaseB, "release.json"), "utf8"));
  const restored = JSON.parse(readFileSync(join(releaseB, "rollback-deployment.json"), "utf8"));
  assert.equal(failedB.recovery.rollback, "confirmed");
  assert.equal(restored.versions[0].version_id, acceptedA.version_id);
  assert.notEqual(restored.id, acceptedA.deployment_id);
  assert.deepEqual(f.snapshot(), restored);

  const nextIdentity = {
    ...identity,
    sha: "e".repeat(40),
    prNumber: 334,
    releaseId: "b7343320-4e60-4b18-9568-473f6e4c1990",
    message: `commit=${"e".repeat(40)} source=local pr=https://github.com/isuyee88/keitaro-benchmark-cf/pull/334 release=b7343320-4e60-4b18-9568-473f6e4c1990`,
  };
  const next = local.createLocalDeployIo({
    identity: nextIdentity,
    proof: f.proof,
    root: f.root,
    env: f.env,
    fetchImpl: f.fetchImpl,
    invoke: (program, args, options) =>
      program === "git" && args[0] === "rev-parse" && args[1] === "HEAD"
        ? { status: 0, stdout: nextIdentity.sha }
        : f.invoke(program, args, options),
    api: () => ({ object: { sha: nextIdentity.sha } }),
  });
  return { f, next, acceptedA, releaseB, restored };
}
test("real adapter prepares the next release after an accepted reader2 was restored by a verified rollback deployment", async (t) => {
  const { f, next, acceptedA, restored } = await restoredReaderFloorFixture(t);
  await next.acquireLock();
  try {
    await next.assertPrerequisites();
    await next.assertMain();
    await next.snapshot();
    const plan = await next.lifecycle("prepare");
    assert.equal(plan.previousDeploymentId, restored.id);
    assert.equal(plan.previousVersionId, acceptedA.version_id);
    assert.deepEqual(plan.deliveryProtocol.previous, { reader: 2, publisher: 1 });
    assert.deepEqual(plan.deliveryProtocol.candidate, { reader: 2, publisher: 2 });
    assert.equal(f.calls.filter((call) => call.args[1] === "deploy").length, 1);
  } finally {
    await next.releaseLock();
  }
});
for (const defect of [
  "missing index",
  "unconfirmed rollback",
  "degraded restored health",
  "different restored deployment",
  "different successful floor",
  "different DO boundary",
  "bypass failure archive",
]) {
  test(`real adapter rejects restored reader floor evidence with ${defect}`, async (t) => {
    const { f, next, releaseB, restored } = await restoredReaderFloorFixture(t);
    const path = (name) => join(releaseB, name);
    const read = (name) => JSON.parse(readFileSync(path(name), "utf8"));
    const write = (name, value) => writeFileSync(path(name), JSON.stringify(value));
    const indexPath = join(f.root, "common/local-release-restorations", `${restored.id}.json`);
    if (defect === "missing index") rmSync(indexPath);
    else if (defect === "unconfirmed rollback") {
      const record = read("release.json");
      write("release.json", { ...record, recovery: { ...record.recovery, rollback: "unconfirmed" } });
    } else if (defect === "degraded restored health")
      write("rollback-health.json", { ...read("rollback-health.json"), status: "degraded" });
    else if (defect === "bypass failure archive") {
      const record = read("release.json");
      write("release.json", { ...record, evidenceMode: "bypass" });
    } else {
      const proof = read("rollback-protocol.json");
      if (defect === "different restored deployment")
        proof.restored.deploymentId = "a1343320-4e60-4b18-9568-473f6e4c1990";
      if (defect === "different successful floor") proof.successfulFloorSha256 = "0".repeat(64);
      if (defect === "different DO boundary") {
        const plan = read("do-lifecycle-plan.json");
        plan.previousMigrationTag = "unrelated-migration";
        write("do-lifecycle-plan.json", plan);
        proof.lifecyclePlanSha256 = f.hash(plan);
      }
      write("rollback-protocol.json", proof);
      const index = JSON.parse(readFileSync(indexPath, "utf8"));
      writeFileSync(indexPath, JSON.stringify({ ...index, proofSha256: f.hash(proof) }));
    }
    await next.acquireLock();
    try {
      await next.snapshot();
      await assert.rejects(next.lifecycle("prepare"), /reader floor|rollback archive/i);
      assert.equal(f.calls.filter((call) => call.args[1] === "deploy").length, 1);
    } finally {
      await next.releaseLock();
    }
  });
}
test("adapter rejects changed build before migration and never uploads", async (t) => {
  const f = adapterFixture(t);
  writeFileSync(join(f.root, "dist/index.js"), "changed");
  await assert.rejects(local.executeLocalDeploy({ identity, proof: f.proof }, f.io), /artifact changed/);
  assert.ok(!f.calls.some((call) => call.args.includes("apply") || call.args[1] === "deploy"));
});
for (const [name, patch] of [
  ["dirty checkout", { dirty: true }],
  ["advanced main", { main: "d".repeat(40) }],
])
  test(`adapter blocks ${name} before remote snapshot`, async (t) => {
    const f = adapterFixture(t, patch);
    await assert.rejects(local.executeLocalDeploy({ identity, proof: f.proof }, f.io));
    assert.ok(!f.calls.some((call) => call.args[1] === "deployments"));
  });
for (const field of ["CLOUDFLARE_API_TOKEN", "AUTH_VARS_FILE", "SMOKE_CLICK_FIXTURE_FILE"])
  test(`adapter blocks missing ${field} before any platform call`, async (t) => {
    const f = adapterFixture(t);
    delete f.env[field];
    await assert.rejects(local.executeLocalDeploy({ identity, proof: f.proof }, f.io));
    assert.ok(!f.calls.some((call) => call.args[0].includes("wrangler.js")));
  });
test("adapter rejects partial strict verification and confirms safe rollback", async (t) => {
  const f = adapterFixture(t, { status: "PARTIAL — passed=4 failed=0 skipped=4" });
  await assert.rejects(local.executeLocalDeploy({ identity, proof: f.proof }, f.io), /rollback confirmed/);
  assert.equal(f.calls.filter((call) => call.args[1] === "rollback").length, 1);
  assert.ok(existsSync(join(f.root, "common/local-releases", identity.releaseId, "rollback-deployment.json")));
});
for (const [name, patch] of [
  ["non-200 health", { healthStatus: 503 }],
  ["degraded service", { healthPatch: { status: "degraded" } }],
  ["wrong environment", { healthPatch: { environment: "local-dev" } }],
  ["unreachable database", { healthPatch: { db: "unreachable" } }],
  ["missing database version", { healthPatch: { db: "" } }],
  ["wrong edge version", { healthPatch: { cloudflareVersion: { id: "c1343320-4e60-4b18-9568-473f6e4c1990" } } }],
]) {
  test(`rollback requires healthy restored edge: ${name}`, async (t) => {
    const f = adapterFixture(t, { status: "PARTIAL — passed=4 failed=0 skipped=4", ...patch });
    await assert.rejects(local.executeLocalDeploy({ identity, proof: f.proof }, f.io), /recovery=manual/);
    const record = JSON.parse(
      readFileSync(join(f.root, "common/local-releases", identity.releaseId, "release.json"), "utf8"),
    );
    assert.equal(record.recovery.action, "manual");
    assert.notEqual(record.recovery.rollback, "confirmed");
    assert.equal(f.calls.filter((call) => call.args[0].includes("prod-verify")).length, 1);
  });
}
test("adapter command failures withhold sensitive tool output", async (t) => {
  const f = adapterFixture(t, { failCommand: "d1-drift-check" });
  await assert.rejects(
    local.executeLocalDeploy({ identity, proof: f.proof }, f.io),
    (error) => !error.message.includes("SENSITIVE") && error.message.includes("before upload"),
  );
});
test("lock is shared and never replaced by a second publisher", async (t) => {
  const f = adapterFixture(t);
  await f.io.acquireLock();
  const second = local.createLocalDeployIo({
    identity: { ...identity, releaseId: "a7343320-4e60-4b18-9568-473f6e4c1990" },
    proof: f.proof,
    root: f.root,
    env: f.env,
    invoke: (program, args) => ({ status: 0, stdout: args[1] === "--git-common-dir" ? join(f.root, "common") : "" }),
    api: () => {},
  });
  await assert.rejects(second.acquireLock(), /repository lock/);
  assert.equal(
    JSON.parse(readFileSync(join(f.root, "common/local-release.lock/owner.json"), "utf8")).releaseId,
    identity.releaseId,
  );
  await f.io.releaseLock();
});

test("newly acquired lock is cleaned when evidence-directory initialization fails", async (t) => {
  const f = adapterFixture(t);
  mkdirSync(join(f.root, "common/local-releases"));
  const collision = join(f.root, "common/local-releases", identity.releaseId);
  writeFileSync(collision, "existing evidence must remain");
  await assert.rejects(f.io.acquireLock());
  assert.equal(existsSync(join(f.root, "common/local-release.lock")), false);
  assert.equal(readFileSync(collision, "utf8"), "existing evidence must remain");
});

test("newly acquired lock is cleaned when owner-file initialization fails", async (t) => {
  const f = adapterFixture(t, {
    writeFile: (path, value) => {
      if (path.endsWith("owner.json")) {
        writeFileSync(path, "partial-owner-record");
        throw new Error("simulated owner write failure");
      }
      writeFileSync(path, value);
    },
  });
  await assert.rejects(f.io.acquireLock());
  assert.equal(existsSync(join(f.root, "common/local-release.lock")), false);
});
test("artifact hashing rejects empty directories", (t) => {
  const f = adapterFixture(t);
  assert.match(local.builtArtifactSha256(f.root), /^[a-f0-9]{64}$/);
  const empty = mkdtempSync(join(tmpdir(), "artifact-empty-"));
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  mkdirSync(join(empty, "dist"));
  assert.throws(() => local.builtArtifactSha256(empty), /empty/);
});

test("default deployment smoke skips auth/click and its exact source archive becomes a reader floor", async (t) => {
  const f = adapterFixture(t, { smoke: true });
  delete f.env.AUTH_VARS_FILE;
  delete f.env.SMOKE_CLICK_FIXTURE_FILE;
  const result = await local.executeLocalDeploy({ identity, proof: f.proof }, f.io);
  assert.equal(result.status, "success");
  assert.equal(f.calls.filter((c) => c.args[1] === "deploy").length, 1);
  assert.ok(!f.calls.some((c) => c.program !== "git" && String(c.args[0]).includes("prod-verify")));
  const directory = join(f.root, "common/local-releases", identity.releaseId),
    read = (path) => JSON.parse(readFileSync(path, "utf8"));
  const verification = read(join(directory, "verification.json"));
  assert.equal(verification.profile, "deployment-smoke");
  assert.equal(verification.passed, 4);
  const { createAcceptedReaderFloor } = await import("./local-reader-floor.mjs");
  const sourceProtocol = () =>
    deliveryProtocolSource(
      readFileSync(new URL("../../../shared/landing-delivery-release.ts", import.meta.url), "utf8"),
      readFileSync(new URL("../../../src/routes/health.ts", import.meta.url), "utf8"),
      f.config,
    );
  const floor = createAcceptedReaderFloor({
    common: join(f.root, "common"),
    readJson: read,
    sourceProtocol,
    gitRead: (args) => f.invoke("git", args).stdout,
  });
  const plan = { baseSha: identity.sha, baseTree: identity.tree };
  assert.match(floor(plan, verification.target, sourceProtocol()), /^[a-f0-9]{64}$/);
  const releasePath = join(directory, "release.json");
  const strictRelease = read(releasePath);
  writeFileSync(releasePath, JSON.stringify({ ...strictRelease, evidenceMode: "bypass" }));
  assert.throws(() => floor(plan, verification.target, sourceProtocol()), /reader floor/);
  writeFileSync(releasePath, JSON.stringify(strictRelease));
  const verificationPath = join(directory, "verification.json");
  const sourcePath = join(directory, "local-source-evidence.json");
  const source = read(sourcePath);
  writeFileSync(verificationPath, JSON.stringify({ status: "all-passed", passed: 8, failed: 0, skipped: 0 }));
  assert.match(floor(plan, verification.target, sourceProtocol()), /^[a-f0-9]{64}$/);
  writeFileSync(sourcePath, JSON.stringify({ ...source, stage: { ...source.stage, mode: "remote-preview" } }));
  assert.throws(() => floor(plan, verification.target, sourceProtocol()), /reader floor verification is incomplete/);
  rmSync(sourcePath);
  assert.match(floor(plan, verification.target, sourceProtocol()), /^[a-f0-9]{64}$/);
  writeFileSync(releasePath, JSON.stringify({ ...strictRelease, stageMode: "remote-preview" }));
  assert.throws(() => floor(plan, verification.target, sourceProtocol()), /reader floor verification is incomplete/);
  writeFileSync(releasePath, JSON.stringify(strictRelease));
  writeFileSync(sourcePath, JSON.stringify(source));
  const bad = structuredClone(verification);
  bad.source.stageHead = "0".repeat(40);
  writeFileSync(join(directory, "verification.json"), JSON.stringify(bad));
  assert.throws(() => floor(plan, verification.target, sourceProtocol()), /reader floor/);
});
