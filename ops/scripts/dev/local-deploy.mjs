import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  unlinkSync,
  rmdirSync,
  realpathSync,
  statSync,
  existsSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ProxyAgent } from "undici";
import ts from "typescript";
import {
  executeLifecycle,
  artifactManifest,
  inspectRemoteState,
  parseReleaseProvenance,
  planDeliveryProtocol,
  verifyDeliveryProtocolHealth,
  deliveryProtocolSource,
} from "../ci/do-lifecycle.mjs";
import { activeDeployment, healthyRelease, releaseFromCloudflare } from "../ci/release-record.mjs";
import {
  captureReleaseTarget,
  revokeCaptureRelease,
  registerCaptureRelease,
} from "../ci/progression-capture-release.mjs";
import { parseSmokeFixture } from "./prod-smoke.mjs";
import { guardedMigration } from "./manual-release.mjs";
import { validBypassProof } from "./local-release-evidence.mjs";
import { createAcceptedReaderFloor } from "./local-reader-floor.mjs";
import { verifyFixtureReleaseArchive } from "./fixture-stage-evidence.mjs";
import { isSnapshotCommand, readonlyCommand, snapshotCommandError } from "./cloudflare-readonly.mjs";
import { BOT_PREVIEW_ARCHIVE, BOT_PREVIEW_MODE, verifyPreviewReleaseArchive } from "./remote-preview-stage.mjs";
import {
  verificationProfile,
  deploymentSmokeVerification,
  parseVerificationOutput,
  renderVerificationOutput,
} from "./release-verification-profile.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const WORKER = "keitaro-benchmark-cf";
const REPO = "isuyee88/keitaro-benchmark-cf";
// Reviewed PR #332 is the only pre-protocol binary admitted as a v1 compatibility floor.
const LEGACY_DELIVERY_SHA = "c680e05290be95207f189fe89824a6aa70b96e90";
const canonical = (value) =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(",")}]`
    : value && typeof value === "object"
      ? `{${Object.keys(value)
          .sort()
          .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
          .join(",")}}`
      : JSON.stringify(value);
const digest = (value) => createHash("sha256").update(value).digest("hex");

export async function deployLocalRelease(input, options) {
  return executeLocalDeploy(input, createLocalDeployIo({ ...input, ...options }));
}

/** Same sorted file manifest as lifecycle artifactManifest; used by the local stage receipt. */
export function builtArtifactSha256(root = ROOT) {
  const dist = realpathSync(join(root, "dist"));
  const files = [];
  function visit(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) throw new Error("Built artifact symlinks are unsupported");
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile())
        files.push({
          path: relative(dist, path).replaceAll("\\", "/"),
          sha256: digest(readFileSync(path)),
          bytes: statSync(path).size,
        });
      else throw new Error("Unsupported built artifact entry");
    }
  }
  visit(dist);
  if (!files.length) throw new Error("Built artifact empty");
  return digest(canonical(files));
}

/** All unsafe effects are explicit IO; failed upload is reconciled even when the CLI exits nonzero. */
export async function executeLocalDeploy({ identity, proof }, io) {
  if (!parseReleaseProvenance(`gh-${identity.sha}`, identity.message))
    throw new Error("Release identity message is not valid provenance");
  await io.acquireLock(identity);
  let uploadAttempted = false;
  let failedStep;
  let plan;
  let previous;
  let recovery;
  const step = async (name, action) => {
    failedStep = name;
    return action();
  };
  /** 自定义 IO（测试夹具）没有 markManualRecovery 时退化为保留 current 的内存对象。 */
  const manualRecovery = async (reason) => {
    if (typeof io.markManualRecovery === "function") return io.markManualRecovery(reason);
    return { ...(recovery ?? {}), action: "manual", reason, current: recovery?.current ?? null };
  };
  try {
    await step("prerequisites", () => io.assertPrerequisites());
    await step("main-before-prepare", () => io.assertMain());
    previous = await step("snapshot", () => io.snapshot());
    plan = await step("lifecycle-prepare", () => io.lifecycle("prepare"));
    await step("artifact-check", () => io.assertArtifact(proof));
    await step("lifecycle-artifact", () => io.lifecycle("artifact"));
    await step("drift", () => io.drift());
    await step("migrate", () => io.migrate());
    await step("capture-revoke", () => io.revoke());
    await step("main-before-upload", () => io.assertMain());
    await step("lifecycle-before-upload", () => io.lifecycle("before-upload"));
    uploadAttempted = true;
    await step("upload", () => io.upload(identity));
    await step("lifecycle-after-upload", () => io.lifecycle("after-upload"));
    const release = await step("release-record", () => io.readRelease(identity));
    await step("verify-strict", () => io.verifyStrict(release));
    await step("capture-register", () => io.register(identity, release));
    const result = {
      mode: "local",
      status: "success",
      evidenceMode: io.bypass === true ? "bypass" : "strict",
      ...(io.bypass === true
        ? { bypassReasons: identity.bypassReasons ?? [], stage: null, floorEvidenceSha256: null }
        : proof?.stage?.mode
          ? { stageMode: proof.stage.mode }
          : {}),
      sha: identity.sha,
      tree: identity.tree,
      prNumber: identity.prNumber,
      releaseId: identity.releaseId,
      ...release,
    };
    await step("success-record", () => io.writeRecord(result));
    return result;
  } catch (error) {
    if (uploadAttempted) {
      try {
        recovery = await io.lifecycle("recover");
        if (recovery?.action === "rollback" && plan?.floorKind === "verified-installed-floor")
          recovery = await manualRecovery(
            "Verified installed floor is valid only for its original deployment; reconcile manually",
          );
        if (recovery?.action === "rollback" && plan?.rollbackAllowed === true) {
          try {
            await io.lifecycle("before-rollback");
            await io.revoke();
            await io.rollback(previous, identity);
            await io.confirmRollback(previous);
            recovery = { ...recovery, rollback: "confirmed" };
          } catch {
            // 回滚失败：保留已观察到的 current（confirm-upload 续验需要它），并让两个文件保持同一对象。
            recovery = await manualRecovery("Recovery could not be confirmed; inspect retained local release evidence");
          }
        }
      } catch {
        recovery = await manualRecovery("Recovery could not be confirmed; inspect retained local release evidence");
      }
    }
    await io.writeRecord({
      mode: "local",
      status: "failure",
      ...(io.bypass === true ? { evidenceMode: "bypass", bypassReasons: identity.bypassReasons ?? [] } : {}),
      sha: identity.sha,
      tree: identity.tree,
      prNumber: identity.prNumber,
      releaseId: identity.releaseId,
      uploadAttempted,
      failedStep,
      errorCode: "LOCAL_RELEASE_STEP_FAILED",
      recovery: recovery ?? null,
    });
    throw new Error(
      `Local release failed${failedStep ? ` at ${failedStep}` : ""}${recovery ? `; recovery=${recovery.action}${recovery.rollback ? ", rollback confirmed" : ""}` : " before upload"}. ${error instanceof Error ? error.message : "Operation failed"}`,
      { cause: error },
    );
  } finally {
    await io.releaseLock(identity);
  }
}

/** Real adapter: explicit local provenance, one host-wide repository lock, and no GitHub runner impersonation. */
export function createLocalDeployIo({
  identity,
  proof,
  api,
  bypass = false,
  root = ROOT,
  env = process.env,
  invoke = spawnSync,
  fetchImpl: fetchOverride,
  writeFile = writeFileSync,
}) {
  const run = (program, args, { timeout = 120000, childEnv = env, trim = true } = {}) => {
    const result = invoke(program, args, {
      cwd: root,
      env: childEnv,
      encoding: "utf8",
      shell: false,
      windowsHide: true,
      timeout,
      maxBuffer: 8 * 1024 * 1024,
    });
    if (result.error || result.signal || result.status !== 0) {
      const error = snapshotCommandError(result);
      // 可用时保留纯净的数字命令退出码，供 #322 结构化诊断分类使用。
      if (Number.isInteger(result.status)) error.exitCode = result.status;
      throw error;
    }
    const output = String(result.stdout ?? "");
    return trim ? output.trim() : output;
  };
  const git = (args, trim = true) => run("git", args, { trim });
  const common = resolve(root, git(["rev-parse", "--git-common-dir"]));
  const lock = join(common, "local-release.lock");
  const directory = join(common, "local-releases", identity.releaseId);
  const file = (name) => join(directory, name);
  const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
  const writeJson = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + "\n");
  const node = (args, options) => run(process.execPath, args, options);
  const wrangler = (args, options) => node([join(root, "node_modules/wrangler/bin/wrangler.js"), ...args], options);
  const wranglerJson = async (args) => {
    const invokeOnce = () => wrangler([...args, "--config", join(root, "wrangler.jsonc")]);
    const out = isSnapshotCommand(args) ? await readonlyCommand(args, invokeOnce) : invokeOnce();
    try {
      return JSON.parse(out);
    } catch {
      throw new Error("Cloudflare JSON evidence unavailable; raw output withheld");
    }
  };
  const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", readFileSync(join(root, "wrangler.jsonc"), "utf8"));
  if (parsed.error || !parsed.config) throw new Error("Release configuration invalid");
  const target = captureReleaseTarget(parsed.config);
  const proxy = env.PROXY_URL;
  let dispatcher, releaseSnapshot, protocolHealth;
  const fetchImpl = (url, options) => {
    if (fetchOverride) return fetchOverride(url, options);
    if (proxy && !dispatcher) dispatcher = new ProxyAgent(proxy);
    return fetch(url, { ...options, ...(dispatcher ? { dispatcher } : {}) });
  };
  const remoteState = () =>
    inspectRemoteState({
      run: wranglerJson,
      fetchImpl,
      accountId: env.CLOUDFLARE_ACCOUNT_ID,
      token: env.CLOUDFLARE_API_TOKEN,
      baselineVersionId: env.LOCAL_RELEASE_BASELINE_VERSION,
    });
  const lifecycleIo = {
    identity,
    bypass,
    accountId: env.CLOUDFLARE_ACCOUNT_ID,
    remoteState,
    writeJson,
    readJson,
    file,
    git,
    output: () => {},
    artifactManifest: (plan) => artifactManifest(plan, root),
  };
  const assert = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  /** Bypass evidence must stay honest while binding the exact release identity and real build hash. */
  const artifactSha256 = () => {
    if (bypass) {
      if (!validBypassProof(proof))
        throw new Error("Bypass deployment requires honest skipped-stage evidence and a verified build artifact");
      assert(
        proof.mainSha === identity.sha && proof.trees.merge === identity.tree && proof.number === identity.prNumber,
        "Bypass evidence does not bind the release identity",
      );
      return proof.build.artifactSha256;
    }
    const value = proof?.stage?.build?.artifactSha256;
    if (!value) throw new Error("Verified build artifact required");
    return value;
  };
  const sourceProtocol = (sha) => {
    const source = (path) => run("git", ["show", `${sha}:${path}`], { trim: false });
    const text = source("wrangler.jsonc");
    const config = ts.parseConfigFileTextToJson("wrangler.jsonc", text);
    assert(!config.error && config.config, "Landing protocol Git configuration unavailable");
    return deliveryProtocolSource(
      source("shared/landing-delivery-release.ts"),
      source("src/routes/health.ts"),
      config.config,
    );
  };
  const readHealth = async () => {
    const response = await fetchImpl("https://p.isuyee.com/api/health", {
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    assert(response.status === 200, "Landing protocol edge health unavailable");
    return response.json();
  };
  const VERIFY_DEADLINE_MS = 90_000;
  const VERIFY_RETRY_MS = 10_000;
  const verifyRemoteProtocol = async (remote, protocol, legacy = false) => {
    // #1098：上传后首次读 /api/health 可能撞上 Cloudflare 全局滚动尚未把流量切到新版本，
    // 单次读取会被误判为“版本不匹配”而回滚。改为有界轮询等待线上版本/健康/协议与本次上传一致，
    // 保留原有回滚语义；超时后失败时错误信息含逐字段比对明细。
    const deadline = Date.now() + VERIFY_DEADLINE_MS;
    let lastError = null;
    let health = null;
    for (;;) {
      try {
        health = await readHealth();
      } catch (error) {
        lastError = error;
        health = null;
      }
      if (health) {
        const versionMatch =
          health.cloudflareVersion?.id === remote.versionId &&
          (health.cloudflareVersion?.tag ?? null) === remote.versionTag;
        const protocolMatch = legacy
          ? health.landingDeliveryProtocol === undefined
          : JSON.stringify(health.landingDeliveryProtocol) === JSON.stringify(protocol);
        const healthy = healthyRelease(health);
        if (healthy && versionMatch && protocolMatch) break;
        lastError = new Error(
          `health mismatch: versionId=${String(health.cloudflareVersion?.id)} (want ${remote.versionId}) ` +
            `tag=${String(health.cloudflareVersion?.tag ?? null)} (want ${String(remote.versionTag)}) ` +
            `landingDeliveryProtocol=${JSON.stringify(health.landingDeliveryProtocol)} (want ${JSON.stringify(protocol)}) ` +
            `healthy=${healthy}`,
        );
      }
      if (Date.now() >= deadline) break;
      await new Promise((resolveSleep) => setTimeout(resolveSleep, VERIFY_RETRY_MS));
    }
    if (!health)
      throw new Error(
        `Landing delivery protocol, health or version does not match the source plan after ${Math.round((Date.now() - (deadline - VERIFY_DEADLINE_MS)) / 1000)}s: ` +
          (lastError?.message ?? "edge health unavailable"),
      );
    if (legacy) {
      assert(
        healthyRelease(health) && health.landingDeliveryProtocol === undefined,
        "Known legacy Landing reader health or actual version is unproven",
      );
    } else verifyDeliveryProtocolHealth(health, remote.versionId, remote.versionTag, protocol);
    assert(
      canonical(await remoteState()) === canonical(remote),
      "Landing protocol deployment changed during health verification",
    );
    protocolHealth = { remote, health };
  };
  const acceptedReaderFloor = createAcceptedReaderFloor({ common, sourceProtocol, readJson, gitRead: git });
  const verifyFloor = async (plan, protocolPlan, remote, restored = false) => {
    const legacy = plan.baseSha === LEGACY_DELIVERY_SHA;
    const baseline = readJson(file("do-lifecycle-before.json")).remote;
    if (restored)
      assert(
        remote.versionId === baseline.versionId &&
          remote.versionTag === baseline.versionTag &&
          remote.versionMessage === baseline.versionMessage &&
          remote.migrationTag === baseline.migrationTag &&
          canonical(remote.codeProvenance ?? null) === canonical(baseline.codeProvenance ?? null),
        "Restored Landing reader does not match the recorded rollback target",
      );
    if (!legacy) {
      const source = sourceProtocol(plan.baseSha);
      assert(canonical(source) === canonical(protocolPlan.previousSource), "Landing reader floor source changed");
      if (!bypass)
        assert(
          acceptedReaderFloor(plan, restored ? baseline : remote, source) === protocolPlan.floorEvidenceSha256,
          "Landing reader floor acceptance changed",
        );
    }
    await verifyRemoteProtocol(remote, protocolPlan.previous, legacy);
  };
  const prepareProtocol = async () => {
    const plan = readJson(file("do-lifecycle-plan.json"));
    const remote = readJson(file("do-lifecycle-before.json")).remote;
    const source = sourceProtocol(identity.sha);
    const legacy = plan.baseSha === LEGACY_DELIVERY_SHA;
    const previousSource = legacy ? null : sourceProtocol(plan.baseSha);
    const previous = legacy ? { reader: 1, publisher: 1 } : previousSource.protocol;
    const compatibility = planDeliveryProtocol(previous, source.protocol);
    const protocolPlan = {
      schemaVersion: 1,
      candidateSha: identity.sha,
      candidateTree: identity.tree,
      previousVersionId: remote.versionId,
      previousDeploymentId: remote.deploymentId,
      previousVersionTag: remote.versionTag,
      ...compatibility,
      source,
      previousSource,
      floorEvidenceSha256: legacy || bypass ? null : acceptedReaderFloor(plan, remote, previousSource),
    };
    await verifyFloor(plan, protocolPlan, remote);
    writeJson(file("delivery-protocol-plan.json"), protocolPlan);
    const floorKind = !legacy && !bypass ? acceptedReaderFloor.leaf(plan, remote, previousSource).kind : null;
    writeJson(file("do-lifecycle-plan.json"), {
      ...plan,
      deliveryProtocol: compatibility,
      ...(floorKind === "verified-installed-floor" ? { floorKind } : {}),
    });
  };
  const loadProtocolPlan = () => {
    const plan = readJson(file("do-lifecycle-plan.json"));
    const protocolPlan = readJson(file("delivery-protocol-plan.json"));
    assert(
      protocolPlan.schemaVersion === 1 &&
        protocolPlan.candidateSha === identity.sha &&
        protocolPlan.candidateTree === identity.tree &&
        protocolPlan.previousVersionId === plan.previousVersionId &&
        protocolPlan.previousDeploymentId === plan.previousDeploymentId &&
        protocolPlan.previousVersionTag === plan.previousVersionTag &&
        canonical(protocolPlan.source) === canonical(sourceProtocol(identity.sha)) &&
        canonical(planDeliveryProtocol(protocolPlan.previous, protocolPlan.candidate)) ===
          canonical(plan.deliveryProtocol),
      "Landing protocol plan does not belong to this exact release",
    );
    return { plan, protocolPlan };
  };
  const checkCandidateProtocol = async (remote, plan, protocolPlan) => {
    assert(
      remote?.versionTag === `gh-${identity.sha}` && remote.versionMessage === identity.message,
      "Landing protocol release ownership is unproven",
    );
    if (plan.baseSha !== LEGACY_DELIVERY_SHA && !bypass)
      assert(
        acceptedReaderFloor(plan, readJson(file("do-lifecycle-before.json")).remote, protocolPlan.previousSource) ===
          protocolPlan.floorEvidenceSha256,
        "Landing rollback reader acceptance changed",
      );
    await verifyRemoteProtocol(remote, protocolPlan.candidate);
  };
  const assertRollbackAuthority = (plan, protocolPlan) => {
    if (plan.baseSha === LEGACY_DELIVERY_SHA || bypass) return;
    const leaf = acceptedReaderFloor.leaf(
      plan,
      readJson(file("do-lifecycle-before.json")).remote,
      protocolPlan.previousSource,
    );
    assert(
      leaf.kind !== "verified-installed-floor",
      "Verified installed floor cannot authorize a new rollback deployment",
    );
  };
  let ownsLock = false;
  return {
    bypass,
    acquireLock: async () => {
      mkdirSync(dirname(lock), { recursive: true });
      try {
        mkdirSync(lock);
      } catch {
        throw new Error(
          "Another local release owns the repository lock; inspect it instead of deleting or retrying automatically",
        );
      }
      ownsLock = true;
      try {
        writeJson(join(lock, "owner.json"), {
          releaseId: identity.releaseId,
          sha: identity.sha,
          pid: process.pid,
          startedAt: new Date().toISOString(),
        });
        mkdirSync(directory, { recursive: true });
      } catch (error) {
        // This invocation created the lock; initialization can fail before owner JSON is complete.
        try {
          unlinkSync(join(lock, "owner.json"));
        } catch (unlinkError) {
          if (unlinkError.code !== "ENOENT") throw unlinkError;
        }
        rmdirSync(lock);
        ownsLock = false;
        throw error;
      }
    },
    releaseLock: async () => {
      await dispatcher?.close();
      if (!ownsLock) return;
      const owner = readJson(join(lock, "owner.json"));
      if (owner.releaseId !== identity.releaseId)
        throw new Error("Release lock ownership changed; automatic unlock blocked");
      unlinkSync(join(lock, "owner.json"));
      rmdirSync(lock);
      ownsLock = false;
    },
    assertPrerequisites: async () => {
      if (!/^[a-f0-9]{32}$/i.test(env.CLOUDFLARE_ACCOUNT_ID ?? "") || !env.CLOUDFLARE_API_TOKEN)
        throw new Error("Explicit Cloudflare account credentials required");
      if (Object.hasOwn(env, "EOG_MOCK_APPLIED")) throw new Error("Local release refuses mock migration evidence");
      const profile = verificationProfile(env.RELEASE_VERIFICATION_PROFILE);
      if (profile === "strict-eight") {
        if (!env.AUTH_VARS_FILE || !env.SMOKE_CLICK_FIXTURE_FILE)
          throw new Error(
            "Strict production verification requires AUTH_VARS_FILE and SMOKE_CLICK_FIXTURE_FILE before release",
          );
        const vars = Object.fromEntries(
          readFileSync(env.AUTH_VARS_FILE, "utf8")
            .split(/\r?\n/)
            .flatMap((line) => {
              const match = line.match(/^([A-Z_]+)=(.*)$/);
              return match ? [[match[1], match[2]]] : [];
            }),
        );
        if (!vars.ADMIN_USERNAME || !vars.ADMIN_PASSWORD)
          throw new Error("Strict production authentication prerequisites missing");
        parseSmokeFixture(readJson(env.SMOKE_CLICK_FIXTURE_FILE));
      }
      artifactSha256();
      if (proof.stage?.mode === "local-fixture+remote-contract") {
        const receipt = join(common, "local-release-evidence", proof.pr.headRefOid);
        const archive = {
          business: readFileSync(join(receipt, "business.json"), "utf8"),
          remote: readFileSync(join(receipt, "remote-contract.json"), "utf8"),
        };
        verifyFixtureReleaseArchive(proof.stage, archive, (args) => git(args, false));
        writeJson(file("fixture-stage-archive.json"), archive);
      }
      if (proof.stage?.mode === BOT_PREVIEW_MODE) {
        const receiptRoot = join(common, "local-release-evidence");
        const receipt = join(receiptRoot, proof.pr.headRefOid);
        const archive = {
          business: readFileSync(join(receipt, "business.json"), "utf8"),
          preview: readFileSync(join(receipt, "remote-preview.json"), "utf8"),
        };
        verifyPreviewReleaseArchive(proof.stage, archive, receiptRoot, (args) => git(args, false));
        writeJson(file(BOT_PREVIEW_ARCHIVE), archive);
      }
      if (profile === "deployment-smoke" || proof.stage?.mode === BOT_PREVIEW_MODE)
        writeJson(file("local-source-evidence.json"), proof);
    },
    assertMain: async () => {
      if (
        git(["status", "--porcelain", "--untracked-files=normal"]) ||
        git(["rev-parse", "HEAD"]) !== identity.sha ||
        git(["rev-parse", "HEAD^{tree}"]) !== identity.tree
      )
        throw new Error("Release checkout changed");
      const main = await api(`repos/${REPO}/git/ref/heads/main`);
      if (main?.object?.sha !== identity.sha) throw new Error("Remote main advanced; release stopped before upload");
    },
    snapshot: async () => {
      const snapshot = await wranglerJson(["deployments", "status", "--name", WORKER, "--json"]);
      activeDeployment(snapshot);
      writeJson(file("previous-deployment.json"), snapshot);
      return snapshot;
    },
    /**
     * 手动回退：读取已写出的 recovery（可能含 current 观察值），改写为 action=manual 并写回同一个文件。
     * 返回的对象必须与 release.json 里的 recovery 字节一致，否则 confirm-upload 无法续验（2026-11-16 事故）。
     */
    markManualRecovery: async (reason) => {
      let current = null;
      try {
        current = readJson(file("do-lifecycle-recovery.json"));
      } catch {
        current = null;
      }
      let fallback = {};
      if (!current) {
        try {
          const stored = readJson(file("do-lifecycle-plan.json"));
          fallback = { mode: stored.mode, rollbackAllowed: stored.rollbackAllowed };
        } catch {
          fallback = { mode: "ordinary", rollbackAllowed: true };
        }
      }
      const recovery = { ...(current ?? {}), ...fallback, action: "manual", reason };
      if (recovery.current === undefined) recovery.current = null;
      writeJson(file("do-lifecycle-recovery.json"), recovery);
      return recovery;
    },
    lifecycle: async (action) => {
      await executeLifecycle(action, lifecycleIo);
      if (action === "prepare") {
        await prepareProtocol();
        return readJson(file("do-lifecycle-plan.json"));
      }
      const { plan, protocolPlan } = loadProtocolPlan();
      if (action === "before-upload")
        await verifyFloor(plan, protocolPlan, readJson(file("do-lifecycle-before.json")).remote);
      if (action === "after-upload")
        await checkCandidateProtocol(readJson(file("do-lifecycle-after.json")), plan, protocolPlan);
      if (action === "before-rollback") {
        assertRollbackAuthority(plan, protocolPlan);
        await checkCandidateProtocol(readJson(file("do-lifecycle-recovery.json")).current, plan, protocolPlan);
      }
      if (action === "recover") {
        let recovery = readJson(file("do-lifecycle-recovery.json"));
        try {
          if (recovery.action === "rollback") {
            assertRollbackAuthority(plan, protocolPlan);
            await checkCandidateProtocol(recovery.current, plan, protocolPlan);
          } else if (recovery.action === "none") await verifyFloor(plan, protocolPlan, recovery.current);
        } catch {
          recovery = {
            ...recovery,
            action: "manual",
            reason: "Landing delivery protocol or accepted rollback reader is unproven; preserve release evidence",
          };
          writeJson(file("do-lifecycle-recovery.json"), recovery);
        }
        return recovery;
      }
    },
    drift: async () => {
      node(["ops/scripts/dev/d1-drift-check.mjs"]);
    },
    migrate: async () => {
      guardedMigration("prod", { env, runNode: (args) => node(args), runWrangler: (args) => wrangler(args) });
    },
    assertArtifact: async () => {
      const actual = artifactManifest(readJson(file("do-lifecycle-plan.json")), root);
      if (actual.artifactSha256 !== artifactSha256())
        throw new Error(
          bypass
            ? "Built artifact changed after bypass build verification"
            : "Built artifact changed since local stage verification",
        );
    },
    revoke: async () => revokeCaptureRelease(target, wranglerJson),
    upload: async () => {
      const out = wrangler(
        ["deploy", "--var", "ENVIRONMENT:prod", "--tag", `gh-${identity.sha}`, "--message", identity.message],
        { timeout: 180000 },
      );
      writeJson(file("upload-result.json"), { completed: true, outputSha256: digest(out) });
      // #373：wrangler.jsonc 的 custom_domain routes 是声明式的，deploy 会删除运行期
      // 经 admin API attach 的域。这里在部署成功后立即按 D1 重建，避免「部署一次掉一批域名」。
      // 非阻断：失败只告警并记录证据，不让发布失败（否则会把一次正常的域名重挂变成回滚触发）。
      try {
        node(["ops/scripts/dev/worker-domain-reconcile.mjs", "--evidence", file("domain-reconcile.json")], {
          timeout: 180000,
        });
      } catch (error) {
        console.warn(
          `[deploy] Custom Domain 对账未完成：${error instanceof Error ? error.message : String(error)}（可手动运行 node ops/scripts/dev/worker-domain-reconcile.mjs）`,
        );
      }
    },
    readRelease: async () => {
      const snapshot = await wranglerJson(["deployments", "status", "--name", WORKER, "--json"]);
      const active = activeDeployment(snapshot);
      const version = await wranglerJson([
        "versions",
        "view",
        active.versions[0].version_id,
        "--name",
        WORKER,
        "--json",
      ]);
      const release = releaseFromCloudflare(snapshot, version, {
        tag: `gh-${identity.sha}`,
        message: identity.message,
      });
      const current = activeDeployment(await wranglerJson(["deployments", "status", "--name", WORKER, "--json"]));
      if (current.id !== release.deployment_id || current.versions[0].version_id !== release.version_id)
        throw new Error("Active deployment changed while recording local release");
      writeJson(file("cloudflare-release.json"), release);
      const { protocolPlan } = loadProtocolPlan();
      const artifact = readJson(file("do-lifecycle-artifact.json"));
      releaseSnapshot = { deployment: snapshot, version, remote: readJson(file("do-lifecycle-after.json")) };
      return {
        ...release,
        deliveryProtocol: {
          protocol: protocolPlan.candidate,
          planSha256: digest(canonical(protocolPlan)),
          artifactSha256: artifact.artifactSha256,
        },
      };
    },
    verifyStrict: async (release) => {
      if (verificationProfile(env.RELEASE_VERIFICATION_PROFILE) === "deployment-smoke") {
        const configText = git(["show", `${identity.sha}:wrangler.jsonc`], false),
          before = readJson(file("do-lifecycle-before.json")).remote,
          baselineVersion = await wranglerJson(["versions", "view", before.versionId, "--name", WORKER, "--json"]),
          { protocolPlan } = loadProtocolPlan();
        assert(
          releaseSnapshot && canonical(releaseSnapshot.remote) === canonical(protocolHealth?.remote),
          "Deployment smoke lacks exact lifecycle health observation",
        );
        const verification = deploymentSmokeVerification({
          expected: releaseSnapshot.remote,
          protocol: protocolPlan.candidate,
          source: {
            sha: identity.sha,
            tree: identity.tree,
            stageHead: proof.pr.headRefOid,
            ...(bypass
              ? { stageScriptSha256: null, stageSkipped: true, evidenceMode: "bypass" }
              : { stageScriptSha256: proof.stage.check.sha256 }),
            artifactSha256: bypass ? artifactSha256() : proof.stage.build.artifactSha256,
            configSha256: digest(configText),
          },
          configText,
          snapshot: { ...releaseSnapshot, baselineVersion, health: protocolHealth.health },
          previousVersionId: before.versionId,
          environment: "prod",
        });
        writeJson(file("verification.json"), verification);
        writeFile(file("verification-output.txt"), renderVerificationOutput(verification));
        return;
      }
      const out = node(["ops/scripts/dev/prod-verify.mjs", "https://p.isuyee.com"], {
        timeout: 180000,
        childEnv: {
          ...env,
          RELEASE_VERIFICATION_PROFILE: "strict-eight",
          SMOKE_REQUIRE_AUTH: "1",
          SMOKE_REQUIRE_CLICK: "1",
          EXPECTED_VERSION_ID: release.version_id,
          EXPECTED_VERSION_TAG: release.version_tag,
        },
      });
      parseVerificationOutput(out);
      writeJson(file("verification.json"), { status: "all-passed", passed: 8, failed: 0, skipped: 0 });
    },
    register: async () =>
      registerCaptureRelease(
        target,
        {
          base: "https://p.isuyee.com",
          tag: `gh-${identity.sha}`,
          message: identity.message,
          releaseId: identity.releaseId,
        },
        {
          run: wranglerJson,
          // #322：注册失败时把受限的结构化诊断写到 release.json 旁边。
          writeDiagnostic: (diagnostic) => writeJson(file("capture-register-diagnostic.json"), diagnostic),
          fetchHealth: async (base) => {
            const response = await fetchImpl(`${base}/api/health`, {
              redirect: "error",
              signal: AbortSignal.timeout(20000),
            });
            if (response.status !== 200) throw new Error("Capture release health unavailable");
            return response.json();
          },
        },
      ),
    rollback: async (previous) => {
      const { plan, protocolPlan } = loadProtocolPlan();
      assertRollbackAuthority(plan, protocolPlan);
      const active = activeDeployment(previous);
      wrangler(
        [
          "rollback",
          active.versions[0].version_id,
          "--yes",
          "--message",
          `Local release recovery ${identity.releaseId}; commit=${identity.sha}`,
        ],
        { timeout: 180000 },
      );
    },
    confirmRollback: async (previous) => {
      const { plan, protocolPlan } = loadProtocolPlan();
      assertRollbackAuthority(plan, protocolPlan);
      const expected = activeDeployment(previous);
      const current = activeDeployment(await wranglerJson(["deployments", "status", "--name", WORKER, "--json"]));
      if (current.versions[0].version_id !== expected.versions[0].version_id)
        throw new Error("Rollback active version could not be confirmed");
      const response = await fetchImpl("https://p.isuyee.com/api/health", {
        redirect: "error",
        signal: AbortSignal.timeout(20000),
      });
      const health = await response.json().catch(() => null);
      if (
        response.status !== 200 ||
        !healthyRelease(health) ||
        health.cloudflareVersion?.id !== expected.versions[0].version_id
      )
        throw new Error("Rollback edge health and restored version could not be confirmed");
      const restored = await remoteState();
      await verifyFloor(plan, protocolPlan, restored, true);
      assert(current.id === restored.deploymentId, "Restored Landing deployment changed before recording evidence");
      const recovery = readJson(file("do-lifecycle-recovery.json"));
      assert(recovery.action === "rollback", "Landing restoration lacks a verified rollback decision");
      const healthEvidence = {
        status: "ok",
        versionId: restored.versionId,
        versionTag: restored.versionTag,
        landingDeliveryProtocol: protocolPlan.previous,
      };
      const baseline = readJson(file("do-lifecycle-before.json")).remote;
      const floor =
        plan.baseSha === LEGACY_DELIVERY_SHA ? null : acceptedReaderFloor(plan, baseline, protocolPlan.previousSource);
      // Both ordinary success and confirmed-upload are revalidated leaves; no success files are fabricated.
      const leaf = floor === null ? null : acceptedReaderFloor.leaf(plan, baseline, protocolPlan.previousSource);
      const successfulFloorSha256 = leaf?.successfulFloorSha256 ?? null;
      const restoration = {
        schemaVersion: 1,
        releaseId: identity.releaseId,
        restored,
        floorSha: plan.baseSha,
        floorTree: plan.baseTree,
        successfulFloorSha256,
        ...(leaf?.kind === "confirmed-upload" ? { floorKind: leaf.kind } : {}),
        protocol: protocolPlan.previous,
        lifecyclePlanSha256: digest(canonical(plan)),
        protocolPlanSha256: digest(canonical(protocolPlan)),
        recoverySha256: digest(canonical(recovery)),
        deploymentSha256: digest(canonical(current)),
        healthSha256: digest(canonical(healthEvidence)),
      };
      writeJson(file("rollback-deployment.json"), current);
      writeJson(file("rollback-health.json"), healthEvidence);
      writeJson(file("rollback-protocol.json"), restoration);
      const restorations = join(common, "local-release-restorations");
      mkdirSync(restorations, { recursive: true });
      const index = { schemaVersion: 1, releaseId: identity.releaseId, proofSha256: digest(canonical(restoration)) };
      const indexPath = join(restorations, `${restored.deploymentId}.json`);
      assert(
        !existsSync(indexPath) || canonical(readJson(indexPath)) === canonical(index),
        "Landing restoration deployment already has different evidence",
      );
      writeJson(indexPath, index);
    },
    writeRecord: async (record) => {
      writeJson(file("release.json"), { ...record, recordedAt: new Date().toISOString() });
      console.log(`[local-release] ${record.status}; evidence=${file("release.json")}`);
    },
  };
}
