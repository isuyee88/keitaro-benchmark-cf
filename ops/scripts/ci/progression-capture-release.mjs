#!/usr/bin/env node
// Trusted release-side enrollment only. This entry point never enables a business scope.
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { activeDeployment, healthyRelease, releaseFromCloudflare } from "./release-record.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const WORKER = "keitaro-benchmark-cf";
const DATABASE = "keitaro-benchmark-db";
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const text = (value) => `CAST(X'${Buffer.from(value, "utf8").toString("hex")}' AS TEXT)`;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

export function captureReleaseTarget(config) {
  const bindings = config?.d1_databases;
  const db = Array.isArray(bindings) ? bindings.filter((item) => item?.binding === "DB") : [];
  if (
    config?.name !== WORKER ||
    db.length !== 1 ||
    db[0].database_name !== DATABASE ||
    !UUID.test(db[0].database_id ?? "")
  ) {
    throw new Error("Capture release production target is not configured");
  }
  return { databaseId: db[0].database_id, workerName: WORKER };
}

function assertTarget(target) {
  if (target?.workerName !== WORKER || !UUID.test(target?.databaseId ?? "")) {
    throw new Error("Invalid capture release target");
  }
}

/** Same proof contract as the Worker helper; no HTTP or caller timestamp grants authority. */
function verifiedRelease(proof) {
  if (
    !proof ||
    !Array.isArray(proof.deployment?.versions) ||
    proof.deployment.versions.length > 2 ||
    !UUID.test(proof.deployment.id ?? "") ||
    !UUID.test(proof.version?.id ?? "") ||
    proof.deployment.versions.some((entry) => !UUID.test(entry?.version_id ?? "")) ||
    typeof proof.expectedMessage !== "string" ||
    proof.expectedMessage.length > 2048
  ) {
    throw new Error("Invalid capture release evidence");
  }
  const release = releaseFromCloudflare(proof.deployment, proof.version, {
    tag: proof.expectedTag,
    message: proof.expectedMessage,
  });
  if (!healthyRelease(proof.health, { versionId: release.version_id, versionTag: release.version_tag })) {
    throw new Error("Capture release health does not match the exact release");
  }
  return release;
}

export function captureReleaseSql(proof) {
  const release = verifiedRelease(proof);
  // A revoked record is immutable. Enrollment cannot reopen it, replace another active release, or enable epochs.
  return `INSERT INTO progression_capture_deployments(id,resource_role,worker_version_id,worker_version_tag,release_message,evidence)
SELECT ${text(release.deployment_id)},'production',${text(release.version_id)},${text(release.version_tag)},${text(release.version_message)},${text(`deployment:${release.deployment_id}`)}
WHERE NOT EXISTS(SELECT 1 FROM progression_capture_deployments WHERE id=${text(release.deployment_id)} OR (resource_role='production' AND revoked_at IS NULL))`;
}

export function createCaptureWrangler(root = ROOT, spawn = spawnSync) {
  return async (args) => {
    let result;
    try {
      result = spawn(
        process.execPath,
        [join(root, "node_modules/wrangler/bin/wrangler.js"), ...args, "--config", join(root, "wrangler.jsonc")],
        { cwd: root, encoding: "utf8", shell: false, timeout: 45_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
      );
    } catch {
      throw new Error("Capture release Wrangler result unavailable");
    }
    // Neither Wrangler stderr nor response bodies are safe release diagnostics.
    if (result.error || result.signal || result.status !== 0)
      throw new Error("Capture release Wrangler result unavailable");
    try {
      return JSON.parse(result.stdout);
    } catch {
      throw new Error("Capture release Wrangler JSON incomplete");
    }
  };
}

async function execute(target, run, sql) {
  const result = await run(["d1", "execute", target.databaseId, "--remote", "--json", "--command", sql]);
  if (
    !Array.isArray(result) ||
    result.length !== 1 ||
    result[0]?.success !== true ||
    !Array.isArray(result[0].results)
  ) {
    throw new Error("Capture release D1 acknowledgement incomplete");
  }
  return result[0].results;
}

export async function revokeCaptureRelease(target, run) {
  assertTarget(target);
  await execute(
    target,
    run,
    `UPDATE progression_capture_deployments SET revoked_at=MAX(verified_at,${NOW}) WHERE resource_role='production' AND revoked_at IS NULL`,
  );
  const rows = await execute(
    target,
    run,
    `SELECT COUNT(*) AS active FROM progression_capture_deployments WHERE resource_role='production' AND revoked_at IS NULL`,
  );
  if (rows.length !== 1 || rows[0].active !== 0)
    throw new Error("Capture release closure is unconfirmed; deployment blocked");
}

function assertBase(base) {
  if (!["https://p.isuyee.com", "https://keitaro-benchmark-cf.suyee88.workers.dev"].includes(base)) {
    throw new Error("Capture release health origin is not configured");
  }
}

async function readHealth(base) {
  assertBase(base);
  const proxy = process.env.PROXY_URL === undefined ? "http://127.0.0.1:7897" : process.env.PROXY_URL;
  let dispatcher;
  try {
    if (proxy) {
      const { ProxyAgent } = await import("undici");
      dispatcher = new ProxyAgent(proxy);
    }
    const response = await fetch(`${base}/api/health`, {
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
      ...(dispatcher ? { dispatcher } : {}),
    });
    if (response.status !== 200) throw new Error("Capture release health unavailable");
    return await response.json();
  } finally {
    await dispatcher?.close();
  }
}

export async function registerCaptureRelease(target, options, { run, fetchHealth = readHealth }) {
  assertTarget(target);
  try {
    assertBase(options.base);
    const snapshot = await run(["deployments", "status", "--name", WORKER, "--json"]);
    const deployment = activeDeployment(snapshot);
    const version = await run(["versions", "view", deployment.versions[0].version_id, "--name", WORKER, "--json"]);
    const health = await fetchHealth(options.base);
    const proof = { deployment: snapshot, version, health, expectedTag: options.tag, expectedMessage: options.message };
    const sql = captureReleaseSql(proof);
    // Confirm that health verification did not race another deployment before granting authority.
    const current = activeDeployment(await run(["deployments", "status", "--name", WORKER, "--json"]));
    if (current.id !== deployment.id || current.versions[0].version_id !== deployment.versions[0].version_id) {
      throw new Error("Capture release changed during verification");
    }
    await execute(target, run, sql);
    const rows = await execute(
      target,
      run,
      `SELECT id,resource_role,worker_version_id,worker_version_tag,release_message,evidence,revoked_at,
      (SELECT COUNT(*) FROM progression_capture_deployments WHERE resource_role='production' AND revoked_at IS NULL) AS active
      FROM progression_capture_deployments WHERE id=${text(deployment.id)}`,
    );
    const row = rows[0];
    if (
      rows.length !== 1 ||
      row.id !== deployment.id ||
      row.resource_role !== "production" ||
      row.worker_version_id !== version.id ||
      row.worker_version_tag !== options.tag ||
      row.release_message !== options.message ||
      row.evidence !== `deployment:${deployment.id}` ||
      row.revoked_at !== null ||
      row.active !== 1
    ) {
      throw new Error("Capture release registration is unconfirmed");
    }
  } catch {
    // Even an acknowledged D1 write can be followed by an unknown network result. Close rather than infer success.
    try {
      await revokeCaptureRelease(target, run);
    } catch {
      throw new Error("Capture release enrollment failed and closure is unconfirmed; manual reconciliation required");
    }
    throw new Error("Capture release enrollment failed; capture remains closed");
  }
}

async function main() {
  const [action, base, ...extra] = process.argv.slice(2);
  if (
    extra.length ||
    !["revoke", "register"].includes(action) ||
    (action === "revoke" && base) ||
    (action === "register" && !base)
  ) {
    throw new Error("Usage: progression-capture-release.mjs revoke | register <production-origin>");
  }
  if (action === "register") assertBase(base);
  let target;
  try {
    const { unstable_readConfig } = await import("wrangler");
    target = captureReleaseTarget(unstable_readConfig({ config: join(ROOT, "wrangler.jsonc") }));
  } catch {
    throw new Error("Capture release production configuration unavailable");
  }
  const run = createCaptureWrangler();
  if (action === "revoke") await revokeCaptureRelease(target, run);
  else
    await registerCaptureRelease(
      target,
      { base, tag: process.env.RELEASE_TAG, message: process.env.RELEASE_MESSAGE },
      { run },
    );
  console.log(`[capture-release] ${action} confirmed; no scope was enabled`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    console.error(`[capture-release] ${error.message}`);
    process.exitCode = 2;
  });
}
