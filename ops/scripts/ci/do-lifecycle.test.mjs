import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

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

describe("workflow boundary wiring", () => {
  const workflow = readFileSync(new URL("../../../.github/workflows/deploy.yml", import.meta.url), "utf8");
  it("plans lifecycle before migration and binds artifact before the one upload", () => {
    assert.ok(workflow.indexOf("do-lifecycle.mjs prepare") < workflow.indexOf("- id: guard"));
    assert.match(workflow, /do-lifecycle\.mjs artifact/);
    assert.match(workflow, /do-lifecycle\.mjs before-upload/);
  });
  it("requires the lifecycle recovery decision for rollback", () => {
    assert.match(workflow, /steps\.reconcile\.outputs\.action == 'rollback'/);
    assert.match(workflow, /do-lifecycle\.mjs before-rollback/);
    assert.match(workflow, /向前恢复|forward recovery/);
  });
});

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

describe("explicit release provenance", () => {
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
