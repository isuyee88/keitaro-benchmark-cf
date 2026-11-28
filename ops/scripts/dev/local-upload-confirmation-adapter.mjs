import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmdirSync, unlinkSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ProxyAgent } from "undici";
import ts from "typescript";
import { ghApi } from "../ci/release-evidence.mjs";
import { inspectRemoteState, deliveryProtocolSource, nonsecretResources } from "../ci/do-lifecycle.mjs";
import { captureReleaseTarget, captureReleaseSql } from "../ci/progression-capture-release.mjs";
import { readHistoricalLocalReleaseEvidence, readLocalReleaseEvidence } from "./local-release-evidence.mjs";
import { createAcceptedReaderFloor } from "./local-reader-floor.mjs";
import { readonlyCommand, readonlyService, snapshotCommandError } from "./cloudflare-readonly.mjs";
import { executeUploadConfirmation } from "./local-upload-confirmation.mjs";
import {
  UUID,
  authorityModulesForStages,
  TRACKER_CONFIRMATION_PATHS,
  canonical,
  digest,
  readJson,
  readSafeBytes,
  durableJson,
  durableExclusive,
  readOriginalArchive,
  validateOriginalUpload,
  assertConfirmationSnapshot,
  assertCaptureState,
  strictVerificationProof,
  appendConfirmationEvent,
  readConfirmationEvents,
  fileManifest,
  readConfirmedUpload,
  assertConfirmationCandidate,
} from "./local-upload-confirmation-evidence.mjs";
import { activeDeployment } from "../ci/release-record.mjs";
import {
  verificationProfile,
  deploymentSmokeVerification,
  renderVerificationOutput,
} from "./release-verification-profile.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../.."),
  REPO = "isuyee88/keitaro-benchmark-cf",
  WORKER = "keitaro-benchmark-cf";
export { TRACKER_CONFIRMATION_PATHS };

function gitSource(git, sha) {
  const text = git(["show", `${sha}:wrangler.jsonc`], false),
    parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", text);
  assert.ok(!parsed.error && parsed.config, "confirmation_git_config");
  return deliveryProtocolSource(
    git(["show", `${sha}:shared/landing-delivery-release.ts`], false),
    git(["show", `${sha}:src/routes/health.ts`], false),
    parsed.config,
  );
}

/** Local-only loader for the independently reviewed #291 production checker. */
export function readTrackerUploadAuthority({ releaseId, root = ROOT, invoke = spawnSync }) {
  const gitRead = (args, trim = true) => {
    const r = invoke("git", args, { cwd: root, encoding: "utf8", shell: false, windowsHide: true });
    assert.ok(!r.error && !r.signal && r.status === 0, "confirmation_git_read");
    return trim ? r.stdout.trim() : r.stdout;
  };
  const common = resolve(root, gitRead(["rev-parse", "--git-common-dir"])),
    sourceProtocol = (sha) => gitSource(gitRead, sha);
  const acceptedReaderFloor = createAcceptedReaderFloor({ common, sourceProtocol, readJson, gitRead });
  return readConfirmedUpload({ common, releaseId, sourceProtocol, acceptedReaderFloor, gitRead });
}

export function createUploadConfirmationIo({
  releaseId,
  root = ROOT,
  env = process.env,
  api = ghApi,
  invoke = spawnSync,
  fetchImpl: fetchOverride,
  historicalEvidence = readHistoricalLocalReleaseEvidence,
  toolEvidence = readLocalReleaseEvidence,
  floorReader,
  writeAuthority = durableJson,
}) {
  assert.match(releaseId ?? "", UUID, "confirmation_release_id");
  const command = (program, args, { trim = true, timeout = 120000, childEnv = env } = {}) => {
    const r = invoke(program, args, {
      cwd: root,
      encoding: "utf8",
      shell: false,
      windowsHide: true,
      timeout,
      maxBuffer: 8 * 1024 * 1024,
      env: childEnv,
    });
    if (r.error || r.signal || r.status !== 0) throw snapshotCommandError(r);
    return trim ? String(r.stdout ?? "").trim() : String(r.stdout ?? "");
  };
  const gitRead = (args, trim = true) => command("git", args, { trim });
  const common = resolve(root, gitRead(["rev-parse", "--git-common-dir"])),
    directory = join(common, "local-upload-confirmations", releaseId),
    lock = join(common, "local-release.lock");
  const sourceProtocol = (sha) => gitSource(gitRead, sha);
  const acceptedReaderFloor = floorReader ?? createAcceptedReaderFloor({ common, sourceProtocol, readJson, gitRead });
  // TUN 直连是默认（本机无 HTTP 代理）；只有显式 PROXY_URL 才走代理。原默认 127.0.0.1:7897
  // 在 TUN 模式下导致 GitHub/Cloudflare 证据请求间歇 EOF（2026-11-16 实测）。
  const proxy = env.PROXY_URL ?? "";
  let dispatcher,
    ownsLock = false,
    context,
    snapshot,
    snapshotFile,
    captureFile;
  const fetchImpl = (url, init) => {
    if (fetchOverride) return fetchOverride(url, init);
    if (proxy && !dispatcher) dispatcher = new ProxyAgent(proxy);
    return fetch(url, { ...init, ...(dispatcher ? { dispatcher } : {}) });
  };
  const rawWrangler = (args) => {
    const output = command(process.execPath, [
      join(root, "node_modules/wrangler/bin/wrangler.js"),
      ...args,
      "--config",
      join(root, "wrangler.jsonc"),
    ]);
    try {
      return JSON.parse(output);
    } catch {
      throw new Error("confirmation_cloudflare_json");
    }
  };
  const readWrangler = (args) => readonlyCommand(args, rawWrangler);
  const archive = (prefix, value) => {
    const filename = `${prefix}-${String(readConfirmationEvents(directory).length).padStart(4, "0")}.json`;
    durableJson(join(directory, filename), value);
    appendConfirmationEvent(directory, prefix, {
      file: filename,
      sha256: digest(readFileSync(join(directory, filename))),
    });
    return filename;
  };
  const assertCheckout = () => {
    assert.equal(gitRead(["status", "--porcelain", "--untracked-files=normal"]), "", "confirmation_dirty_checkout");
    const sha = gitRead(["rev-parse", "HEAD"]),
      tree = gitRead(["rev-parse", "HEAD^{tree}"]);
    assert.equal(api(`repos/${REPO}/git/ref/heads/main`)?.object?.sha, sha, "confirmation_tool_not_current_main");
    if (context) assert.ok(sha === context.tool.sha && tree === context.tool.tree, "confirmation_tool_changed");
    return { sha, tree };
  };
  const strictInputs = () => {
    const profile = verificationProfile(env.RELEASE_VERIFICATION_PROFILE);
    if (profile === "deployment-smoke") return { profile, credentialSha256: digest(env.CLOUDFLARE_API_TOKEN) };
    assert.ok(env.AUTH_VARS_FILE && env.SMOKE_CLICK_FIXTURE_FILE, "confirmation_strict_prerequisites");
    return {
      auth: {
        path: resolve(root, env.AUTH_VARS_FILE),
        sha256: digest(readSafeBytes(resolve(root, env.AUTH_VARS_FILE))),
      },
      fixture: {
        path: resolve(root, env.SMOKE_CLICK_FIXTURE_FILE),
        sha256: digest(readSafeBytes(resolve(root, env.SMOKE_CLICK_FIXTURE_FILE))),
      },
      credentialSha256: digest(env.CLOUDFLARE_API_TOKEN),
    };
  };
  const target = () => {
    const parsed = ts.parseConfigFileTextToJson(
      "wrangler.jsonc",
      gitRead(["show", `${context.installed.sha}:wrangler.jsonc`], false),
    );
    assert.ok(!parsed.error && parsed.config, "confirmation_installed_config");
    return captureReleaseTarget(parsed.config);
  };
  const captureRows = async () => {
    const ids = [context.expectedRemote.deploymentId, context.previousRemote.deploymentId];
    for (const id of ids) assert.match(id, UUID);
    const sql = `SELECT id,resource_role,worker_version_id,worker_version_tag,release_message,evidence,verified_at,revoked_at FROM progression_capture_deployments WHERE id IN ('${ids.join("','")}') OR (resource_role='production' AND revoked_at IS NULL)`;
    const result = await rawWrangler(["d1", "execute", target().databaseId, "--remote", "--json", "--command", sql]);
    assert.ok(
      Array.isArray(result) && result.length === 1 && result[0].success === true && Array.isArray(result[0].results),
      "confirmation_capture_read",
    );
    return result[0].results;
  };
  return {
    async acquireLock() {
      mkdirSync(lock);
      ownsLock = true;
      try {
        writeFileSync(
          join(lock, "owner.json"),
          JSON.stringify({ kind: "tracker-upload-confirmation", releaseId, pid: process.pid }),
          { flag: "wx", encoding: "utf8" },
        );
      } catch (error) {
        rmdirSync(lock);
        ownsLock = false;
        throw error;
      }
    },
    async releaseLock() {
      await dispatcher?.close();
      if (!ownsLock) return;
      assert.equal(readJson(join(lock, "owner.json")).releaseId, releaseId, "confirmation_lock_owner");
      unlinkSync(join(lock, "owner.json"));
      rmdirSync(lock);
      ownsLock = false;
    },
    async prepare({ observe }) {
      assert.ok(
        /^[a-f0-9]{32}$/i.test(env.CLOUDFLARE_ACCOUNT_ID ?? "") &&
          env.CLOUDFLARE_API_TOKEN &&
          !Object.hasOwn(env, "EOG_MOCK_APPLIED"),
        "confirmation_account_credentials",
      );
      const tool = assertCheckout(),
        original = readOriginalArchive(common, releaseId),
        historicalProof = historicalEvidence(REPO, original.records["release.json"].sha, {
          api,
          receiptRoot: join(common, "local-release-evidence"),
        });
      const proof = toolEvidence(REPO, tool.sha, { api, receiptRoot: join(common, "local-release-evidence") });
      const plan = original.records["do-lifecycle-plan.json"],
        previousSource = sourceProtocol(plan.baseSha);
      const validated = validateOriginalUpload({
        common,
        original,
        historicalProof,
        gitRead,
        source: sourceProtocol(plan.candidateSha),
        previousSource,
        floorEvidenceSha256: acceptedReaderFloor(
          plan,
          original.records["do-lifecycle-before.json"].remote,
          previousSource,
        ),
      });
      const paths = gitRead(["diff", "--name-only", validated.installed.sha, tool.sha]).split(/\r?\n/).filter(Boolean);
      assert.ok(
        paths.length > 0 && paths.every((path) => TRACKER_CONFIRMATION_PATHS.has(path)),
        "confirmation_tool_must_be_ops_only",
      );
      const base = {
        ...validated,
        verificationProfile: verificationProfile(env.RELEASE_VERIFICATION_PROFILE),
        strictInputs: strictInputs(),
        originalFiles: original.files,
        originalProofSha256: digest(canonical(historicalProof)),
        tool: { ...tool, prNumber: proof.number, proofSha256: digest(canonical(proof)) },
        authorityFiles: authorityModulesForStages(historicalProof.stage, proof.stage).map((path) => ({
          path,
          sha256: digest(gitRead(["show", `${tool.sha}:${path}`], false)),
        })),
      };
      assert.equal(validated.expectedRemote.accountId, env.CLOUDFLARE_ACCOUNT_ID, "confirmation_account_mismatch");
      const intentPath = join(directory, "intent.json"),
        attempted = existsSync(intentPath);
      if (observe) {
        assert.ok(attempted, "confirmation_observe_without_attempt");
        context = readJson(join(directory, "context.json"));
        assert.equal(canonical(context), canonical(base), "confirmation_context_changed");
      } else {
        assert.ok(!existsSync(directory), "confirmation_already_attempted");
        mkdirSync(directory, { recursive: true });
        context = base;
        durableJson(join(directory, "context.json"), context);
        durableJson(join(directory, "original-proof.json"), historicalProof);
        durableJson(join(directory, "tool-proof.json"), proof);
        durableJson(intentPath, {
          kind: "tracker-upload-confirmation-intent",
          releaseId,
          contextSha256: digest(canonical(context)),
        });
      }
      return { ...context, attempted, contextSha256: digest(canonical(context)) };
    },
    events: async () => readConfirmationEvents(directory),
    append: async (type, data) => {
      if (context && existsSync(directory)) appendConfirmationEvent(directory, type, data);
    },
    async snapshot() {
      assertCheckout();
      const remote = await inspectRemoteState({
        run: readWrangler,
        fetchImpl: (url, init) =>
          readonlyService(env.CLOUDFLARE_ACCOUNT_ID, () =>
            fetchImpl(url, { ...init, signal: AbortSignal.timeout(20000) }),
          ),
        accountId: env.CLOUDFLARE_ACCOUNT_ID,
        token: env.CLOUDFLARE_API_TOKEN,
      });
      const deployment = await readWrangler(["deployments", "status", "--name", WORKER, "--json"]),
        version = await readWrangler(["versions", "view", remote.versionId, "--name", WORKER, "--json"]),
        baselineVersion = await readWrangler([
          "versions",
          "view",
          context.previousRemote.versionId,
          "--name",
          WORKER,
          "--json",
        ]);
      const response = await fetchImpl("https://p.isuyee.com/api/health", {
        redirect: "error",
        signal: AbortSignal.timeout(20000),
      });
      assert.equal(response.status, 200, "confirmation_health_http");
      snapshot = {
        remote,
        deployment,
        version: { ...version, resources: nonsecretResources(version) },
        baselineVersion: { ...baselineVersion, resources: nonsecretResources(baselineVersion) },
        health: await response.json(),
      };
      assertConfirmationSnapshot(snapshot, context);
      const current = await readWrangler(["deployments", "status", "--name", WORKER, "--json"]);
      assert.equal(
        canonical(activeDeployment(current)),
        canonical(activeDeployment(deployment)),
        "confirmation_snapshot_stability",
      );
      snapshotFile = archive("snapshot", snapshot);
      return snapshot;
    },
    async captureBefore() {
      const rows = assertCaptureState(await captureRows(), context, "before");
      archive("capture-before", rows);
      return rows;
    },
    async verifyStrict() {
      assert.equal(canonical(strictInputs()), canonical(context.strictInputs), "confirmation_strict_inputs_changed");
      let output;
      if (context.verificationProfile === "deployment-smoke") {
        const configText = gitRead(["show", `${context.installed.sha}:wrangler.jsonc`], false);
        output = renderVerificationOutput(
          deploymentSmokeVerification({
            expected: context.expectedRemote,
            protocol: context.source.protocol,
            source: {
              sha: context.installed.sha,
              tree: context.installed.tree,
              stageHead: context.stageHead,
              stageScriptSha256: context.stageScriptSha256,
              artifactSha256: context.artifactSha256,
              configSha256: digest(configText),
            },
            configText,
            snapshot,
            previousVersionId: context.previousRemote.versionId,
          }),
        );
      } else
        output = command(process.execPath, ["ops/scripts/dev/prod-verify.mjs", "https://p.isuyee.com"], {
          timeout: 180000,
          trim: false,
          childEnv: {
            ...env,
            RELEASE_VERIFICATION_PROFILE: "strict-eight",
            SMOKE_REQUIRE_AUTH: "1",
            SMOKE_REQUIRE_CLICK: "1",
            EXPECTED_VERSION_ID: context.expectedRemote.versionId,
            EXPECTED_VERSION_TAG: context.expectedRemote.versionTag,
          },
        });
      const proof = strictVerificationProof(output);
      durableExclusive(join(directory, "strict-output.txt"), output);
      return proof;
    },
    async insertCapture() {
      const sql = captureReleaseSql({
        deployment: snapshot.deployment,
        version: snapshot.version,
        health: snapshot.health,
        expectedTag: context.expectedRemote.versionTag,
        expectedMessage: context.expectedRemote.versionMessage,
      });
      const result = await rawWrangler(["d1", "execute", target().databaseId, "--remote", "--json", "--command", sql]);
      assert.ok(
        Array.isArray(result) && result.length === 1 && result[0].success === true && result[0].meta?.changes === 1,
        "confirmation_capture_insert_unknown",
      );
    },
    async captureAfter() {
      const rows = assertCaptureState(await captureRows(), context, "after");
      captureFile = archive("capture-after", rows);
      return rows;
    },
    async seal() {
      assertCheckout();
      assert.equal(canonical(strictInputs()), canonical(context.strictInputs), "confirmation_strict_inputs_changed");
      const contextSha256 = digest(canonical(context)),
        events = readConfirmationEvents(directory),
        intent = events.find((e) => e.type === "capture-intent");
      assert.ok(intent && snapshotFile && captureFile, "confirmation_seal_incomplete");
      const confirmation = {
        kind: "confirmed-upload",
        schemaVersion: 1,
        releaseId,
        contextSha256,
        snapshotFile,
        captureFile,
        captureIntentSha256: digest(canonical(intent)),
        files: fileManifest(directory),
        completedAt: new Date().toISOString(),
      };
      const confirmationFile = `confirmation-${String(events.length).padStart(4, "0")}.json`;
      durableJson(join(directory, confirmationFile), confirmation);
      const indices = join(common, "local-upload-confirmed-deployments");
      mkdirSync(indices, { recursive: true });
      const indexPath = join(indices, `${context.expectedRemote.deploymentId}.json`);
      const index = {
        kind: "confirmed-upload",
        schemaVersion: 1,
        releaseId,
        confirmationFile,
        confirmationSha256: digest(readFileSync(join(directory, confirmationFile))),
      };
      assertConfirmationCandidate({ common, releaseId, sourceProtocol, acceptedReaderFloor, gitRead }, index);
      if (!existsSync(indexPath)) writeAuthority(indexPath, index);
      return readConfirmedUpload({ common, releaseId, sourceProtocol, acceptedReaderFloor, gitRead });
    },
  };
}

export async function confirmUploadedRelease(input, options) {
  return executeUploadConfirmation(input, createUploadConfirmationIo({ ...options, releaseId: input.releaseId }));
}
