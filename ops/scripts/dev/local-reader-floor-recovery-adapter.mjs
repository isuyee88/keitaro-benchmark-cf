import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmdirSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ProxyAgent } from "undici";
import { ghApi, readMergedPull } from "../ci/release-evidence.mjs";
import { inspectRemoteState, nonsecretResources, artifactManifest } from "../ci/do-lifecycle.mjs";
import { readLocalReleaseEvidence } from "./local-release-evidence.mjs";
import { readonlyCommand, snapshotCommandError } from "./cloudflare-readonly.mjs";
import {
  readJson,
  readSafeBytes,
  assertNoSymlink,
  durableJson,
  digest,
  canonical,
} from "./local-upload-confirmation-evidence.mjs";
import {
  APPROVED_FLOOR,
  RECOVERY_AUTHORITY_FILES,
  approvedRemote,
  gitRecoverySource,
  gitInputManifest,
  installedInputPaths,
  readRecoveryOriginal,
  readRecoveryToolArchive,
  validateRecoveryContext,
  validateRecoverySnapshot,
  stableRecoverySnapshot,
  same,
  verifyArtifactBytes,
  recoveryPaths,
  readVerifiedInstalledFloor,
  publishVerifiedInstalledFloor,
} from "./local-reader-floor-recovery.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const REPO = "isuyee88/keitaro-benchmark-cf";
export const RECOVERY_CAPTURE_SQL =
  "SELECT id,resource_role,worker_version_id,worker_version_tag,release_message,evidence,verified_at,revoked_at FROM progression_capture_deployments WHERE resource_role='production' ORDER BY id";
export const RECOVERY_MIGRATIONS_SQL = "SELECT name FROM d1_migrations ORDER BY id";
const D1 = "3f392432-adad-40b5-8203-d2ee2c8e7c0b";

/** The only remote command adapter accepts snapshots and two constant SELECTs. No caller-supplied SQL. */
export async function recoveryReadonlyCommand(args, invoke) {
  if (
    [RECOVERY_CAPTURE_SQL, RECOVERY_MIGRATIONS_SQL].some(
      (sql) => canonical(args) === canonical(["d1", "execute", D1, "--remote", "--json", "--command", sql]),
    )
  )
    return invoke(args);
  return readonlyCommand(args, invoke);
}
export function createReaderFloorRecoveryIo({
  root = ROOT,
  env = process.env,
  invoke = spawnSync,
  api = ghApi,
  fetchImpl: fetchOverride,
  toolEvidence = readLocalReleaseEvidence,
  writeAuthority = durableJson,
} = {}) {
  const commandEnv = Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith("GIT_")));
  const command = (program, args, cwd = root, trim = true) => {
    const result = invoke(program, args, {
      cwd,
      env: commandEnv,
      encoding: "utf8",
      shell: false,
      windowsHide: true,
      timeout: 120000,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (result.error || result.signal || result.status !== 0) throw snapshotCommandError(result);
    return trim ? String(result.stdout ?? "").trim() : String(result.stdout ?? "");
  };
  const gitRead = (args, trim = true) => command("git", args, root, trim);
  const common = resolve(root, gitRead(["rev-parse", "--git-common-dir"]));
  const lock = join(common, "local-release.lock"),
    owner = {
      kind: "verified-installed-floor",
      releaseId: APPROVED_FLOOR.releaseId,
      nonce: randomUUID(),
      pid: process.pid,
    };
  let ownsLock = false,
    dispatcher;
  const fetchImpl = (url, init) => {
    assert.ok(init?.method === undefined || init.method === "GET", "recovery_http_read_only");
    assert.ok(
      [
        "https://p.isuyee.com/api/health",
        `https://api.cloudflare.com/client/v4/accounts/${APPROVED_FLOOR.accountId}/workers/services/${APPROVED_FLOOR.workerName}`,
      ].includes(url),
      "recovery_http_allowlist",
    );
    if (fetchOverride) return fetchOverride(url, init);
    if (env.PROXY_URL && !dispatcher) dispatcher = new ProxyAgent(env.PROXY_URL);
    return fetch(url, { ...init, ...(dispatcher ? { dispatcher } : {}) });
  };
  const wrangler = (args) =>
    recoveryReadonlyCommand(args, (safeArgs) =>
      JSON.parse(
        command(process.execPath, [
          join(root, "node_modules/wrangler/bin/wrangler.js"),
          ...safeArgs,
          "--config",
          join(root, "wrangler.jsonc"),
        ]),
      ),
    );
  const query = async (sql) => {
    const result = await wrangler(["d1", "execute", D1, "--remote", "--json", "--command", sql]);
    assert.ok(
      Array.isArray(result) && result.length === 1 && result[0]?.success === true && Array.isArray(result[0].results),
      "recovery_d1_response",
    );
    return result[0].results;
  };
  const checkout = () => {
    assert.equal(gitRead(["status", "--porcelain", "--untracked-files=normal"]), "", "recovery_dirty_checkout");
    const sha = gitRead(["rev-parse", "HEAD"]),
      tree = gitRead(["rev-parse", "HEAD^{tree}"]);
    assert.equal(api(`repos/${REPO}/git/ref/heads/main`)?.object?.sha, sha, "recovery_exact_main");
    return { sha, tree };
  };
  const originalProof = () => {
    const pull = readMergedPull(REPO, APPROVED_FLOOR.sha, api);
    const tree = (sha) => {
      const commit = api(`repos/${REPO}/git/commits/${sha}`);
      assert.equal(commit?.sha, sha, "recovery_remote_commit");
      return commit.tree?.sha;
    };
    return {
      number: pull.number,
      pr: {
        state: "MERGED",
        mergeCommit: { oid: APPROVED_FLOOR.sha },
        baseRefName: pull.base.ref,
        headRefOid: pull.head.sha,
      },
      trees: { head: tree(pull.head.sha), merge: tree(APPROVED_FLOOR.sha) },
    };
  };
  return {
    common,
    gitRead,
    async acquireLock() {
      assertNoSymlink(common);
      mkdirSync(lock);
      ownsLock = true;
      try {
        durableJson(join(lock, "owner.json"), owner);
      } catch (error) {
        // Never remove an ambiguous partial owner or orphan temp; preserve a failed-closed lock.
        if (!existsSync(join(lock, "owner.json"))) {
          try {
            rmdirSync(lock);
            ownsLock = false;
          } catch {
            ownsLock = false;
          }
        }
        throw error;
      }
    },
    async releaseLock() {
      await dispatcher?.close();
      if (!ownsLock) return;
      same(readJson(join(lock, "owner.json")), owner, "recovery_lock_owner");
      unlinkSync(join(lock, "owner.json"));
      rmdirSync(lock);
      ownsLock = false;
    },
    async prepare() {
      assert.ok(
        env.CLOUDFLARE_ACCOUNT_ID === APPROVED_FLOOR.accountId &&
          env.CLOUDFLARE_API_TOKEN &&
          !Object.hasOwn(env, "EOG_MOCK_APPLIED"),
        "recovery_credentials",
      );
      assert.ok(env.READER_FLOOR_ARTIFACT_ROOT && env.READER_FLOOR_BUSINESS_FILE, "recovery_input_paths");
      const tool = checkout(),
        original = readRecoveryOriginal(common),
        source = gitRecoverySource(gitRead, APPROVED_FLOOR.sha),
        historical = originalProof(),
        proof = toolEvidence(REPO, tool.sha, { api, receiptRoot: join(common, "local-release-evidence") });
      const preflightPath = join(common, "local-release-evidence", historical.pr.headRefOid, "preflight.json");
      const artifactRoot = resolve(root, env.READER_FLOOR_ARTIFACT_ROOT),
        artifactDirectory = join(artifactRoot, "dist");
      assertNoSymlink(artifactRoot);
      assert.equal(
        command("git", ["rev-parse", "HEAD"], artifactRoot),
        APPROVED_FLOOR.sha,
        "recovery_artifact_checkout",
      );
      assert.equal(
        command("git", ["rev-parse", "HEAD^{tree}"], artifactRoot),
        APPROVED_FLOOR.tree,
        "recovery_artifact_tree",
      );
      assert.equal(
        command("git", ["status", "--porcelain", "--untracked-files=normal"], artifactRoot),
        "",
        "recovery_artifact_dirty",
      );
      same(
        artifactManifest(original.records["do-lifecycle-plan.json"], artifactRoot),
        original.records["do-lifecycle-artifact.json"],
        "recovery_artifact_manifest",
      );
      verifyArtifactBytes(original.records["do-lifecycle-artifact.json"], artifactDirectory);
      const businessPath = resolve(root, env.READER_FLOOR_BUSINESS_FILE),
        businessBytes = readSafeBytes(businessPath);
      const context = {
        installed: {
          sha: APPROVED_FLOOR.sha,
          tree: APPROVED_FLOOR.tree,
          prNumber: APPROVED_FLOOR.prNumber,
          releaseId: APPROVED_FLOOR.releaseId,
        },
        expectedRemote: approvedRemote(),
        source: source.protocol,
        originalFiles: original.files,
        originalProof: historical,
        originalPreflight: existsSync(preflightPath) ? readJson(preflightPath) : null,
        tool: { ...tool, prNumber: proof.number },
        toolProof: proof,
        toolArchive: readRecoveryToolArchive(common, proof),
        authorityFiles: gitInputManifest(gitRead, tool.sha, RECOVERY_AUTHORITY_FILES),
        sourceInputs: gitInputManifest(gitRead, APPROVED_FLOOR.sha, installedInputPaths(gitRead)),
        artifactSha256: original.records["do-lifecycle-artifact.json"].artifactSha256,
        businessSha256: digest(businessBytes),
      };
      validateRecoveryContext(context, original, gitRead);
      return { context, original, artifactDirectory, businessDirectory: dirname(businessPath), businessBytes };
    },
    async snapshot(input) {
      checkout();
      const remote = await inspectRemoteState({
        run: wrangler,
        fetchImpl,
        accountId: env.CLOUDFLARE_ACCOUNT_ID,
        token: env.CLOUDFLARE_API_TOKEN,
      });
      same(remote, approvedRemote(), "recovery_active_identity");
      const deployment = await wrangler(["deployments", "status", "--name", APPROVED_FLOOR.workerName, "--json"]);
      const version = await wrangler([
        "versions",
        "view",
        remote.versionId,
        "--name",
        APPROVED_FLOOR.workerName,
        "--json",
      ]);
      const baseline = input.original.records["do-lifecycle-before.json"].remote.versionId;
      const baselineVersion = await wrangler([
        "versions",
        "view",
        baseline,
        "--name",
        APPROVED_FLOOR.workerName,
        "--json",
      ]);
      const response = await fetchImpl("https://p.isuyee.com/api/health", {
        redirect: "error",
        signal: AbortSignal.timeout(20000),
      });
      assert.equal(response.status, 200, "recovery_health_http");
      const safeVersion = (v) => ({ id: v.id, annotations: v.annotations, resources: nonsecretResources(v) });
      const snapshot = {
        remote,
        deployment,
        version: safeVersion(version),
        baselineVersion: safeVersion(baselineVersion),
        health: await response.json(),
        captureRows: await query(RECOVERY_CAPTURE_SQL),
        migrationRows: await query(RECOVERY_MIGRATIONS_SQL),
      };
      validateRecoverySnapshot(snapshot, input.context, input.original);
      return snapshot;
    },
    publish: (input) => publishVerifiedInstalledFloor({ common, gitRead, ...input, writeJson: writeAuthority }),
  };
}

export async function executeReaderFloorRecovery({ releaseId }, io) {
  assert.equal(releaseId, APPROVED_FLOOR.releaseId, "recovery_approved_release");
  await io.acquireLock();
  try {
    const input = await io.prepare(),
      before = await io.snapshot(input);
    const paths = recoveryPaths(io.common);
    const existing = existsSync(paths.index)
      ? readVerifiedInstalledFloor({
          common: io.common,
          gitRead: io.gitRead,
          remote: before.remote,
          source: input.context.source,
        })
      : null;
    if (existing) {
      same(existing.context, input.context, "recovery_existing_context");
      same(stableRecoverySnapshot(existing.proof.after), stableRecoverySnapshot(before), "recovery_existing_remote");
    } else assert.ok(!existsSync(paths.directory), "recovery_partial_archive");
    const finalInput = await io.prepare();
    same(finalInput.context, input.context, "recovery_input_race");
    const after = await io.snapshot(finalInput);
    same(stableRecoverySnapshot(before), stableRecoverySnapshot(after), "recovery_remote_race");
    if (existing) return { ...existing, outcome: "already-verified" };
    return { ...(await io.publish({ ...finalInput, before, after })), outcome: "verified" };
  } finally {
    await io.releaseLock();
  }
}
export async function verifyReaderFloor(input, options) {
  try {
    return await executeReaderFloorRecovery(input, createReaderFloorRecoveryIo(options));
  } catch (error) {
    // Assertions and provider failures may contain response bodies or credentials. Do not print them.
    throw new Error("reader_floor_recovery_rejected; no new authority granted; inspect inputs and retained evidence", {
      cause: error,
    });
  }
}
