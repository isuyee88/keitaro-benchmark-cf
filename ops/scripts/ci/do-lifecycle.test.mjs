import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const implementation = await import("./do-lifecycle.mjs").catch((error) => {
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
  return {};
});
const call = (name, ...args) => {
  assert.equal(typeof implementation[name], "function", `Missing lifecycle helper: ${name}`);
  return implementation[name](...args);
};
const baseSha = "a".repeat(40),
  candidateSha = "b".repeat(40);
const baseTree = "c".repeat(40),
  candidateTree = "d".repeat(40);
const previous = "11111111-1111-4111-8111-111111111111",
  next = "22222222-2222-4222-8222-222222222222";
const deploymentId = "33333333-3333-4333-8333-333333333333";
const accountId = "1".repeat(32);
const releaseId = "55555555-5555-4555-8555-555555555555";
const localMessage = (sha = baseSha) =>
  `commit=${sha} source=local pr=https://github.com/isuyee88/keitaro-benchmark-cf/pull/309 release=${releaseId}`;
const binding = { name: "UNIQUE_DO", class_name: "UniqueShard" };
const addedBinding = { name: "CLICK_CONTEXT_DO", class_name: "ClickContextShard" };
const v2 = { tag: "v2-do", new_sqlite_classes: ["UniqueShard"] };
const v3 = { tag: "v3-click-context", new_sqlite_classes: ["ClickContextShard"] };
const baseConfig = {
  name: "keitaro-benchmark-cf",
  main: "src/index.ts",
  vars: { keep: "same" },
  migrations: [v2],
  durable_objects: { bindings: [binding] },
  previews: { durable_objects: { bindings: [binding] }, vars: { ENVIRONMENT: "preview" } },
};
const stub =
  'import { DurableObject } from "cloudflare:workers";\n\n/** Dormant compatibility namespace. Business capture is enabled in a later release. */\nexport class ClickContextShard extends DurableObject {\n  async alarm(): Promise<void> {\n    // Keep existing records intact if a later feature release is rolled back here.\n  }\n}\n';
const baseIndex = 'import { UniqueShard } from "./durable/UniqueShard";\nexport { UniqueShard };\n';
const newIndex =
  'import { UniqueShard } from "./durable/UniqueShard";\nimport { ClickContextShard } from "./durable/ClickContextShard";\nexport { UniqueShard, ClickContextShard };\n';
function input(bootstrap = false) {
  return {
    baseSha,
    candidateSha,
    baseTree,
    candidateTree,
    baseIsAncestor: true,
    baseConfig: structuredClone(baseConfig),
    candidateConfig: bootstrap
      ? {
          ...structuredClone(baseConfig),
          migrations: [v2, v3],
          durable_objects: { bindings: [binding, addedBinding] },
          previews: { ...baseConfig.previews, durable_objects: { bindings: [binding, addedBinding] } },
        }
      : structuredClone(baseConfig),
    changedPaths: bootstrap
      ? ["wrangler.jsonc", "src/index.ts", "src/durable/ClickContextShard.ts"]
      : ["src/routes/click.ts"],
    baseFiles: { "src/index.ts": baseIndex },
    candidateFiles: { "src/index.ts": newIndex, "src/durable/ClickContextShard.ts": stub },
    remote: {
      accountId,
      workerName: "keitaro-benchmark-cf",
      versionId: previous,
      deploymentId,
      migrationTag: "v2-do",
      versionTag: `gh-${baseSha}`,
    },
  };
}
function remote(plan, extra = {}) {
  return {
    accountId,
    workerName: "keitaro-benchmark-cf",
    migrationTag: plan.candidateMigrationTag,
    versionId: next,
    deploymentId,
    versionTag: `gh-${candidateSha}`,
    versionMessage: "exact-run",
    ...extra,
  };
}

describe("DO lifecycle release plan", () => {
  it("requires an exported const compiled Landing reader rather than a mutable declaration", () => {
    const health =
      'import { landingDeliveryProtocol } from "../../shared/landing-delivery-release"; const result={landingDeliveryProtocol:landingDeliveryProtocol(c.env)};';
    assert.throws(
      () =>
        call("deliveryProtocolSource", "export let LANDING_DELIVERY_READER = 2;", health, {
          vars: { LANDING_DELIVERY_PUBLISHER: "1" },
        }),
      /compiled constant/,
    );
  });
  it("requires an already deployed reader before enabling Landing v2 publication", () => {
    assert.equal(typeof implementation.planDeliveryProtocol, "function");
    assert.throws(
      () => implementation.planDeliveryProtocol({ reader: 1, publisher: 1 }, { reader: 2, publisher: 2 }),
      /reader|publisher|protocol/i,
    );
    assert.deepEqual(implementation.planDeliveryProtocol({ reader: 1, publisher: 1 }, { reader: 2, publisher: 1 }), {
      previous: { reader: 1, publisher: 1 },
      candidate: { reader: 2, publisher: 1 },
      rollbackAllowed: true,
    });
    assert.equal(
      implementation.planDeliveryProtocol({ reader: 2, publisher: 1 }, { reader: 2, publisher: 2 }).rollbackAllowed,
      true,
    );
  });
  it("rejects reader downgrade and malformed publication declarations", () => {
    assert.equal(typeof implementation.planDeliveryProtocol, "function");
    for (const value of [{ reader: 1, publisher: 1 }, { reader: 2, publisher: 3 }, { reader: "2", publisher: 2 }, null])
      assert.throws(() => implementation.planDeliveryProtocol({ reader: 2, publisher: 2 }, value));
  });
  it("checks actual health version and code protocol rather than trusting a publisher marker", () => {
    assert.equal(typeof implementation.verifyDeliveryProtocolHealth, "function");
    const body = {
      status: "ok",
      environment: "prod",
      db: "1.4",
      cloudflareVersion: { id: previous, tag: `gh-${baseSha}` },
      landingDeliveryProtocol: { reader: 2, publisher: 1 },
    };
    assert.deepEqual(
      implementation.verifyDeliveryProtocolHealth(body, previous, `gh-${baseSha}`, { reader: 2, publisher: 1 }),
      { reader: 2, publisher: 1 },
    );
    for (const changed of [
      { landingDeliveryProtocol: undefined },
      { landingDeliveryProtocol: { reader: 1, publisher: 1 } },
      { cloudflareVersion: { id: next, tag: `gh-${candidateSha}` } },
      { environment: "preview" },
    ])
      assert.throws(() =>
        implementation.verifyDeliveryProtocolHealth({ ...body, ...changed }, previous, `gh-${baseSha}`, {
          reader: 2,
          publisher: 1,
        }),
      );
  });
  it("permits ordinary releases only with identical lifecycle and the matching live tag", () => {
    const value = call("planLifecycle", input());
    assert.equal(value.mode, "ordinary");
    assert.equal(value.rollbackAllowed, true);
    assert.equal(value.baseSha, baseSha);
    assert.equal(value.candidateTree, candidateTree);
    assert.match(value.lifecycleFingerprint, /^[a-f0-9]{64}$/);
  });
  it("permits only the dormant exact v2 to v3 bootstrap and forbids pre-v3 rollback", () => {
    const value = call("planLifecycle", input(true));
    assert.equal(value.mode, "bootstrap");
    assert.equal(value.rollbackAllowed, false);
    assert.equal(value.previousMigrationTag, "v2-do");
    assert.equal(value.candidateMigrationTag, "v3-click-context");
  });
  for (const change of [
    (v) => {
      v.remote.migrationTag = "v3-click-context";
    },
    (v) => {
      v.remote.versionTag = "gh-unknown";
    },
    (v) => {
      v.remote.workerName = "other";
    },
    (v) => {
      v.remote.accountId = "invalid";
    },
    (v) => {
      v.baseIsAncestor = false;
    },
    (v) => {
      v.candidateSha = "short";
    },
    (v) => {
      v.candidateConfig.migrations = [v2, { tag: "v4", deleted_classes: ["UniqueShard"] }];
    },
    (v) => {
      v.candidateConfig.durable_objects.bindings = [];
    },
    (v) => {
      v.candidateConfig.previews.durable_objects.bindings = [];
    },
  ])
    it("fails closed for unknown identity, lineage or lifecycle mutation", () => {
      const value = input();
      change(value);
      assert.throws(() => call("planLifecycle", value));
    });
  for (const change of [
    (v) => {
      v.changedPaths.push("src/routes/click.ts");
    },
    (v) => {
      v.changedPaths.push("migrations/0046_conversion_click_context.sql");
    },
    (v) => {
      v.changedPaths.push("ops/unreviewed.mjs");
    },
    (v) => {
      v.changedPaths.push("web/src/pages/ClickLog.tsx");
    },
    (v) => {
      v.candidateFiles["src/durable/ClickContextShard.ts"] = stub.replace(
        "// Keep",
        "await this.ctx.storage.deleteAll(); // Keep",
      );
    },
    (v) => {
      v.candidateFiles["src/index.ts"] += "fetch('https://example.com');\n";
    },
    (v) => {
      v.candidateConfig.vars.CLICK_CONTEXT_CLEANUP_ENABLED = "true";
    },
    (v) => {
      v.candidateConfig.previews.vars.ENVIRONMENT = "prod";
    },
    (v) => {
      v.candidateConfig.migrations[1] = { ...v3, deleted_classes: ["UniqueShard"] };
    },
    (v) => {
      v.candidateConfig.durable_objects.bindings[1] = { ...addedBinding, script_name: "another-worker" };
    },
    (v) => {
      v.changedPaths.push("worker-configuration.d.ts");
      v.candidateFiles["worker-configuration.d.ts"] = "declare const unsafe: any";
    },
  ])
    it("rejects bootstrap mixed business changes, active stub or widened config/types", () => {
      const value = input(true);
      change(value);
      assert.throws(() => call("planLifecycle", value));
    });
  it("accepts specifically reviewed ops paths but not an entire ops directory", () => {
    const value = input(true);
    value.changedPaths.push(
      "ops/scripts/dev/prod-smoke.mjs",
      ".github/workflows/deploy.yml",
      "ops/scripts/ci/do-lifecycle.test.mjs",
      "ops/scripts/ci/release-evidence.mjs",
      "ops/scripts/dev/local-deploy.mjs",
      "ops/scripts/dev/local-deploy.test.mjs",
      "ops/scripts/dev/local-release-evidence.mjs",
      "ops/scripts/dev/local-release-evidence.test.mjs",
      "ops/scripts/dev/stage-verify.mjs",
      "ops/scripts/dev/stage-verify.test.mjs",
    );
    assert.equal(call("planLifecycle", value).mode, "bootstrap");
  });
  it("does not mutate supplied configurations", () => {
    const value = input(true),
      before = JSON.stringify(value);
    call("planLifecycle", value);
    assert.equal(JSON.stringify(value), before);
  });
});

describe("DO lifecycle failure recovery", () => {
  it("ordinary exact release can roll back within one migration boundary", () => {
    const plan = call("planLifecycle", input());
    assert.equal(call("recoveryDecision", plan, remote(plan), "exact-run").action, "rollback");
  });
  it("ordinary unchanged active version needs no version switch", () => {
    const plan = call("planLifecycle", input());
    assert.equal(
      call("recoveryDecision", plan, remote(plan, { versionId: previous, versionTag: `gh-${baseSha}` }), "exact-run")
        .action,
      "none",
    );
  });
  for (const change of [
    { migrationTag: "unknown" },
    { versionMessage: "other-run" },
    { versionTag: `gh-${"f".repeat(40)}` },
    { accountId: "2".repeat(32) },
    { versionId: "bad" },
  ])
    it("ordinary recovery never rolls back unproven migration/account/run state", () => {
      const plan = call("planLifecycle", input());
      assert.equal(call("recoveryDecision", plan, remote(plan, change), "exact-run").action, "manual");
    });
  it("bootstrap with new migration and old active code requires forward recovery", () => {
    const plan = call("planLifecycle", input(true));
    assert.equal(
      call("recoveryDecision", plan, remote(plan, { versionId: previous, versionTag: `gh-${baseSha}` }), "exact-run")
        .action,
      "forward",
    );
  });
  it("bootstrap activated version still cannot rollback pre-v3", () => {
    const plan = call("planLifecycle", input(true));
    assert.equal(call("recoveryDecision", plan, remote(plan), "exact-run").action, "forward");
  });
  it("bootstrap unknown remote state requires forward reconciliation", () => {
    const plan = call("planLifecycle", input(true));
    assert.equal(call("recoveryDecision", plan, null, "exact-run").action, "forward");
  });
  it("bootstrap whose actual migration and version both stayed old needs no rollback", () => {
    const plan = call("planLifecycle", input(true));
    assert.equal(
      call(
        "recoveryDecision",
        plan,
        remote(plan, { versionId: previous, versionTag: `gh-${baseSha}`, migrationTag: "v2-do" }),
        "exact-run",
      ).action,
      "none",
    );
  });
});

// Full publication ordering is exercised by local-deploy.test.mjs through injected IO.
// These lifecycle tests prove the underlying decisions and actual artifact guards.

describe("live lifecycle adapter", () => {
  const message = `commit=${baseSha} run=https://github.com/isuyee88/keitaro-benchmark-cf/actions/runs/123`;
  function adapters(extra = {}) {
    const calls = [];
    return {
      calls,
      accountId,
      token: "fixture-secret",
      fetchImpl: async (url, options) => {
        calls.push({ url, options });
        return {
          status: 200,
          json: async () => ({
            success: true,
            result: { default_environment: { script: { migration_tag: "v3-click-context" } } },
          }),
        };
      },
      run: async (args) =>
        args[0] === "deployments"
          ? { id: deploymentId, versions: [{ version_id: previous, percentage: 100 }] }
          : { id: previous, annotations: { "workers/tag": `gh-${baseSha}`, "workers/message": message } },
      ...extra,
    };
  }
  it("reads the service migration tag independently of the old active version", async () => {
    const io = adapters();
    const value = await call("inspectRemoteState", io);
    assert.equal(value.migrationTag, "v3-click-context");
    assert.equal(value.versionId, previous);
    assert.equal(
      io.calls[0].url,
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/services/keitaro-benchmark-cf`,
    );
    assert.equal(io.calls[0].options.redirect, "error");
    assert.ok(io.calls[0].options.signal instanceof AbortSignal);
    assert.equal(JSON.stringify(value).includes("fixture-secret"), false);
  });
  it("keeps the actual migration fact while replacing untrusted annotations with null", async () => {
    const io = adapters();
    const run = io.run;
    io.run = async (args) =>
      args[0] === "versions"
        ? { id: previous, annotations: { "workers/tag": "foreign", "workers/message": "`injection` SECRET" } }
        : run(args);
    const value = await call("inspectRemoteState", io);
    assert.equal(value.migrationTag, "v3-click-context");
    assert.equal(value.versionTag, null);
    assert.equal(value.versionMessage, null);
  });
  it("accepts explicit local provenance without an invented Actions run", async () => {
    const io = adapters();
    const run = io.run;
    io.run = async (args) =>
      args[0] === "versions"
        ? { id: previous, annotations: { "workers/tag": `gh-${baseSha}`, "workers/message": localMessage() } }
        : run(args);
    const value = await call("inspectRemoteState", io);
    assert.equal(value.versionTag, `gh-${baseSha}`);
    assert.equal(value.versionMessage, localMessage());
  });
  it("does not trust an otherwise valid provenance message belonging to another commit", async () => {
    const io = adapters();
    const run = io.run;
    io.run = async (args) =>
      args[0] === "versions"
        ? { id: previous, annotations: { "workers/tag": `gh-${candidateSha}`, "workers/message": message } }
        : run(args);
    const value = await call("inspectRemoteState", io);
    assert.equal(value.versionMessage, null);
  });
  for (const bad of [
    null,
    {},
    { success: false },
    { success: true, result: { default_environment: { script: { migration_tag: "v3\ninjection" } } } },
  ])
    it("fails closed on incomplete or unsafe service lifecycle data", async () => {
      const io = adapters({ fetchImpl: async () => ({ status: 200, json: async () => bad }) });
      await assert.rejects(() => call("inspectRemoteState", io));
    });
  it("rejects an unavailable service and mismatched version snapshot", async () => {
    await assert.rejects(() => call("inspectRemoteState", adapters({ fetchImpl: async () => ({ status: 403 }) })));
    const io = adapters();
    const run = io.run;
    io.run = async (args) => (args[0] === "versions" ? { id: next } : run(args));
    await assert.rejects(() => call("inspectRemoteState", io));
    await assert.rejects(() => call("inspectRemoteState", adapters({ accountId: "wrong" })));
  });
});

describe("explicit secret successor provenance", () => {
  const referenceVersionId = "66666666-6666-4666-8666-666666666666";
  const tag = `gh-${baseSha}`;
  const message = `commit=${baseSha} run=https://github.com/isuyee88/keitaro-benchmark-cf/actions/runs/123`;
  function fixture() {
    const resources = {
      script: {
        etag: "a".repeat(64),
        handlers: ["fetch", "scheduled"],
        named_handlers: [],
        last_deployed_from: "wrangler",
      },
      script_runtime: {
        migration_tag: "v2-do",
        compatibility_date: "2026-11-01",
        compatibility_flags: ["nodejs_compat"],
        assets: { not_found_handling: "single-page-application" },
      },
      bindings: [
        { name: "DB", type: "d1", id: "database-one" },
        { name: "SETTING", type: "plain_text", text: "keep" },
        { name: "KEY", type: "secret_text", text: "never-return-old-secret" },
      ],
      future_resource: { must_match: true },
    };
    const reference = {
      id: referenceVersionId,
      metadata: { created_on: "2026-11-12T15:33:35.000Z" },
      annotations: { "workers/tag": tag, "workers/message": message },
      resources: structuredClone(resources),
    };
    const current = {
      id: previous,
      metadata: { created_on: "2026-11-12T15:47:35.000Z" },
      annotations: { "workers/triggered_by": "secret" },
      resources: structuredClone(resources),
    };
    current.resources.bindings = [
      ...current.resources.bindings.filter((binding) => binding.type !== "secret_text"),
      { name: "NEW_KEY", type: "secret_text", text: "never-return-new-secret" },
    ];
    const reads = [];
    const io = {
      accountId,
      token: "fixture-token",
      baselineVersionId: referenceVersionId,
      fetchImpl: async () => ({
        status: 200,
        json: async () => ({ success: true, result: { default_environment: { script: { migration_tag: "v2-do" } } } }),
      }),
      run: async (args) => {
        reads.push(args);
        if (args[0] === "deployments")
          return { id: deploymentId, versions: [{ version_id: previous, percentage: 100 }] };
        return structuredClone(args[2] === referenceVersionId ? reference : current);
      },
    };
    return { io, current, reference, reads };
  }
  it("proves an explicitly selected older code identity while preserving missing real version annotations", async () => {
    const f = fixture();
    f.current.resources.bindings.reverse();
    f.current.annotations["workers/tag"] = null;
    f.current.annotations["workers/message"] = "";
    const before = JSON.stringify(f.current);
    const actual = await call("inspectRemoteState", f.io);
    assert.equal(actual.versionId, previous);
    assert.equal(actual.versionTag, null);
    assert.equal(actual.versionMessage, null);
    assert.equal(actual.codeProvenance.source, "secret-successor");
    assert.equal(actual.codeProvenance.referenceVersionId, referenceVersionId);
    assert.equal(actual.codeProvenance.tag, tag);
    assert.equal(actual.codeProvenance.message, message);
    assert.match(actual.codeProvenance.fingerprint, /^[a-f0-9]{64}$/);
    assert.equal(JSON.stringify(actual).includes("never-return"), false);
    assert.equal(JSON.stringify(f.current), before);
    assert.equal(f.reads.filter((args) => args[0] === "versions").length, 2);
  });
  for (const change of [
    (f) => {
      f.current.annotations["workers/triggered_by"] = "upload";
    },
    (f) => {
      f.current.annotations["workers/tag"] = "foreign";
    },
    (f) => {
      f.current.annotations["workers/message"] = "unproven";
    },
    (f) => {
      f.io.baselineVersionId = "bad";
    },
    (f) => {
      f.reference.id = next;
    },
    (f) => {
      f.reference.annotations["workers/message"] = localMessage(candidateSha);
    },
    (f) => {
      f.reference.metadata.created_on = f.current.metadata.created_on;
    },
    (f) => {
      f.reference.metadata.created_on = "invalid";
    },
    (f) => {
      f.reference.metadata.created_on = 1;
    },
    (f) => {
      f.current.metadata.created_on = "invalid";
    },
    (f) => {
      f.current.resources.script.etag = "b".repeat(64);
    },
    (f) => {
      f.current.resources.script.etag = "";
      f.reference.resources.script.etag = "";
    },
    (f) => {
      f.current.resources.script_runtime.compatibility_date = "2026-11-02";
    },
    (f) => {
      f.current.resources.script_runtime.assets.not_found_handling = "404-page";
    },
    (f) => {
      f.current.resources.bindings[0].id = "database-two";
    },
    (f) => {
      f.current.resources.bindings[1].text = "changed";
    },
    (f) => {
      f.current.resources.bindings.push({ name: "NEW_KV", type: "kv_namespace", namespace_id: "other" });
    },
    (f) => {
      f.current.resources.bindings.push({ name: "DB", type: "secret_text" });
    },
    (f) => {
      f.current.resources.future_resource.must_match = false;
    },
    (f) => {
      delete f.current.resources.future_resource;
    },
    (f) => {
      f.current.resources.new_unknown_resource = {};
    },
    (f) => {
      f.current.resources.bindings = null;
    },
    (f) => {
      f.current.resources.script = null;
    },
    (f) => {
      f.current.resources.script_runtime = {};
      f.reference.resources.script_runtime = {};
    },
    (f) => {
      f.current.resources.bindings[0].name = "";
    },
    (f) => {
      f.current.resources.bindings[0].type = "";
    },
    (f) => {
      f.reference.resources.bindings.push({ name: "KEY", type: "secret_text" });
    },
    (f) => {
      f.io.baselineVersionId = previous;
    },
    (f) => {
      f.io.baselineVersionId += "\n";
      f.reference.id = f.io.baselineVersionId;
    },
  ])
    it("rejects every unproven source, resource difference or invalid reference", async () => {
      const f = fixture();
      change(f);
      await assert.rejects(() => call("inspectRemoteState", f.io));
    });
  it("does not use the selected baseline for a normally tagged release or infer one without an explicit selection", async () => {
    const f = fixture();
    f.current.annotations = { "workers/tag": tag, "workers/message": message };
    f.io.baselineVersionId = "ignored-for-a-proven-tagged-release";
    const actual = await call("inspectRemoteState", f.io);
    assert.equal(actual.versionTag, tag);
    assert.equal(actual.codeProvenance ?? null, null);
    assert.equal(f.reads.filter((args) => args[0] === "versions").length, 1);
    const unknown = fixture();
    delete unknown.io.baselineVersionId;
    const missing = await call("inspectRemoteState", unknown.io);
    assert.equal(missing.codeProvenance ?? null, null);
    assert.equal(missing.versionTag, null);
  });
  it("plans the actual untagged version and binds the same proof to the pre-upload recheck", async () => {
    const f = fixture();
    const proven = await call("inspectRemoteState", f.io);
    const source = input();
    source.remote = proven;
    const plan = call("planLifecycle", source);
    assert.equal(plan.previousVersionId, previous);
    assert.equal(plan.previousVersionTag, null);
    assert.deepEqual(plan.previousCodeProvenance, proven.codeProvenance);
    const files = new Map([
      ["do-lifecycle-plan.json", plan],
      ["do-lifecycle-artifact.json", { artifactSha256: "unchanged" }],
    ]);
    const io = {
      identity: { sha: candidateSha, tree: candidateTree },
      accountId,
      file: (name) => name,
      readJson: (name) => structuredClone(files.get(name)),
      writeJson: (name, value) => files.set(name, structuredClone(value)),
      output: () => {},
      artifactManifest: () => ({ artifactSha256: "unchanged" }),
      remoteState: async () => structuredClone(proven),
      git: (args) => {
        if (args[0] === "merge-base") return "";
        if (args[0] === "diff") return source.changedPaths.join("\n");
        if (args[0] === "rev-parse") return baseTree;
        if (args[0] === "show" && args[1].endsWith(":wrangler.jsonc")) return JSON.stringify(baseConfig);
        if (args[0] === "show" && args[1].endsWith(":src/index.ts")) return baseIndex;
        throw new Error("Unexpected Git read");
      },
    };
    files.set("previous-deployment.json", { id: deploymentId, versions: [{ version_id: previous, percentage: 100 }] });
    await call("executeLifecycle", "prepare", io);
    assert.deepEqual(files.get("do-lifecycle-plan.json").previousCodeProvenance, proven.codeProvenance);
    await call("executeLifecycle", "before-upload", io);
    proven.codeProvenance.fingerprint = "f".repeat(64);
    await assert.rejects(() => call("executeLifecycle", "before-upload", io), /Production state changed/);
  });
  it("rejects malformed proof before planning and does not call a changed proof an unchanged recovery", async () => {
    const proven = await call("inspectRemoteState", fixture().io);
    const source = { ...input(), remote: proven };
    const plan = call("planLifecycle", source);
    assert.equal(call("recoveryDecision", plan, proven, "unused").action, "none");
    for (const changed of [
      { source: "unproven" },
      { referenceVersionId: previous },
      { referenceVersionId: "bad" },
      { fingerprint: "bad" },
      { fingerprint: proven.codeProvenance.fingerprint + "\n" },
      { tag: `gh-${candidateSha}` },
      { message: "bad" },
    ]) {
      const current = { ...proven, codeProvenance: { ...proven.codeProvenance, ...changed } };
      assert.throws(() => call("planLifecycle", { ...source, remote: current }));
      assert.equal(call("recoveryDecision", plan, current, "unused").action, "manual");
    }
    assert.throws(() => call("planLifecycle", { ...source, remote: { ...proven, versionTag: tag } }));
  });
});

describe("bypass release provenance", () => {
  it("admits a tag-only floor only when bypass is explicit", async () => {
    const remote = { versionTag: `gh-${baseSha}`, versionMessage: null };
    assert.equal(await call("resolveReleaseProvenance", remote), null);
    assert.deepEqual(await call("resolveReleaseProvenance", remote, { bypass: true }), {
      source: "local",
      sha: baseSha,
      prNumber: null,
      releaseId: null,
      bypass: true,
    });
    assert.equal(
      await call("resolveReleaseProvenance", { versionTag: "gh-short", versionMessage: null }, { bypass: true }),
      null,
    );
  });
});

describe("explicit release provenance", () => {
  it("refuses the removed Actions CLI instead of silently reporting an operation as passed", () => {
    const result = spawnSync(process.execPath, ["ops/scripts/ci/do-lifecycle.mjs", "prepare"], {
      cwd: fileURLToPath(new URL("../../../", import.meta.url)),
      encoding: "utf8",
      shell: false,
      windowsHide: true,
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /guarded local release entry/);
  });
  it("parses only the repository Actions identity or its exact local PR identity", () => {
    assert.deepEqual(call("parseReleaseProvenance", `gh-${baseSha}`, localMessage()), {
      source: "local",
      sha: baseSha,
      prNumber: 309,
      releaseId,
    });
    assert.deepEqual(
      call(
        "parseReleaseProvenance",
        `gh-${baseSha}`,
        `commit=${baseSha} run=https://github.com/isuyee88/keitaro-benchmark-cf/actions/runs/123`,
      ),
      { source: "actions", sha: baseSha, runId: "123" },
    );
  });
  it("rejects missing, foreign, mismatched, malformed and suffixed provenance", () => {
    for (const [tag, message] of [
      [null, localMessage()],
      [`gh-${candidateSha}`, localMessage()],
      [`gh-${baseSha}`, localMessage().replace("isuyee88/", "foreign/")],
      [`gh-${baseSha}`, localMessage().replace("/309 ", "/0 ")],
      [`gh-${baseSha}`, localMessage().replace(releaseId, "bad")],
      [`gh-${baseSha}`, localMessage() + "\nunsafe"],
      [`gh-${baseSha}`, localMessage() + "\n"],
      [`gh-${baseSha}`, `commit=${baseSha} run=https://github.com/isuyee88/keitaro-benchmark-cf/actions/runs/123\r`],
      [`gh-${baseSha}`, `commit=${baseSha} run=https://github.com/isuyee88/keitaro-benchmark-cf/actions/runs/`],
      [
        `gh-${baseSha}`,
        `commit=${baseSha} run=https://github.com/isuyee88/keitaro-benchmark-cf/actions/runs/123 extra=1`,
      ],
    ])
      assert.equal(call("parseReleaseProvenance", tag, message), null);
  });
  it("creates a local identity only for a clean exact checkout without reading runner environment", () => {
    const gitRead = (args) => (args[0] === "status" ? "" : args[1] === "HEAD" ? candidateSha : candidateTree);
    assert.deepEqual(
      call(
        "createLocalLifecycleIdentity",
        { sha: candidateSha, tree: candidateTree, prNumber: 309, releaseId },
        gitRead,
      ),
      {
        sha: candidateSha,
        tree: candidateTree,
        message: localMessage(candidateSha),
      },
    );
    for (const changed of [
      { sha: "short" },
      { tree: "short" },
      { prNumber: 0 },
      { prNumber: 1.5 },
      { releaseId: "bad" },
    ])
      assert.throws(() =>
        call(
          "createLocalLifecycleIdentity",
          { sha: candidateSha, tree: candidateTree, prNumber: 309, releaseId, ...changed },
          gitRead,
        ),
      );
    assert.throws(() =>
      call(
        "createLocalLifecycleIdentity",
        { sha: candidateSha, tree: candidateTree, prNumber: 309, releaseId },
        () => "dirty",
      ),
    );
    assert.throws(() =>
      call(
        "createLocalLifecycleIdentity",
        { sha: candidateSha, tree: candidateTree, prNumber: 309, releaseId },
        (args) => (args[0] === "status" ? "" : baseSha),
      ),
    );
  });
});

describe("exact built artifact evidence", () => {
  function fixture(t) {
    const dir = mkdtempSync(join(tmpdir(), "do-lifecycle-test-"));
    // Test-created local directory only; no project or remote data is removed.
    t.after(() => {
      assert.ok(resolve(dir).startsWith(resolve(tmpdir()) + "\\") || resolve(dir).startsWith(resolve(tmpdir()) + "/"));
      rmSync(dir, { recursive: true, force: true });
    });
    mkdirSync(join(dir, "dist", "worker"), { recursive: true });
    mkdirSync(join(dir, ".wrangler", "deploy"), { recursive: true });
    writeFileSync(join(dir, "dist", "worker", "index.js"), "export default {};\n");
    writeFileSync(join(dir, "dist", "worker", "wrangler.json"), JSON.stringify(baseConfig));
    writeFileSync(
      join(dir, ".wrangler", "deploy", "config.json"),
      JSON.stringify({ configPath: "../../dist/worker/wrangler.json", auxiliaryWorkers: [] }),
    );
    return { dir, plan: call("planLifecycle", input()) };
  }
  it("hashes exact built bytes with source identity and rejects a changed deploy lifecycle", (t) => {
    const { dir, plan } = fixture(t);
    const first = call("artifactManifest", plan, dir);
    assert.match(first.artifactSha256, /^[a-f0-9]{64}$/);
    assert.equal(first.files.length, 2);
    assert.equal(first.candidateSha, candidateSha);
    writeFileSync(join(dir, "dist", "worker", "index.js"), "changed bytes");
    assert.notEqual(call("artifactManifest", plan, dir).artifactSha256, first.artifactSha256);
    writeFileSync(
      join(dir, "dist", "worker", "wrangler.json"),
      JSON.stringify({ ...baseConfig, migrations: [v2, v3] }),
    );
    assert.throws(() => call("artifactManifest", plan, dir));
  });
  it("rejects auxiliary uploads and a config redirect outside the hashed artifact", (t) => {
    const { dir, plan } = fixture(t);
    const path = join(dir, ".wrangler", "deploy", "config.json");
    writeFileSync(path, JSON.stringify({ configPath: "../../dist/worker/wrangler.json", auxiliaryWorkers: ["other"] }));
    assert.throws(() => call("artifactManifest", plan, dir));
    writeFileSync(join(dir, "other.json"), JSON.stringify(baseConfig));
    writeFileSync(path, JSON.stringify({ configPath: "../../other.json" }));
    assert.throws(() => call("artifactManifest", plan, dir));
  });
});

describe("release lifecycle execution", () => {
  function fixture(bootstrap = false) {
    const source = input(bootstrap),
      files = new Map(),
      outputs = [];
    files.set("previous-deployment.json", { id: deploymentId, versions: [{ version_id: previous, percentage: 100 }] });
    const state = {
      remote: {
        ...source.remote,
        versionMessage: `commit=${baseSha} run=https://github.com/isuyee88/keitaro-benchmark-cf/actions/runs/122`,
      },
      artifact: { artifactSha256: "initial" },
    };
    const io = {
      accountId,
      identity: { sha: candidateSha, tree: candidateTree, message: "exact-run" },
      file: (name) => name,
      readJson: (name) => {
        assert.ok(files.has(name), `Missing evidence ${name}`);
        return structuredClone(files.get(name));
      },
      writeJson: (name, value) => files.set(name, structuredClone(value)),
      output: (value) => outputs.push(value),
      remoteState: async () => structuredClone(state.remote),
      artifactManifest: () => structuredClone(state.artifact),
      git: (args) => {
        if (args[0] === "merge-base") return "";
        if (args[0] === "diff") return source.changedPaths.join("\n");
        if (args[0] === "rev-parse") return baseTree;
        if (args[0] === "show") {
          const [sha, path] = args[1].split(":");
          if (path === "wrangler.jsonc")
            return JSON.stringify(sha === baseSha ? source.baseConfig : source.candidateConfig);
          return (sha === baseSha ? source.baseFiles : source.candidateFiles)[path].trimEnd();
        }
        throw new Error("Unexpected Git read");
      },
    };
    return { io, files, outputs, state, source };
  }
  it("records plan and artifact before upload, then proves deployment and same-boundary recovery", async () => {
    const f = fixture();
    await call("executeLifecycle", "prepare", f.io);
    assert.equal(f.files.get("do-lifecycle-plan.json").mode, "ordinary");
    await call("executeLifecycle", "artifact", f.io);
    await call("executeLifecycle", "before-upload", f.io);
    const plan = f.files.get("do-lifecycle-plan.json");
    f.state.remote = remote(plan);
    await call("executeLifecycle", "after-upload", f.io);
    await call("executeLifecycle", "recover", f.io);
    assert.equal(f.files.get("do-lifecycle-recovery.json").action, "rollback");
    await call("executeLifecycle", "before-rollback", f.io);
    f.state.remote.deploymentId = next;
    await assert.rejects(() => call("executeLifecycle", "before-rollback", f.io));
  });
  it("plans from a proven local release and rejects malformed Actions provenance before Git lineage reads", async () => {
    const local = fixture();
    local.state.remote.versionMessage = localMessage();
    await call("executeLifecycle", "prepare", local.io);
    assert.equal(local.files.get("do-lifecycle-plan.json").baseSha, baseSha);
    const malformed = fixture();
    malformed.state.remote.versionMessage = `commit=${baseSha} run=https://github.com/isuyee88/keitaro-benchmark-cf/actions/runs/not-a-run`;
    malformed.io.git = () => assert.fail("Unproven provenance must stop before Git lineage reads");
    await assert.rejects(() => call("executeLifecycle", "prepare", malformed.io), /provenance/);
  });
  it("rejects artifact mutation, changed migration and wrong plan identity before upload", async () => {
    const f = fixture();
    await call("executeLifecycle", "prepare", f.io);
    await call("executeLifecycle", "artifact", f.io);
    f.state.artifact.artifactSha256 = "changed";
    await assert.rejects(() => call("executeLifecycle", "before-upload", f.io));
    f.state.artifact.artifactSha256 = "initial";
    f.state.remote.migrationTag = "v3-click-context";
    await assert.rejects(() => call("executeLifecycle", "before-upload", f.io));
    f.files.get("do-lifecycle-plan.json").candidateTree = baseTree;
    await assert.rejects(() => call("executeLifecycle", "artifact", f.io));
  });
  it("records a blocked forward plan when migration advanced but old code remained active", async () => {
    const f = fixture(true);
    f.state.remote.migrationTag = "v3-click-context";
    await assert.rejects(() => call("executeLifecycle", "prepare", f.io), /forward recovery/);
    assert.equal(f.files.get("do-lifecycle-blocked.json").action, "forward");
    assert.equal(f.outputs.at(-1).rollback_allowed, false);
  });
  it("bootstrap failure and unknown remote state never issue rollback authorization", async () => {
    const f = fixture(true);
    await call("executeLifecycle", "prepare", f.io);
    f.io.remoteState = async () => {
      throw new Error("API unavailable");
    };
    await call("executeLifecycle", "recover", f.io);
    assert.equal(f.outputs.at(-1).action, "forward");
    await assert.rejects(() => call("executeLifecycle", "before-rollback", f.io));
  });
  it("fails unknown provenance, changed previous snapshot, wrong post-upload tag and invalid action", async () => {
    const unknown = fixture();
    unknown.state.remote.versionMessage = null;
    await assert.rejects(() => call("executeLifecycle", "prepare", unknown.io));
    const changed = fixture();
    changed.files.get("previous-deployment.json").id = next;
    await assert.rejects(() => call("executeLifecycle", "prepare", changed.io));
    const f = fixture();
    await call("executeLifecycle", "prepare", f.io);
    await assert.rejects(() => call("executeLifecycle", "after-upload", f.io));
    await assert.rejects(() => call("executeLifecycle", "invalid", f.io));
  });
});

// 追加式 DO 变更（2026-11-16，#347 global 层）：新增 class + 绑定属于常规发布，可回滚。
const v4 = { tag: "v4-global-unique", new_sqlite_classes: ["GlobalUniqueShard"] };
const globalBinding = { name: "GLOBAL_UNIQUE_DO", class_name: "GlobalUniqueShard" };
function additiveInput() {
  const base = input(false);
  return {
    ...base,
    baseConfig: {
      ...structuredClone(baseConfig),
      migrations: [v2, v3],
      durable_objects: { bindings: [binding, addedBinding] },
      previews: { ...baseConfig.previews, durable_objects: { bindings: [binding, addedBinding] } },
    },
    candidateConfig: {
      ...structuredClone(baseConfig),
      migrations: [v2, v3, v4],
      durable_objects: { bindings: [binding, addedBinding, globalBinding] },
      previews: {
        ...baseConfig.previews,
        durable_objects: { bindings: [binding, addedBinding, globalBinding] },
      },
    },
    changedPaths: ["wrangler.jsonc", "src/index.ts", "src/durable/GlobalUniqueShard.ts"],
    remote: { ...base.remote, migrationTag: "v3-click-context" },
  };
}

describe("append-only Durable Object migrations", () => {
  it("allows appending a new SQLite DO class with its binding and keeps rollback", () => {
    const plan = implementation.planLifecycle(additiveInput());
    assert.equal(plan.mode, "additive");
    assert.equal(plan.rollbackAllowed, true);
    assert.equal(plan.candidateMigrationTag, "v4-global-unique");
  });

  it("rejects changing an existing migration entry", () => {
    const value = additiveInput();
    value.candidateConfig.migrations = [{ tag: "v2-renamed", new_sqlite_classes: ["UniqueShard"] }, v3, v4];
    assert.throws(() => implementation.planLifecycle(value), /bootstrap|migration/i);
  });

  it("rejects a binding that points at a class not added in this release", () => {
    const value = additiveInput();
    value.candidateConfig.durable_objects.bindings = [
      binding,
      addedBinding,
      { name: "OTHER_DO", class_name: "UniqueShard" },
    ];
    value.candidateConfig.previews.durable_objects.bindings = value.candidateConfig.durable_objects.bindings;
    assert.throws(() => implementation.planLifecycle(value), /bootstrap|migration/i);
  });

  it("rejects a non-SQLite new_classes migration", () => {
    const value = additiveInput();
    value.candidateConfig.migrations = [v2, v3, { tag: "v4-legacy", new_classes: ["GlobalUniqueShard"] }];
    assert.throws(() => implementation.planLifecycle(value), /bootstrap|migration/i);
  });

  it("rejects removing an existing binding", () => {
    const value = additiveInput();
    value.candidateConfig.durable_objects.bindings = [binding, globalBinding];
    value.candidateConfig.previews.durable_objects.bindings = [binding, globalBinding];
    assert.throws(() => implementation.planLifecycle(value), /bootstrap|migration/i);
  });

  it("rejects unrelated config drift alongside the append", () => {
    const value = additiveInput();
    value.candidateConfig.vars = { keep: "changed" };
    assert.throws(() => implementation.planLifecycle(value), /bootstrap|migration/i);
  });
});

it("verifyDeliveryProtocolHealth accepts any of allowedVersionIds (progressive A/B)", () => {
  const { verifyDeliveryProtocolHealth } = implementation;
  const protocol = { reader: 2, publisher: 1 };
  const baseBody = {
    status: "ok",
    environment: "prod",
    db: "1.4",
    cloudflareVersion: { id: "11111111-1111-4111-8111-111111111111", tag: "gh-abc", timestamp: "2026-12-08T00:00:00Z" },
    landingDeliveryProtocol: protocol,
  };
  const allowed = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
  assert.doesNotThrow(() => verifyDeliveryProtocolHealth(baseBody, allowed[0], "gh-abc", protocol));
  assert.doesNotThrow(() =>
    verifyDeliveryProtocolHealth(
      { ...baseBody, cloudflareVersion: { ...baseBody.cloudflareVersion, id: allowed[1] } },
      allowed[0],
      "gh-abc",
      protocol,
      { allowedVersionIds: allowed },
    ),
  );
  assert.throws(() =>
    verifyDeliveryProtocolHealth(
      { ...baseBody, cloudflareVersion: { ...baseBody.cloudflareVersion, id: "33333333-3333-4333-8333-333333333333" } },
      allowed[0],
      "gh-abc",
      protocol,
      { allowedVersionIds: allowed },
    ),
  );
});
