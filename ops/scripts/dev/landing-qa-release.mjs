import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  rmdirSync,
  realpathSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ProxyAgent } from "undici";
import { ghApi } from "../ci/release-evidence.mjs";
import { activeDeployment } from "../ci/release-record.mjs";
import {
  qaAcceptedArchiveBase,
  readQaArchiveProof,
  writeQaArchiveProof,
  QA_ARCHIVE_VERIFY_CHECKS,
} from "./landing-qa-archive.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const REPO = "isuyee88/keitaro-benchmark-cf";
const WORKER = "keitaro-landing-qa";
const HOST = "landing-qa.isuyee.com";
const MIGRATION = "landing-qa-v1";
const VERIFY_CHECKS = QA_ARCHIVE_VERIFY_CHECKS;
const digest = (value) => createHash("sha256").update(value).digest("hex");
const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const STATE_KEYS = [
  "exists",
  "migrationTag",
  "namespaceId",
  "deploymentId",
  "versionId",
  "versionTag",
  "versionMessage",
];
const stateOnly = (value) => Object.fromEntries(STATE_KEYS.map((key) => [key, value[key]]));

function stableResources(snapshot) {
  const timer = snapshot.zone?.development_mode;
  assert.ok(Number.isSafeInteger(timer), "QA development mode metadata is invalid");
  // This API timer changes between reads. Compare its on/off state, preserving every other field.
  return { ...snapshot, zone: { ...snapshot.zone, development_mode: timer > 0 } };
}

function regularJson(directory, name) {
  const file = join(directory, name),
    stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 16 * 1024 * 1024);
  return json(file);
}

/** A restored version needs a fully evidenced chain of new deployment IDs. */
export function readQaAcceptedState(common, current) {
  const baseline = qaAcceptedArchiveBase(common, current);
  if (baseline.deploymentId === current.deploymentId) return { ...current, accepted: true };
  const releases = join(common, "local-qa-releases");
  const directories = readdirSync(releases, { withFileTypes: true }).filter(
    (item) => UUID.test(item.name) && item.isDirectory() && !item.isSymbolicLink(),
  );
  const restores = [];
  for (const item of directories) {
    const directory = join(releases, item.name);
    try {
      const restoration = regularJson(directory, "restoration.json");
      if (restoration.restored?.versionId !== baseline.versionId) continue;
      const failure = regularJson(directory, "release.json");
      const before = regularJson(directory, "before.json");
      const reconciliation = regularJson(directory, "reconciliation.json");
      const proof = readQaArchiveProof(directory);
      assert.equal(failure.kind, "landing-qa-release");
      assert.equal(failure.status, "failure");
      assert.equal(failure.uploadAttempted, true);
      assert.deepEqual(failure.recovery, { action: "rollback", confirmed: true });
      assert.equal(failure.releaseId, item.name);
      assert.equal(failure.sha, proof.mergeSha);
      assert.equal(failure.tree, proof.tree);
      assert.equal(failure.prNumber, proof.pr);
      assert.equal(
        failure.message,
        `commit=${failure.sha} source=local-qa pr=https://github.com/${REPO}/pull/${failure.prNumber} release=${failure.releaseId}`,
      );
      assert.equal(restoration.confirmed, true);
      assert.deepEqual(restoration.previous, before.state);
      assert.equal(before.state.accepted, true);
      assert.equal(qaRecoveryDecision(before.state, reconciliation, failure).action, "rollback");
      for (const key of STATE_KEYS.filter((key) => key !== "deploymentId")) {
        assert.equal(restoration.restored[key], baseline[key]);
        assert.equal(before.state[key], baseline[key]);
      }
      assert.ok(UUID.test(restoration.restored.deploymentId) && UUID.test(before.state.deploymentId));
      assert.notEqual(restoration.restored.deploymentId, before.state.deploymentId);
      assert.deepEqual(restoration.verification, {
        status: "all-passed",
        versionId: restoration.restored.versionId,
        deploymentId: restoration.restored.deploymentId,
        checks: VERIFY_CHECKS,
        trackerChainTested: false,
      });
      for (const [field, file] of [
        ["beforeSha256", "before.json"],
        ["reconciliationSha256", "reconciliation.json"],
        ["evidenceSha256", "evidence.json"],
      ])
        assert.equal(restoration[field], digest(readFileSync(join(directory, file))));
      restores.push(restoration);
    } catch {
      /* An incomplete or unrelated recovery cannot authorize a deployment. */
    }
  }
  let cursor = stateOnly(current);
  const seen = new Set();
  while (cursor.deploymentId !== baseline.deploymentId) {
    assert.ok(!seen.has(cursor.deploymentId), "QA restoration cycle");
    seen.add(cursor.deploymentId);
    const matches = restores.filter((record) => record.restored.deploymentId === cursor.deploymentId);
    assert.equal(matches.length, 1, "QA deployment has no unique verified restoration chain");
    assert.deepEqual(matches[0].restored, cursor);
    cursor = stateOnly(matches[0].previous);
  }
  assert.deepEqual(cursor, stateOnly(baseline));
  return { ...current, accepted: true };
}

export function qaRecoveryDecision(previous, current, identity) {
  if (!previous || !current) return { action: "manual" };
  if (previous.exists === false && current.exists === false) return { action: "none" };
  if (
    previous.exists &&
    current.exists &&
    current.deploymentId === previous.deploymentId &&
    current.versionId === previous.versionId &&
    current.migrationTag === previous.migrationTag &&
    current.namespaceId === previous.namespaceId
  )
    return { action: "none" };
  const owned =
    current.exists === true &&
    current.versionTag === `gh-${identity.sha}` &&
    current.versionMessage === identity.message &&
    current.migrationTag === MIGRATION;
  if (!owned) return { action: "manual" };
  if (previous.exists === false)
    return { action: "forward", reason: "Initial SQLite DO creation cannot be undone; preserve resources" };
  return previous.accepted === true &&
    previous.migrationTag === MIGRATION &&
    /^[a-f0-9]{32}$/.test(current.namespaceId ?? "") &&
    current.namespaceId === previous.namespaceId
    ? { action: "rollback" }
    : { action: "manual" };
}

export function assertQaResourceScope(snapshot, accountId) {
  const { zone, domains, dns, serviceExists } = snapshot;
  assert.equal(zone?.name, "isuyee.com");
  assert.equal(zone.status, "active");
  assert.equal(zone.account?.id, accountId);
  assert.match(zone.id, /^[a-f0-9]{32}$/);
  assert.ok(Array.isArray(domains) && Array.isArray(dns));
  if (!serviceExists) {
    assert.equal(domains.length, 0, "QA hostname belongs to an existing service");
    assert.equal(dns.length, 0, "QA hostname already has DNS");
    return;
  }
  assert.equal(domains.length, 1, "Exactly one owned QA Custom Domain is required");
  const domain = domains[0];
  assert.equal(domain.hostname, HOST);
  assert.equal(domain.service, WORKER);
  assert.equal(domain.environment, "production");
  assert.equal(domain.zone_id, zone.id);
  assert.ok(
    dns.length <= 1 && dns.every((record) => record.name === HOST && record.proxied === true),
    "QA DNS scope changed",
  );
}

export async function executeQaRelease(identity, io) {
  await io.acquireLock();
  let failedStep,
    previous,
    uploadAttempted = false,
    recovery = null;
  const step = async (name, action) => {
    failedStep = name;
    return action();
  };
  try {
    await step("prerequisites", () => io.prerequisites());
    await step("assertMain", () => io.assertMain());
    await step("assertArtifact", () => io.assertArtifact());
    previous = await step("snapshot", () => io.snapshot());
    await step("assertMain", () => io.assertMain());
    await step("assertArtifact", () => io.assertArtifact());
    await step("assertStable", () => io.assertStable(previous));
    uploadAttempted = true;
    await step("upload", () => io.upload());
    const release = await step("readRelease", () => io.readRelease());
    await step("verify", () => io.verify(release));
    const record = { kind: "landing-qa-release", status: "success", ...identity, ...release };
    await step("writeRecord", () => io.writeRecord(record));
    return record;
  } catch {
    if (uploadAttempted) {
      try {
        const current = await io.reconcile();
        recovery = qaRecoveryDecision(previous, current, identity);
        if (recovery.action === "rollback") {
          await io.rollback(previous, current);
          await io.confirmRollback(previous);
          recovery = { ...recovery, confirmed: true };
        }
      } catch {
        recovery = { action: "manual", reason: "Remote recovery could not be proved; retain evidence" };
      }
    }
    await io.writeRecord({
      kind: "landing-qa-release",
      status: "failure",
      ...identity,
      failedStep,
      uploadAttempted,
      recovery,
      errorCode: "QA_RELEASE_FAILED",
    });
    throw new Error("QA_RELEASE_FAILED; inspect the retained QA release record; never retry blindly");
  } finally {
    await io.releaseLock();
  }
}

export async function createQaReleaseIo(
  identity,
  proof,
  { root = ROOT, env = process.env, invoke = spawnSync, fetchImpl: customFetch, api = ghApi } = {},
) {
  assert.match(identity.sha, /^[a-f0-9]{40}$/);
  assert.match(identity.tree, /^[a-f0-9]{40}$/);
  assert.match(identity.releaseId, UUID);
  assert.equal(identity.sha, proof.mainSha);
  assert.equal(identity.tree, proof.trees.merge);
  assert.equal(identity.prNumber, proof.number);
  assert.equal(
    identity.message,
    `commit=${identity.sha} source=local-qa pr=https://github.com/${REPO}/pull/${identity.prNumber} release=${identity.releaseId}`,
  );
  const { QA, qaArtifactSha256, readQaReleaseEvidence } = await import("./landing-qa-evidence.mjs");
  const run = (command, args, options = {}) => {
    const result = invoke(command, args, {
      cwd: root,
      env: { ...env, WRANGLER_SEND_METRICS: "false" },
      encoding: "utf8",
      windowsHide: true,
      shell: false,
      timeout: 180000,
      maxBuffer: 8 * 1024 * 1024,
      ...options,
    });
    if (result.error || result.signal || result.status !== 0) throw new Error("QA command failed; raw output withheld");
    return String(result.stdout ?? "").trim();
  };
  const git = (args) => run("git", args);
  const common = resolve(root, git(["rev-parse", "--git-common-dir"]));
  const lock = join(common, "local-release.lock");
  const archive = join(common, "local-qa-releases", identity.releaseId);
  const config = join(archive, "artifact", "wrangler.json");
  const write = (name, value) => writeFileSync(join(archive, name), JSON.stringify(value, null, 2) + "\n");
  const wrangler = (args) =>
    run(process.execPath, [join(root, "node_modules/wrangler/bin/wrangler.js"), ...args, "--config", config]);
  const wranglerJson = (args) => JSON.parse(wrangler(args));
  let ownsLock = false,
    dispatcher,
    secretsFile,
    secretsDigest,
    secrets,
    previousResources,
    baseline;
  const account = env.CLOUDFLARE_ACCOUNT_ID;
  const fetcher = (url, options) => {
    if (customFetch) return customFetch(url, options);
    const proxy = env.PROXY_URL === undefined ? "http://127.0.0.1:7897" : env.PROXY_URL;
    if (proxy && !dispatcher) dispatcher = new ProxyAgent(proxy);
    return fetch(url, { ...options, ...(dispatcher ? { dispatcher } : {}) });
  };
  const cf = async (path, allowMissing = false) => {
    const response = await fetcher(`https://api.cloudflare.com/client/v4/${path}`, {
      headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    const data = await response.json();
    if (
      allowMissing &&
      response.status === 404 &&
      data?.success === false &&
      Array.isArray(data.errors) &&
      data.errors.length === 1 &&
      data.errors[0].code === 10090
    )
      return null;
    assert.equal(response.status, 200, "Cloudflare read unavailable");
    assert.equal(data.success, true);
    return data;
  };
  const list = async (path) => {
    const data = await cf(path);
    assert.ok(Array.isArray(data.result));
    const info = data.result_info;
    assert.ok(info && typeof info === "object" && !Array.isArray(info), "Cloudflare list metadata missing");
    for (const key of ["page", "per_page", "count", "total_count"])
      assert.ok(Number.isSafeInteger(info[key]) && info[key] >= 0, "Cloudflare list metadata invalid");
    assert.equal(info.page, 1, "Cloudflare list did not start at page one");
    assert.equal(info.count, data.result.length, "Cloudflare page count mismatch");
    assert.equal(info.total_count, data.result.length, "Cloudflare inventory is incomplete");
    assert.ok(info.per_page >= info.count, "Cloudflare page size mismatch");
    // Custom Domains omits total_pages; equal page and total counts still prove completeness.
    if (Object.hasOwn(info, "total_pages"))
      assert.ok(
        Number.isSafeInteger(info.total_pages) &&
          (info.total_pages === 1 || (info.total_pages === 0 && info.total_count === 0)),
        "Cloudflare inventory spans multiple pages or has invalid metadata",
      );
    return data.result;
  };
  const resources = async (serviceExists) => {
    const zones = await list(`zones?name=isuyee.com&account.id=${account}&per_page=50`);
    assert.equal(zones.length, 1);
    const domains = await list(`accounts/${account}/workers/domains?page=1&per_page=100`);
    const relevant = domains.filter((item) => item.hostname === HOST || item.service === WORKER);
    const dns = await list(`zones/${zones[0].id}/dns_records?name=${HOST}&per_page=100`);
    const result = { zone: zones[0], domains: relevant, dns, serviceExists };
    assertQaResourceScope(result, account);
    return result;
  };
  const inspect = async () => {
    const service = await cf(`accounts/${account}/workers/services/${WORKER}`, true);
    if (!service) return { exists: false };
    const migrationTag = service.result?.default_environment?.script?.migration_tag;
    assert.equal(migrationTag, MIGRATION, "QA DO migration boundary changed");
    const deployment = activeDeployment(wranglerJson(["deployments", "status", "--name", WORKER, "--json"]));
    const version = wranglerJson(["versions", "view", deployment.versions[0].version_id, "--name", WORKER, "--json"]);
    assert.equal(version.id, deployment.versions[0].version_id);
    const bindings = version.resources?.bindings;
    assert.ok(Array.isArray(bindings) && bindings.length === 4, "QA bindings differ from the fixed resource contract");
    assert.deepEqual(bindings.map((b) => [b.name, b.type]).sort(), [
      ["CF_VERSION_METADATA", "version_metadata"],
      ["QA_ADMIN_TOKEN", "secret_text"],
      ["QA_JOURNAL", "durable_object_namespace"],
      ["QA_RECEIVER_TOKEN", "secret_text"],
    ]);
    const journal = bindings.find((b) => b.name === "QA_JOURNAL");
    assert.equal(journal.class_name, "LandingQaJournal");
    assert.match(journal.namespace_id, /^[a-f0-9]{32}$/);
    assert.ok(!journal.script_name || journal.script_name === WORKER);
    return {
      exists: true,
      migrationTag,
      namespaceId: journal.namespace_id,
      deploymentId: deployment.id,
      versionId: version.id,
      versionTag: version.annotations?.["workers/tag"] ?? null,
      versionMessage: version.annotations?.["workers/message"] ?? null,
    };
  };
  const edge = async (path, authorization, form) => {
    const response = await fetcher(`https://${HOST}${path}`, {
      method: form ? "POST" : "GET",
      body: form?.toString(),
      headers: {
        ...(authorization ? { authorization } : {}),
        ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      },
      redirect: "manual",
      signal: AbortSignal.timeout(20000),
    });
    assert.match(response.headers.get("cache-control") ?? "", /(?:^|,)\s*no-store(?:\s*,|$)/);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("location"), null);
    return { status: response.status, body: await response.json() };
  };
  const healthy = async (current) => {
    const value = await edge("/health");
    assert.equal(value.status, 200);
    assert.equal(value.body.ok, true);
    assert.equal(value.body.service, WORKER);
    assert.equal(value.body.protocol, 1);
    assert.equal(value.body.version, current.versionId);
    assert.equal(value.body.tag, current.versionTag);
    assert.equal(value.body.execution, "versioned");
    return value.body;
  };
  const verifyProtected = async (state) => {
    await healthy(state);
    const run = "qarelease-" + identity.releaseId.replaceAll("-", "");
    const path = "/admin/runs/" + run;
    const denied = await edge(path);
    assert.equal(denied.status, 401);
    assert.equal(denied.body.error, "unauthorized");
    const missing = await edge(path, `Bearer ${secrets.QA_ADMIN_TOKEN}`);
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error, "run_not_found");
    const receiverPath = `/receive/${run}/auth`;
    const rejected = await edge(receiverPath);
    assert.equal(rejected.status, 401);
    assert.equal(rejected.body.error, "unauthorized");
    const form = new URLSearchParams({
      key: secrets.QA_RECEIVER_TOKEN,
      click_id: identity.releaseId,
      conversion_id: "release-auth",
      campaign_id: "1",
      offer_id: "1",
      status: "sale",
    });
    const receiver = await edge(receiverPath, undefined, form);
    assert.equal(receiver.status, 404);
    assert.equal(receiver.body.error, "run_not_found");
  };
  return {
    acquireLock: async () => {
      mkdirSync(lock);
      ownsLock = true;
      try {
        writeFileSync(
          join(lock, "owner.json"),
          JSON.stringify({
            releaseId: identity.releaseId,
            sha: identity.sha,
            pid: process.pid,
            startedAt: new Date().toISOString(),
            kind: "landing-qa",
          }),
        );
        mkdirSync(dirname(archive), { recursive: true });
        assert.ok(!lstatSync(dirname(archive)).isSymbolicLink());
        mkdirSync(archive);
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
      assert.equal(json(join(lock, "owner.json")).releaseId, identity.releaseId, "QA lock owner changed");
      unlinkSync(join(lock, "owner.json"));
      rmdirSync(lock);
      ownsLock = false;
    },
    prerequisites: async () => {
      assert.match(account ?? "", /^[a-f0-9]{32}$/i);
      assert.ok(env.CLOUDFLARE_API_TOKEN);
      assert.equal(Object.hasOwn(env, "EOG_MOCK_APPLIED"), false);
      secretsFile = realpathSync(env.QA_RELEASE_SECRETS_FILE ?? "");
      const scope = relative(realpathSync(join(root, ".gstack")), secretsFile);
      assert.ok(
        scope && !scope.startsWith("..") && !isAbsolute(scope),
        "QA credentials must reside inside this checkout's ignored .gstack",
      );
      git(["check-ignore", "--quiet", "--", secretsFile]);
      secrets = json(secretsFile);
      assert.deepEqual(Object.keys(secrets).sort(), ["QA_ADMIN_TOKEN", "QA_RECEIVER_TOKEN"]);
      for (const value of Object.values(secrets)) assert.match(value, /^[A-Za-z0-9_-]{32,128}$/);
      assert.notEqual(secrets.QA_ADMIN_TOKEN, secrets.QA_RECEIVER_TOKEN);
      secretsDigest = digest(readFileSync(secretsFile));
      mkdirSync(join(archive, "artifact"));
      for (const file of ["worker.js", "wrangler.json"])
        writeFileSync(join(archive, "artifact", file), readFileSync(join(root, QA.artifactDir, file)), { flag: "wx" });
      writeQaArchiveProof(archive, proof, root);
    },
    assertMain: async () => {
      assert.equal(git(["status", "--porcelain", "--untracked-files=normal"]), "");
      assert.equal(git(["rev-parse", "HEAD"]), identity.sha);
      assert.equal(git(["rev-parse", "HEAD^{tree}"]), identity.tree);
      const latest = readQaReleaseEvidence(REPO, identity.sha, { root, api });
      assert.equal(latest.pr.headRefOid, proof.pr.headRefOid);
      assert.deepEqual(latest.stage, proof.stage);
    },
    assertArtifact: async () => {
      assert.equal(qaArtifactSha256(root), proof.stage.build.artifactSha256);
      for (const file of ["worker.js", "wrangler.json"])
        assert.equal(
          digest(readFileSync(join(archive, "artifact", file))),
          digest(readFileSync(join(root, QA.artifactDir, file))),
        );
      assert.equal(readQaArchiveProof(archive).artifactSha256, proof.stage.build.artifactSha256);
      assert.equal(digest(readFileSync(secretsFile)), secretsDigest);
    },
    snapshot: async () => {
      const state = await inspect();
      previousResources = await resources(state.exists);
      const result = state.exists ? readQaAcceptedState(common, state) : state;
      if (state.exists) await verifyProtected(state);
      baseline = result;
      write("before.json", { state: result, resources: previousResources });
      return result;
    },
    assertStable: async (previous) => {
      const state = await inspect();
      const { accepted: _accepted, ...baseline } = previous;
      assert.deepEqual(state, baseline);
      assert.deepEqual(stableResources(await resources(state.exists)), stableResources(previousResources));
    },
    upload: async () => {
      const output = wrangler([
        "deploy",
        "--no-bundle",
        "--upload-source-maps",
        "false",
        "--secrets-file",
        secretsFile,
        "--tag",
        `gh-${identity.sha}`,
        "--message",
        identity.message,
      ]);
      write("upload.json", { completed: true, outputSha256: digest(output) });
    },
    readRelease: async () => {
      const state = await inspect();
      assert.equal(state.versionTag, `gh-${identity.sha}`);
      assert.equal(state.versionMessage, identity.message);
      if (baseline?.exists) assert.equal(state.namespaceId, baseline.namespaceId, "QA namespace changed during upload");
      await resources(true);
      assert.deepEqual(await inspect(), state);
      write("cloudflare.json", state);
      return state;
    },
    verify: async (state) => {
      await verifyProtected(state);
      assert.deepEqual(await inspect(), state);
      await resources(true);
      write("verification.json", {
        status: "all-passed",
        versionId: state.versionId,
        deploymentId: state.deploymentId,
        checks: VERIFY_CHECKS,
        trackerChainTested: false,
      });
    },
    writeRecord: async (value) => write("release.json", value),
    reconcile: async () => {
      const value = await inspect();
      await resources(value.exists);
      write("reconciliation.json", value);
      return value;
    },
    rollback: async (previous, current) => {
      assert.deepEqual(await inspect(), current);
      await resources(true);
      assert.equal(qaRecoveryDecision(previous, current, identity).action, "rollback");
      wrangler(["rollback", previous.versionId, "--yes", "--message", `QA recovery ${identity.releaseId}`]);
    },
    confirmRollback: async (previous) => {
      const restored = await inspect();
      assert.equal(restored.versionId, previous.versionId);
      assert.equal(restored.migrationTag, previous.migrationTag);
      assert.equal(restored.namespaceId, previous.namespaceId);
      await verifyProtected(restored);
      await resources(true);
      assert.deepEqual(await inspect(), restored);
      write("restoration.json", {
        restored,
        previous,
        confirmed: true,
        verification: {
          status: "all-passed",
          versionId: restored.versionId,
          deploymentId: restored.deploymentId,
          checks: VERIFY_CHECKS,
          trackerChainTested: false,
        },
        beforeSha256: digest(readFileSync(join(archive, "before.json"))),
        reconciliationSha256: digest(readFileSync(join(archive, "reconciliation.json"))),
        evidenceSha256: digest(readFileSync(join(archive, "evidence.json"))),
      });
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    assert.deepEqual(
      process.argv.slice(2),
      ["--yes"],
      "Use the fixed QA release entry with --yes; arbitrary targets are unsupported",
    );
    const { readQaReleaseEvidence } = await import("./landing-qa-evidence.mjs");
    const git = (args) => {
      const value = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", windowsHide: true });
      assert.equal(value.status, 0);
      return value.stdout.trim();
    };
    const sha = git(["rev-parse", "HEAD"]),
      tree = git(["rev-parse", "HEAD^{tree}"]);
    const proof = readQaReleaseEvidence(REPO, sha, { root: ROOT });
    const releaseId = randomUUID();
    const identity = {
      sha,
      tree,
      prNumber: proof.number,
      releaseId,
      message: `commit=${sha} source=local-qa pr=https://github.com/${REPO}/pull/${proof.number} release=${releaseId}`,
    };
    const result = await executeQaRelease(identity, await createQaReleaseIo(identity, proof));
    console.log(
      `[landing-qa-release] PASS release=${result.releaseId} version=${result.versionId}; tracker chain remains separate`,
    );
  } catch {
    console.error("[landing-qa-release] FAIL; inspect local-qa-releases; do not retry an uncertain upload");
    process.exitCode = 1;
  }
}
