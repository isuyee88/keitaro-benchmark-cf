import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync, cpSync } from "node:fs";
import { join } from "node:path";
import { recoveryFixture, businessFixture, bindFixtureStageReport } from "./local-reader-floor-recovery.fixtures.mjs";
import { digest } from "./local-upload-confirmation-evidence.mjs";
import { APPROVED_FLOOR as a, recoveryPaths } from "./local-reader-floor-recovery.mjs";
import {
  createReaderFloorRecoveryIo,
  executeReaderFloorRecovery,
  recoveryReadonlyCommand,
  RECOVERY_CAPTURE_SQL,
  RECOVERY_MIGRATIONS_SQL,
  verifyReaderFloor,
} from "./local-reader-floor-recovery-adapter.mjs";

function realAdapterFixture(t) {
  const f = recoveryFixture(t),
    business = businessFixture(f.context, f.gitRead),
    calls = [];
  const artifactRoot = join(f.common, "installed"),
    businessPath = join(f.businessDirectory, "input.json");
  cpSync(f.artifactDirectory, join(artifactRoot, "dist"), { recursive: true });
  f.write(
    join(artifactRoot, ".wrangler/deploy/config.json"),
    JSON.stringify({ configPath: "../../dist/worker/wrangler.json" }),
  );
  f.write(
    join(f.common, "local-release-evidence", f.context.originalProof.pr.headRefOid, "preflight.json"),
    JSON.stringify(f.context.originalPreflight),
  );
  f.write(businessPath, business.seal());
  f.context.businessSha256 = digest(readFileSync(businessPath));
  bindFixtureStageReport(f);
  for (const file of business.report.files)
    f.write(join(f.businessDirectory, file.path), business.readObservationBytes(file.path));
  const repo = "isuyee88/keitaro-benchmark-cf",
    pull = {
      number: 585,
      state: "closed",
      merged: true,
      merged_at: "2026-11-27T01:00:00Z",
      merge_commit_sha: a.sha,
      head: { sha: f.context.originalProof.pr.headRefOid, repo: { full_name: repo } },
      base: { ref: "main", repo: { full_name: repo } },
    };
  const api = (path) => {
    calls.push({ api: path });
    if (path.endsWith("git/ref/heads/main")) return { object: { sha: f.context.tool.sha } };
    if (path.endsWith("/pulls?per_page=100")) return [[pull]];
    if (path.endsWith("/pulls/585")) return pull;
    if (path.includes("/git/commits/")) return { sha: path.split("/").at(-1), tree: { sha: a.tree } };
    throw Error("unexpected API");
  };
  const invoke = (program, args, { cwd }) => {
    calls.push({ program, args, cwd });
    let value;
    if (program === "git") {
      if (args[0] === "status") value = "";
      else if (args[0] === "rev-parse" && args[1] === "--git-common-dir") value = f.common;
      else if (args[0] === "rev-parse" && args[1] === "HEAD") value = cwd === artifactRoot ? a.sha : f.context.tool.sha;
      else if (args[0] === "rev-parse" && args[1] === "HEAD^{tree}")
        value = cwd === artifactRoot ? a.tree : f.context.tool.tree;
      else value = f.gitRead(args);
    } else {
      const command = args.slice(1, -2);
      if (command[0] === "deployments") value = JSON.stringify(f.before.deployment);
      else if (command[0] === "versions")
        value = JSON.stringify(command[2] === a.versionId ? f.before.version : f.before.baselineVersion);
      else if (command[0] === "d1")
        value = JSON.stringify([
          {
            success: true,
            results: command.at(-1) === RECOVERY_CAPTURE_SQL ? f.before.captureRows : f.before.migrationRows,
          },
        ]);
      else throw Error("unexpected command");
    }
    return { status: 0, stdout: value };
  };
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET" });
    return {
      status: 200,
      json: async () =>
        url.endsWith("/api/health")
          ? f.before.health
          : { success: true, result: { default_environment: { script: { migration_tag: a.migrationTag } } } },
    };
  };
  return {
    ...f,
    calls,
    settings: {
      root: f.common,
      env: {
        CLOUDFLARE_ACCOUNT_ID: a.accountId,
        CLOUDFLARE_API_TOKEN: "test-only",
        READER_FLOOR_ARTIFACT_ROOT: artifactRoot,
        READER_FLOOR_BUSINESS_FILE: businessPath,
      },
      invoke,
      api,
      fetchImpl,
      toolEvidence: () => f.context.toolProof,
    },
  };
}

test("real read-only adapter seals and revalidates exact installed authority with no remote writes", async (t) => {
  const f = realAdapterFixture(t);
  const first = await verifyReaderFloor({ releaseId: a.releaseId }, f.settings);
  const second = await verifyReaderFloor({ releaseId: a.releaseId }, f.settings);
  assert.equal(first.kind, "verified-installed-floor");
  assert.equal(second.outcome, "already-verified");
  assert.equal(first.evidenceSha256, second.evidenceSha256);
  assert.ok(f.calls.filter((c) => c.url).every((c) => c.method === "GET"));
  assert.ok(
    f.calls
      .filter((c) => c.program && c.program !== "git")
      .every((c) => ["versions", "deployments", "d1"].includes(c.args[1])),
  );
  assert.ok(!f.calls.some((c) => c.api && /actions|statuses|reviews/.test(c.api)));
  assert.equal(existsSync(join(f.common, "local-release.lock")), false);
});

test("recovery commands discard mixed-case inherited Git selectors", (t) => {
  const f = realAdapterFixture(t);
  const invoked = [];
  const invoke = f.settings.invoke;
  createReaderFloorRecoveryIo({
    ...f.settings,
    env: { ...f.settings.env, Git_DIR: "foreign", git_work_tree: "foreign", KEEP_THIS: "retained" },
    invoke: (program, args, options) => {
      invoked.push(options.env);
      return invoke(program, args, options);
    },
  });
  assert.ok(invoked.length > 0);
  for (const env of invoked) {
    assert.ok(Object.keys(env).every((key) => !/^git_/i.test(key)));
    assert.equal(env.KEEP_THIS, "retained");
  }
});

test("real adapter rejects dirty source, wrong main, artifact changes and malformed reads before authority", async (t) => {
  for (const failure of ["dirty", "main", "artifact", "health", "capture", "split"]) {
    const f = realAdapterFixture(t);
    if (failure === "dirty") {
      const invoke = f.settings.invoke;
      f.settings.invoke = (p, args, o) =>
        p === "git" && args[0] === "status" ? { status: 0, stdout: " M changed" } : invoke(p, args, o);
    }
    if (failure === "main") {
      const api = f.settings.api;
      f.settings.api = (p) => (p.endsWith("git/ref/heads/main") ? { object: { sha: a.sha } } : api(p));
    }
    if (failure === "artifact")
      f.write(join(f.settings.env.READER_FLOOR_ARTIFACT_ROOT, "dist/worker/wrangler.json"), "{}");
    if (failure === "health") f.before.health.status = "degraded";
    if (failure === "capture") f.before.captureRows[0].revoked_at = null;
    if (failure === "split") f.before.deployment.versions[0].percentage = 50;
    await assert.rejects(() => verifyReaderFloor({ releaseId: a.releaseId }, f.settings));
    assert.equal(existsSync(recoveryPaths(f.common).index), false);
    assert.equal(existsSync(join(f.common, "local-release.lock")), false);
  }
});

test("read-only adapter permits only snapshots and the two constant SELECT queries", async () => {
  const seen = [],
    invoke = async (args) => seen.push(args);
  const allowed = [
    ["deployments", "status", "--name", a.workerName, "--json"],
    ["versions", "view", a.versionId, "--name", a.workerName, "--json"],
    ...[RECOVERY_CAPTURE_SQL, RECOVERY_MIGRATIONS_SQL].map((sql) => [
      "d1",
      "execute",
      "3f392432-adad-40b5-8203-d2ee2c8e7c0b",
      "--remote",
      "--json",
      "--command",
      sql,
    ]),
  ];
  for (const args of allowed) await recoveryReadonlyCommand(args, invoke);
  for (const args of [
    ["deploy"],
    ["versions", "deploy"],
    ["rollback", a.versionId],
    ["d1", "migrations", "apply", "DB", "--remote"],
    ...[
      "INSERT INTO x VALUES (1)",
      "UPDATE x SET a=1",
      "DELETE FROM x",
      "SELECT 1",
      RECOVERY_CAPTURE_SQL + "; DELETE FROM x",
    ].map((sql) => ["d1", "execute", "3f392432-adad-40b5-8203-d2ee2c8e7c0b", "--remote", "--json", "--command", sql]),
    [...allowed[0], "--config", "other.json"],
  ])
    await assert.rejects(() => recoveryReadonlyCommand(args, invoke));
  assert.deepEqual(seen, allowed);
});

test("real adapter owns existing common-dir lock exclusively across worktrees and never steals", async (t) => {
  const f = recoveryFixture(t),
    invocations = [];
  const invoke = (program, args, options) => {
    invocations.push({ program, args, env: options.env });
    return { status: 0, stdout: f.common };
  };
  const first = createReaderFloorRecoveryIo({
    root: f.common,
    invoke,
    env: { GIT_DIR: "untrusted", GIT_WORK_TREE: "other" },
  });
  const second = createReaderFloorRecoveryIo({ root: f.common, invoke, env: {} });
  await first.acquireLock();
  const owner = readFileSync(join(f.common, "local-release.lock/owner.json"));
  await assert.rejects(() => second.acquireLock());
  assert.deepEqual(readFileSync(join(f.common, "local-release.lock/owner.json")), owner);
  await second.releaseLock();
  assert.equal(existsSync(join(f.common, "local-release.lock")), true);
  await first.releaseLock();
  assert.equal(existsSync(join(f.common, "local-release.lock")), false);
  assert.ok(invocations.every((i) => !Object.keys(i.env).some((k) => k.startsWith("GIT_"))));
  mkdirSync(join(f.common, "local-release.lock"));
  await assert.rejects(() => first.acquireLock());
  assert.equal(existsSync(join(f.common, "local-release.lock")), true);
});

test("lock owner tampering is preserved for investigation", async (t) => {
  const f = recoveryFixture(t),
    io = createReaderFloorRecoveryIo({ root: f.common, invoke: () => ({ status: 0, stdout: f.common }), env: {} });
  await io.acquireLock();
  writeFileSync(join(f.common, "local-release.lock/owner.json"), "{}");
  await assert.rejects(() => io.releaseLock());
  assert.equal(existsSync(join(f.common, "local-release.lock")), true);
});

test("orchestrator rereads source and remote inside lock and rejects races before publication", async (t) => {
  for (const race of ["source", "remote", "partial", "corrupt-index"]) {
    const f = recoveryFixture(t),
      events = [];
    let prepares = 0,
      snapshots = 0;
    if (race === "partial") mkdirSync(recoveryPaths(f.common).directory, { recursive: true });
    if (race === "corrupt-index") f.write(recoveryPaths(f.common).index, "{}");
    const io = {
      common: f.common,
      gitRead: f.gitRead,
      acquireLock: async () => events.push("lock"),
      releaseLock: async () => events.push("unlock"),
      prepare: async () => {
        prepares++;
        return {
          ...f,
          context: race === "source" && prepares === 2 ? { ...f.context, artifactSha256: "different" } : f.context,
        };
      },
      snapshot: async () => {
        snapshots++;
        return race === "remote" && snapshots === 2
          ? { ...f.before, remote: { ...f.before.remote, versionId: "different" } }
          : f.before;
      },
      publish: async () => {
        events.push("publish");
        throw Error("must not publish");
      },
    };
    await assert.rejects(() => executeReaderFloorRecovery({ releaseId: a.releaseId }, io));
    assert.deepEqual(events, ["lock", "unlock"]);
    assert.equal(prepares, race === "partial" || race === "corrupt-index" ? 1 : 2);
  }
});

test("credential errors and invalid usage never expose untrusted values", async (t) => {
  const f = recoveryFixture(t),
    secret = "credential-must-not-appear";
  try {
    await verifyReaderFloor(
      { releaseId: a.releaseId },
      { root: f.common, env: {}, invoke: () => ({ status: 1, stderr: secret }) },
    );
    assert.fail("accepted");
  } catch (error) {
    assert.ok(!error.message.includes(secret));
    assert.match(error.message, /no new authority/);
  }
});
