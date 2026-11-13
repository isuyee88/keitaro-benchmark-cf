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
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ProxyAgent } from "undici";
import ts from "typescript";
import { executeLifecycle, artifactManifest, inspectRemoteState } from "../ci/do-lifecycle.mjs";
import { activeDeployment, healthyRelease, releaseFromCloudflare } from "../ci/release-record.mjs";
import {
  captureReleaseTarget,
  revokeCaptureRelease,
  registerCaptureRelease,
} from "../ci/progression-capture-release.mjs";
import { parseSmokeFixture } from "./prod-smoke.mjs";
import { guardedMigration } from "./manual-release.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const WORKER = "keitaro-benchmark-cf";
const REPO = "isuyee88/keitaro-benchmark-cf";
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
        if (recovery?.action === "rollback" && plan?.rollbackAllowed === true) {
          await io.lifecycle("before-rollback");
          await io.revoke();
          await io.rollback(previous, identity);
          await io.confirmRollback(previous);
          recovery = { ...recovery, rollback: "confirmed" };
        }
      } catch {
        recovery = {
          action: "manual",
          reason: "Recovery could not be confirmed; inspect retained local release evidence",
        };
      }
    }
    await io.writeRecord({
      mode: "local",
      status: "failure",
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
      `Local release failed${recovery ? `; recovery=${recovery.action}${recovery.rollback ? ", rollback confirmed" : ""}` : " before upload"}. ${error instanceof Error ? error.message : "Operation failed"}`,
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
  root = ROOT,
  env = process.env,
  invoke = spawnSync,
  fetchImpl: fetchOverride,
  writeFile = writeFileSync,
}) {
  const run = (program, args, { timeout = 120000, childEnv = env } = {}) => {
    const result = invoke(program, args, {
      cwd: root,
      env: childEnv,
      encoding: "utf8",
      shell: false,
      windowsHide: true,
      timeout,
      maxBuffer: 8 * 1024 * 1024,
    });
    if (result.error || result.signal || result.status !== 0)
      throw new Error(
        `Local release command ${args[0] ?? program} failed (exit ${result.status ?? "unknown"}); raw output withheld.`,
      );
    return String(result.stdout ?? "").trim();
  };
  const git = (args) => run("git", args);
  const common = resolve(root, git(["rev-parse", "--git-common-dir"]));
  const lock = join(common, "local-release.lock");
  const directory = join(common, "local-releases", identity.releaseId);
  const file = (name) => join(directory, name);
  const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
  const writeJson = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + "\n");
  const node = (args, options) => run(process.execPath, args, options);
  const wrangler = (args, options) => node([join(root, "node_modules/wrangler/bin/wrangler.js"), ...args], options);
  const wranglerJson = async (args) => {
    const out = wrangler([...args, "--config", join(root, "wrangler.jsonc")]);
    try {
      return JSON.parse(out);
    } catch {
      throw new Error("Cloudflare JSON evidence unavailable; raw output withheld");
    }
  };
  const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", readFileSync(join(root, "wrangler.jsonc"), "utf8"));
  if (parsed.error || !parsed.config) throw new Error("Release configuration invalid");
  const target = captureReleaseTarget(parsed.config);
  const proxy = env.PROXY_URL === undefined ? "http://127.0.0.1:7897" : env.PROXY_URL;
  let dispatcher;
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
    accountId: env.CLOUDFLARE_ACCOUNT_ID,
    remoteState,
    writeJson,
    readJson,
    file,
    git,
    output: () => {},
    artifactManifest: (plan) => artifactManifest(plan, root),
  };
  let ownsLock = false;
  return {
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
      if (!proof?.stage?.build?.artifactSha256) throw new Error("Verified build artifact required");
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
    lifecycle: async (action) => {
      await executeLifecycle(action, lifecycleIo);
      if (action === "prepare") return readJson(file("do-lifecycle-plan.json"));
      if (action === "recover") return readJson(file("do-lifecycle-recovery.json"));
    },
    drift: async () => {
      node(["ops/scripts/dev/d1-drift-check.mjs"]);
    },
    migrate: async () => {
      guardedMigration("prod", { env, runNode: (args) => node(args), runWrangler: (args) => wrangler(args) });
    },
    assertArtifact: async () => {
      const actual = artifactManifest(readJson(file("do-lifecycle-plan.json")), root);
      if (actual.artifactSha256 !== proof.stage.build.artifactSha256)
        throw new Error("Built artifact changed since local stage verification");
    },
    revoke: async () => revokeCaptureRelease(target, wranglerJson),
    upload: async () => {
      const out = wrangler(
        ["deploy", "--var", "ENVIRONMENT:prod", "--tag", `gh-${identity.sha}`, "--message", identity.message],
        { timeout: 180000 },
      );
      writeJson(file("upload-result.json"), { completed: true, outputSha256: digest(out) });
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
      return release;
    },
    verifyStrict: async (release) => {
      const out = node(["ops/scripts/dev/prod-verify.mjs", "https://p.isuyee.com"], {
        timeout: 180000,
        childEnv: {
          ...env,
          SMOKE_REQUIRE_AUTH: "1",
          SMOKE_REQUIRE_CLICK: "1",
          EXPECTED_VERSION_ID: release.version_id,
          EXPECTED_VERSION_TAG: release.version_tag,
        },
      });
      if (!/\[prod-verify\] PASS — passed=8 failed=0 skipped=0/.test(out))
        throw new Error("Strict production verification did not confirm all eight checks");
      writeJson(file("verification.json"), { status: "all-passed", passed: 8, failed: 0, skipped: 0 });
    },
    register: async () =>
      registerCaptureRelease(
        target,
        { base: "https://p.isuyee.com", tag: `gh-${identity.sha}`, message: identity.message },
        {
          run: wranglerJson,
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
      writeJson(file("rollback-deployment.json"), current);
      writeJson(file("rollback-health.json"), { status: "ok", versionId: expected.versions[0].version_id });
    },
    writeRecord: async (record) => {
      writeJson(file("release.json"), { ...record, recordedAt: new Date().toISOString() });
      console.log(`[local-release] ${record.status}; evidence=${file("release.json")}`);
    },
  };
}
