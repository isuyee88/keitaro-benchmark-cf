import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ProxyAgent } from "undici";
import { ghApi } from "../ci/release-evidence.mjs";
import {
  QA_ARCHIVE_VERIFY_CHECKS,
  QA_CONFIRM_INPUTS,
  QA_CONFIRM_VALIDATORS,
  qaConfirmationCandidates,
  readQaFirstConfirmation,
  readQaFirstFailure,
} from "./landing-qa-archive.mjs";
import { qaToolchain } from "./landing-qa-evidence.mjs";
import { createQaProtectedReader, stableQaResources, withQaWranglerConfig } from "./landing-qa-readonly.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const REPO = "isuyee88/keitaro-benchmark-cf";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SHA = /^[a-f0-9]{40}$/;
const hash = (value) => createHash("sha256").update(value).digest("hex");
const encode = (value) => Buffer.from(JSON.stringify(value, null, 2) + "\n");

function regular(base, path) {
  const target = resolve(base, path),
    local = relative(base, target);
  assert.ok(local && !isAbsolute(local) && !local.split(sep).includes(".."));
  let cursor = base;
  const components = local.split(sep);
  for (const [index, part] of ["", ...components].entries()) {
    cursor = part ? join(cursor, part) : cursor;
    const stat = lstatSync(cursor);
    assert.equal(stat.isSymbolicLink(), false);
    if (index < components.length) assert.equal(stat.isDirectory(), true);
    else assert.ok(stat.isFile() && stat.size <= 16 * 1024 * 1024);
  }
  return readFileSync(target);
}
function durable(file, bytes) {
  const descriptor = openSync(file, "wx", 0o600);
  try {
    writeFileSync(descriptor, bytes);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

/** A separate capability set: no upload, migration, rollback, deletion or fixture registration. */
export async function executeQaConfirmation(identity, io) {
  assert.match(identity.releaseId, UUID);
  assert.match(identity.confirmationId, UUID);
  assert.notEqual(identity.releaseId, identity.confirmationId);
  await io.acquireLock();
  let failedStep = "prerequisites";
  const step = async (name, action) => {
    failedStep = name;
    return action();
  };
  try {
    await step("prerequisites", () => io.prerequisites());
    await step("assertNoConfirmation", () => io.assertNoConfirmation());
    const context = await step("capture", () => io.capture());
    const before = await step("snapshot", () => io.snapshot());
    const verification = await step("verify", () => io.verify(before.state));
    assert.deepEqual(verification, {
      status: "all-passed",
      checks: QA_ARCHIVE_VERIFY_CHECKS,
      trackerChainTested: false,
    });
    const after = await step("snapshot", () => io.snapshot());
    assert.deepEqual(after, before);
    assert.deepEqual(await step("capture", () => io.capture()), context);
    await step("assertNoConfirmation", () => io.assertNoConfirmation());
    return await step("writeSuccess", () =>
      io.writeSuccess({
        version: 1,
        kind: "landing-qa-first-upload-confirmation",
        status: "success",
        ...identity,
        at: new Date().toISOString(),
        context,
        before,
        after,
        verification: { ...verification, versionId: before.state.versionId, deploymentId: before.state.deploymentId },
      }),
    );
  } catch {
    await io.writeFailure({
      version: 1,
      kind: "landing-qa-confirmation-failure",
      status: "failure",
      ...identity,
      failedStep,
      errorCode: "QA_CONFIRMATION_FAILED",
    });
    throw new Error("QA_CONFIRMATION_FAILED; preserve the original failed release and new diagnostic");
  } finally {
    await io.releaseLock();
  }
}

export async function createQaConfirmationIo(
  identity,
  { root = ROOT, env = process.env, invoke = spawnSync, fetchImpl, api = ghApi } = {},
) {
  assert.match(identity.releaseId, UUID);
  assert.match(identity.confirmationId, UUID);
  assert.notEqual(identity.releaseId, identity.confirmationId);
  const run = (command, args, binary = false) => {
    const result = invoke(command, args, {
      cwd: root,
      env: { ...env, WRANGLER_SEND_METRICS: "false" },
      encoding: binary ? null : "utf8",
      windowsHide: true,
      shell: false,
      timeout: 180000,
      maxBuffer: 16 * 1024 * 1024,
    });
    assert.ok(
      !result.error && !result.signal && result.status === 0,
      "QA confirmation read command failed; raw output withheld",
    );
    return binary ? Buffer.from(result.stdout) : String(result.stdout ?? "").trim();
  };
  const git = (args) => run("git", args);
  const common = resolve(root, git(["rev-parse", "--git-common-dir"]));
  assert.ok(lstatSync(common).isDirectory() && !lstatSync(common).isSymbolicLink());
  const lock = join(common, "local-release.lock"),
    base = join(common, "local-qa-confirmations"),
    directory = join(base, identity.confirmationId);
  let ownsLock = false,
    original,
    secrets,
    secretPath,
    dispatcher;
  const account = env.CLOUDFLARE_ACCOUNT_ID;
  const fetcher = (url, options) => {
    assert.ok(["api.cloudflare.com", "landing-qa.isuyee.com"].includes(new URL(url).hostname));
    if (fetchImpl) return fetchImpl(url, options);
    const proxy = env.PROXY_URL === undefined ? "http://127.0.0.1:7897" : env.PROXY_URL;
    if (proxy && !dispatcher) dispatcher = new ProxyAgent(proxy);
    return fetch(url, { ...options, ...(dispatcher ? { dispatcher } : {}) });
  };
  const cf = async (path, allowMissing = false) => {
    const response = await fetcher("https://api.cloudflare.com/client/v4/" + path, {
      method: "GET",
      headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    const value = await response.json();
    if (
      allowMissing &&
      response.status === 404 &&
      value.success === false &&
      value.errors?.length === 1 &&
      value.errors[0].code === 10090
    )
      return null;
    assert.equal(response.status, 200);
    assert.equal(value.success, true);
    return value;
  };
  const wranglerJson = (args) => {
    assert.ok(
      (args.length === 5 && args.join(" ") === "deployments status --name keitaro-landing-qa --json") ||
        (args.length === 6 &&
          args[0] === "versions" &&
          args[1] === "view" &&
          UUID.test(args[2]) &&
          args.slice(3).join(" ") === "--name keitaro-landing-qa --json"),
      "Only fixed read-only Wrangler queries are allowed",
    );
    return withQaWranglerConfig(join(common, "local-qa-releases", identity.releaseId), (config) =>
      JSON.parse(
        run(process.execPath, [join(root, "node_modules/wrangler/bin/wrangler.js"), ...args, "--config", config]),
      ),
    );
  };
  const reader = createQaProtectedReader({ account, cf, wranglerJson, fetcher, identity, readSecrets: () => secrets });
  const secretBytes = () => {
    assert.equal(realpathSync(secretPath), secretPath);
    const local = relative(realpathSync(join(root, ".gstack")), secretPath);
    assert.ok(local && !isAbsolute(local) && !local.split(sep).includes(".."));
    git(["check-ignore", "--quiet", "--", secretPath]);
    return regular(root, relative(root, secretPath));
  };
  const provenance = (sha) => {
    assert.equal(api(`repos/${REPO}/git/ref/heads/main`)?.object?.sha, sha);
    const pull = api(`repos/${REPO}/pulls/${original.proof.pr}`);
    assert.equal(pull?.number, original.proof.pr);
    assert.equal(pull.state, "closed");
    assert.equal(pull.merged, true);
    assert.equal(pull.merge_commit_sha, original.proof.mergeSha);
    assert.equal(pull.head?.sha, original.proof.head);
    assert.equal(pull.base?.ref, "main");
    assert.equal(pull.base?.repo?.full_name, REPO);
    for (const [commit, tree] of [
      [original.proof.head, original.proof.tree],
      [original.proof.mergeSha, original.proof.tree],
    ]) {
      const value = api(`repos/${REPO}/git/commits/${commit}`);
      assert.equal(value?.sha, commit);
      assert.equal(value.tree?.sha, tree);
    }
  };
  const capture = (live = true) => {
    assert.equal(git(["status", "--porcelain", "--untracked-files=normal"]), "");
    const sha = git(["rev-parse", "HEAD"]),
      tree = git(["rev-parse", "HEAD^{tree}"]);
    assert.match(sha, SHA);
    assert.match(tree, SHA);
    assert.equal(git(["rev-parse", "refs/remotes/origin/main"]), sha);
    git(["merge-base", "--is-ancestor", original.proof.mergeSha, "HEAD"]);
    if (live) provenance(sha);
    const treeArgs = ["ls-tree", "-r", "--full-tree"];
    const previous = git([...treeArgs, original.proof.mergeSha, "--", ...QA_CONFIRM_INPUTS]);
    assert.equal(
      git([...treeArgs, "HEAD", "--", ...QA_CONFIRM_INPUTS]),
      previous,
      "QA build inputs changed since original merge",
    );
    const inputs = previous
      .split("\n")
      .map((line) => {
        const match = /^(100644|100755) blob ([a-f0-9]{40})\t(.+)$/.exec(line);
        assert.ok(match, "QA inputs contain non-regular Git entries");
        const [, , oid, path] = match,
          value = regular(root, path);
        assert.equal(
          createHash("sha1").update(`blob ${value.length}\0`).update(value).digest("hex"),
          oid,
          "QA working bytes changed",
        );
        return { path, oid, bytes: value.length, sha256: hash(value) };
      })
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const inputPaths = inputs.map((item) => item.path);
    for (const path of QA_CONFIRM_INPUTS.filter((path) => path !== "qa/landing-receiver"))
      assert.ok(inputPaths.includes(path));
    assert.ok(inputPaths.includes("qa/landing-receiver/src/worker.ts"));
    assert.equal(
      inputs.find((item) => item.path === "qa/landing-receiver/verify-local.mjs")?.sha256,
      original.proof.files.find((item) => item.path === "proof/verify-local.mjs").sha256,
    );
    const now = readQaFirstFailure(common, identity.releaseId);
    assert.deepEqual(now, original);
    return {
      source: { sha, tree, mergeSha: original.proof.mergeSha, inputs },
      archive: now.files,
      secretsSha256: hash(secretBytes()),
      toolchain: qaToolchain(root),
      validator: {
        kind: "landing-qa-confirmation-v1",
        files: QA_CONFIRM_VALIDATORS.map((path) => {
          const value = regular(root, path);
          return { path, bytes: value.length, sha256: hash(value) };
        }),
      },
    };
  };
  return {
    acquireLock: async () => {
      mkdirSync(lock);
      ownsLock = true;
      try {
        durable(join(lock, "owner.json"), encode({ ...identity, kind: "landing-qa-confirmation", pid: process.pid }));
        mkdirSync(base, { recursive: true });
        assert.equal(lstatSync(base).isSymbolicLink(), false);
        mkdirSync(directory);
      } catch (error) {
        try {
          unlinkSync(join(lock, "owner.json"));
        } catch (cleanup) {
          if (cleanup.code !== "ENOENT") throw cleanup;
        }
        rmdirSync(lock);
        ownsLock = false;
        throw error;
      }
    },
    releaseLock: async () => {
      await dispatcher?.close();
      if (!ownsLock) return;
      const owner = JSON.parse(regular(common, "local-release.lock/owner.json"));
      assert.equal(owner.confirmationId, identity.confirmationId);
      assert.equal(owner.releaseId, identity.releaseId);
      unlinkSync(join(lock, "owner.json"));
      rmdirSync(lock);
      ownsLock = false;
    },
    prerequisites: async () => {
      assert.match(account ?? "", /^[a-f0-9]{32}$/i);
      assert.ok(env.CLOUDFLARE_API_TOKEN);
      assert.equal(Object.hasOwn(env, "EOG_MOCK_APPLIED"), false);
      original = readQaFirstFailure(common, identity.releaseId);
      secretPath = resolve(env.QA_RELEASE_SECRETS_FILE ?? "");
      secrets = JSON.parse(secretBytes());
      assert.deepEqual(Object.keys(secrets).sort(), ["QA_ADMIN_TOKEN", "QA_RECEIVER_TOKEN"]);
      for (const value of Object.values(secrets)) assert.match(value, /^[A-Za-z0-9_-]{32,128}$/);
      assert.notEqual(secrets.QA_ADMIN_TOKEN, secrets.QA_RECEIVER_TOKEN);
    },
    assertNoConfirmation: async () =>
      assert.equal(
        qaConfirmationCandidates(common, identity.releaseId).length,
        0,
        "A confirmation already exists; do not repeat verification",
      ),
    capture: async () => capture(),
    snapshot: async () => {
      const state = await reader.inspect();
      assert.deepEqual(state, original.state);
      const resources = stableQaResources(await reader.resources(true));
      assert.equal(resources.zone.id, original.before.resources.zone.id);
      assert.equal(resources.zone.account.id, original.before.resources.zone.account.id);
      return { state, resources };
    },
    verify: async (state) => {
      assert.deepEqual(state, original.state);
      await reader.verifyProtected(state);
      return { status: "all-passed", checks: QA_ARCHIVE_VERIFY_CHECKS, trackerChainTested: false };
    },
    writeSuccess: async (value) => {
      assert.deepEqual(capture(false), value.context);
      const record = { ...value, original };
      mkdirSync(join(directory, "validator"));
      for (const item of value.context.validator.files) {
        const content = regular(root, item.path);
        assert.equal(hash(content), item.sha256);
        durable(join(directory, "validator", basename(item.path)), content);
      }
      durable(join(directory, "pending.json"), encode(record));
      // Only a fully flushed record becomes visible to the accepted authority.
      assert.equal(qaConfirmationCandidates(common, identity.releaseId).length, 0);
      renameSync(join(directory, "pending.json"), join(directory, "confirmation.json"));
      assert.deepEqual(readQaFirstConfirmation(common, identity.releaseId), record);
      return record;
    },
    writeFailure: async (value) => durable(join(directory, "failure.json"), encode(value)),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    assert.equal(process.argv.length, 5);
    assert.equal(process.argv[2], "--release");
    assert.match(process.argv[3], UUID);
    assert.equal(process.argv[4], "--yes");
    const identity = { releaseId: process.argv[3], confirmationId: randomUUID() };
    const result = await executeQaConfirmation(identity, await createQaConfirmationIo(identity));
    console.log(
      `[landing-qa-confirm] PASS confirmation=${result.confirmationId} release=${result.releaseId}; original failure retained; tracker chain remains separate`,
    );
  } catch {
    console.error("[landing-qa-confirm] FAIL; no upload or recovery attempted; inspect local-qa-confirmations");
    process.exitCode = 1;
  }
}
