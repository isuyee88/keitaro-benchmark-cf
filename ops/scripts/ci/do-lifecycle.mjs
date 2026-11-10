import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { activeDeployment } from "./release-record.mjs";
import { createCaptureWrangler } from "./progression-capture-release.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const WORKER = "keitaro-benchmark-cf";
const SHA = /^[a-f0-9]{40}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const BINDING = { name: "CLICK_CONTEXT_DO", class_name: "ClickContextShard" };
const V2 = { tag: "v2-do", new_sqlite_classes: ["UniqueShard"] };
const V3 = { tag: "v3-click-context", new_sqlite_classes: ["ClickContextShard"] };
const STUB =
  'import { DurableObject } from "cloudflare:workers";\n\n/** Dormant compatibility namespace. Business capture is enabled in a later release. */\nexport class ClickContextShard extends DurableObject {\n  async alarm(): Promise<void> {\n    // Keep existing records intact if a later feature release is rolled back here.\n  }\n}\n';
const GENERATED_TYPES_SHA256 = "acb01a9d8aed9a9152c45f4fcaf491fde14dbce413af37a5cb21e8d9635ff0b0";
// These paths are individually reviewed release tooling, not a blanket ops/ exception.
const BOOTSTRAP_PATHS = new Set([
  "src/durable/ClickContextShard.ts",
  "src/index.ts",
  "worker-configuration.d.ts",
  "wrangler.jsonc",
  ".github/workflows/deploy.yml",
  ".codex/.agents/skills/track-delivery/SKILL.md",
  "ops/run.mjs",
  "ops/runbook/deploy.md",
  "ops/runbook/cicd.md",
  "ops/scripts/ci/do-lifecycle.mjs",
  "ops/scripts/ci/do-lifecycle.test.mjs",
  "ops/scripts/ci/validate-dispatch.mjs",
  "ops/scripts/ci/progression-capture-release.test.mjs",
  "ops/scripts/dev/manual-release.mjs",
  "ops/scripts/dev/manual-release.test.mjs",
  "ops/scripts/dev/prod-smoke.mjs",
  "ops/scripts/dev/prod-smoke.test.mjs",
  "ops/scripts/dev/prod-verify.mjs",
  "ops/scripts/dev/prod-verify.test.mjs",
]);
const normalized = (text) => String(text).replace(/\r\n/g, "\n");
const digest = (text) => createHash("sha256").update(text).digest("hex");
const canonical = (value) =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(",")}]`
    : value && typeof value === "object"
      ? `{${Object.keys(value)
          .sort()
          .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
          .join(",")}}`
      : JSON.stringify(value);
const equal = (left, right) => canonical(left) === canonical(right);
const requireValue = (condition, reason) => {
  if (!condition) throw new Error(reason);
};
const lifecycle = (config) => ({
  migrations: config.migrations,
  bindings: config.durable_objects,
  previewBindings: config.previews?.durable_objects,
});

export function planLifecycle(input) {
  const { baseSha, baseTree, candidateSha, candidateTree, baseConfig, candidateConfig, remote } = input;
  requireValue(
    [baseSha, baseTree, candidateSha, candidateTree].every((value) => SHA.test(value || "")),
    "Lifecycle requires exact Git commit/tree identities",
  );
  requireValue(input.baseIsAncestor === true, "Active production commit is not a proven ancestor of candidate");
  requireValue(
    remote?.workerName === WORKER &&
      /^[a-f0-9]{32}$/i.test(remote.accountId || "") &&
      UUID.test(remote.versionId || "") &&
      UUID.test(remote.deploymentId || ""),
    "Unknown production target or deployment identity",
  );
  requireValue(remote.versionTag === `gh-${baseSha}`, "Production version tag does not identify the compared base");
  requireValue(baseConfig?.name === WORKER && candidateConfig?.name === WORKER, "Wrong Worker lifecycle configuration");
  const baseMigrations = baseConfig.migrations;
  const candidateMigrations = candidateConfig.migrations;
  requireValue(
    Array.isArray(baseMigrations) &&
      baseMigrations.length &&
      Array.isArray(candidateMigrations) &&
      candidateMigrations.length,
    "Missing lifecycle migration chain",
  );
  const previousMigrationTag = baseMigrations.at(-1).tag;
  const candidateMigrationTag = candidateMigrations.at(-1).tag;
  requireValue(
    remote.migrationTag === previousMigrationTag,
    "Remote migration tag differs from active code; forward recovery review required, do not rerun deploy",
  );
  let mode = "ordinary";
  if (!equal(lifecycle(baseConfig), lifecycle(candidateConfig))) {
    mode = "bootstrap";
    requireValue(
      equal(baseMigrations, [V2]) && equal(candidateMigrations, [V2, V3]),
      "Only the reviewed v2 to v3 ClickContext bootstrap is permitted",
    );
    const expected = {
      ...baseConfig,
      migrations: [V2, V3],
      durable_objects: { ...baseConfig.durable_objects, bindings: [...baseConfig.durable_objects.bindings, BINDING] },
      previews: {
        ...baseConfig.previews,
        durable_objects: {
          ...baseConfig.previews.durable_objects,
          bindings: [...baseConfig.previews.durable_objects.bindings, BINDING],
        },
      },
    };
    requireValue(equal(expected, candidateConfig), "Bootstrap may only append the approved migration and two bindings");
    requireValue(
      Array.isArray(input.changedPaths) && input.changedPaths.every((path) => BOOTSTRAP_PATHS.has(path)),
      "Bootstrap contains unreviewed business, database or tooling changes",
    );
    requireValue(
      normalized(input.candidateFiles?.["src/durable/ClickContextShard.ts"]) === STUB,
      "Bootstrap must contain the exact dormant context class",
    );
    const beforeIndex = normalized(input.baseFiles?.["src/index.ts"]);
    requireValue(
      beforeIndex.includes('import { UniqueShard } from "./durable/UniqueShard";') &&
        beforeIndex.includes("export { UniqueShard };"),
      "Unknown baseline Worker entrypoint",
    );
    const expectedIndex = beforeIndex
      .replace(
        'import { UniqueShard } from "./durable/UniqueShard";',
        'import { UniqueShard } from "./durable/UniqueShard";\nimport { ClickContextShard } from "./durable/ClickContextShard";',
      )
      .replace("export { UniqueShard };", "export { UniqueShard, ClickContextShard };");
    requireValue(
      normalized(input.candidateFiles?.["src/index.ts"]) === expectedIndex,
      "Bootstrap entrypoint contains extra behavior",
    );
    if (input.changedPaths.includes("worker-configuration.d.ts"))
      requireValue(
        digest(normalized(input.candidateFiles?.["worker-configuration.d.ts"])) === GENERATED_TYPES_SHA256,
        "Bootstrap generated type delta differs from the reviewed artifact",
      );
  }
  return {
    schemaVersion: 1,
    mode,
    rollbackAllowed: mode === "ordinary",
    accountId: remote.accountId,
    workerName: WORKER,
    baseSha,
    baseTree,
    candidateSha,
    candidateTree,
    previousVersionId: remote.versionId,
    previousDeploymentId: remote.deploymentId,
    previousVersionTag: remote.versionTag,
    previousMigrationTag,
    candidateMigrationTag,
    baseLifecycleFingerprint: digest(canonical(lifecycle(baseConfig))),
    lifecycleFingerprint: digest(canonical(lifecycle(candidateConfig))),
  };
}

export function recoveryDecision(plan, current, expectedMessage) {
  const base = {
    mode: plan.mode,
    rollbackAllowed: plan.rollbackAllowed,
    previousVersionId: plan.previousVersionId,
    previousMigrationTag: plan.previousMigrationTag,
    candidateMigrationTag: plan.candidateMigrationTag,
    current: current || null,
  };
  const known =
    current &&
    current.accountId === plan.accountId &&
    current.workerName === plan.workerName &&
    UUID.test(current.versionId || "") &&
    UUID.test(current.deploymentId || "");
  const unchanged =
    known &&
    current.versionId === plan.previousVersionId &&
    current.versionTag === plan.previousVersionTag &&
    current.migrationTag === plan.previousMigrationTag;
  if (unchanged)
    return {
      ...base,
      action: "none",
      reason: "Active version and remote migration tag both remain at the pre-upload baseline",
    };
  if (plan.mode === "bootstrap")
    return {
      ...base,
      action: "forward",
      reason:
        "DO namespace bootstrap crossed or may have crossed an irreversible boundary; never roll back pre-v3; preserve evidence and use a reviewed forward recovery PR",
    };
  if (
    !known ||
    current.migrationTag !== plan.candidateMigrationTag ||
    current.versionTag !== `gh-${plan.candidateSha}` ||
    current.versionMessage !== expectedMessage ||
    !plan.rollbackAllowed
  )
    return {
      ...base,
      action: "manual",
      reason: "Current target, migration tag or exact release ownership is unproven; automatic rollback blocked",
    };
  return {
    ...base,
    action: "rollback",
    reason: "Exact release ownership and unchanged DO lifecycle permit rollback to the recorded previous version",
  };
}

function git(args) {
  try {
    return execFileSync("git", args, {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
      windowsHide: true,
    }).trimEnd();
  } catch {
    throw new Error("Git lifecycle evidence unavailable");
  }
}
function parseConfig(text) {
  const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", text);
  requireValue(!parsed.error && parsed.config, "Lifecycle config could not be parsed");
  return parsed.config;
}
function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}
function writeJson(path, value) {
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
}
function file(name) {
  requireValue(process.env.RUNNER_TEMP, "RUNNER_TEMP required");
  return join(process.env.RUNNER_TEMP, name);
}
function output(values) {
  requireValue(process.env.GITHUB_OUTPUT, "GITHUB_OUTPUT required");
  for (const [key, value] of Object.entries(values)) {
    const text = String(value);
    requireValue(!/[\r\n]/.test(text), "Unsafe lifecycle output");
    appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${text}\n`);
  }
}
function releaseIdentity() {
  const sha = process.env.GITHUB_SHA,
    repository = process.env.GITHUB_REPOSITORY,
    runId = process.env.GITHUB_RUN_ID;
  requireValue(
    SHA.test(sha || "") &&
      repository === "isuyee88/keitaro-benchmark-cf" &&
      /^\d+$/.test(runId || "") &&
      process.env.GITHUB_SERVER_URL === "https://github.com",
    "Lifecycle must run in the exact project GitHub deployment context",
  );
  requireValue(
    git(["rev-parse", "HEAD"]) === sha && !git(["status", "--porcelain", "--untracked-files=normal"]),
    "Lifecycle requires clean exact release checkout",
  );
  return {
    sha,
    tree: git(["rev-parse", "HEAD^{tree}"]),
    message: `commit=${sha} run=https://github.com/${repository}/actions/runs/${runId}`,
  };
}
export async function inspectRemoteState({ run, fetchImpl = fetch, accountId, token }) {
  requireValue(
    /^[a-f0-9]{32}$/i.test(accountId || "") && token,
    "Explicit Cloudflare deployment account credentials required",
  );
  // The service's migration tag can advance even if deployment activation fails.
  // This is the same endpoint/field consumed by installed Wrangler getMigrationsToUpload.
  const response = await fetchImpl(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/services/${WORKER}`,
    { headers: { authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(20000) },
  );
  requireValue(response.status === 200, "Cloudflare service lifecycle unavailable");
  const service = await response.json();
  const migrationTag = service?.result?.default_environment?.script?.migration_tag;
  requireValue(
    service?.success === true && typeof migrationTag === "string" && /^[A-Za-z0-9_.-]{1,128}$/.test(migrationTag),
    "Cloudflare migration tag unavailable",
  );
  const deployment = activeDeployment(await run(["deployments", "status", "--name", WORKER, "--json"]));
  const version = await run(["versions", "view", deployment.versions[0].version_id, "--name", WORKER, "--json"]);
  requireValue(version?.id === deployment.versions[0].version_id, "Version/deployment snapshot mismatch");
  const tag = version.annotations?.["workers/tag"],
    message = version.annotations?.["workers/message"];
  const versionTag = typeof tag === "string" && /^gh-[a-f0-9]{40}$/.test(tag) ? tag : null;
  const versionMessage =
    typeof message === "string" &&
    /^commit=[a-f0-9]{40} run=https:\/\/github\.com\/isuyee88\/keitaro-benchmark-cf\/actions\/runs\/\d+$/.test(message)
      ? message
      : null;
  return {
    accountId,
    workerName: WORKER,
    migrationTag,
    versionId: version.id,
    deploymentId: deployment.id,
    versionTag,
    versionMessage,
  };
}
async function remoteState() {
  try {
    return await inspectRemoteState({
      run: createCaptureWrangler(ROOT),
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
      token: process.env.CLOUDFLARE_API_TOKEN,
    });
  } catch {
    throw new Error("Cloudflare lifecycle snapshot unavailable; no raw response was logged");
  }
}
function loadPlan(identity, io) {
  const plan = io.readJson(io.file("do-lifecycle-plan.json"));
  requireValue(
    plan.schemaVersion === 1 &&
      plan.candidateSha === identity.sha &&
      plan.candidateTree === identity.tree &&
      plan.accountId === io.accountId &&
      plan.workerName === WORKER,
    "Lifecycle plan does not belong to this exact release",
  );
  return plan;
}
export function artifactManifest(plan, workspace = ROOT) {
  const root = realpathSync(join(workspace, "dist"));
  const files = [];
  function visit(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name);
      requireValue(!entry.isSymbolicLink(), "Built artifact symlinks are unsupported");
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile())
        files.push({
          path: relative(root, path).replaceAll("\\", "/"),
          sha256: digest(readFileSync(path)),
          bytes: statSync(path).size,
        });
      else throw new Error("Unsupported built artifact entry");
    }
  }
  visit(root);
  requireValue(files.length > 0, "Built artifact empty");
  const redirect = readJson(join(workspace, ".wrangler/deploy/config.json"));
  requireValue(
    typeof redirect.configPath === "string" && redirect.configPath.length,
    "Generated deployment redirect missing",
  );
  requireValue(
    !redirect.auxiliaryWorkers || (Array.isArray(redirect.auxiliaryWorkers) && redirect.auxiliaryWorkers.length === 0),
    "Unexpected auxiliary Worker artifact",
  );
  const configPath = resolve(workspace, ".wrangler/deploy", redirect.configPath);
  const inside = relative(root, realpathSync(configPath));
  requireValue(
    inside && !inside.startsWith("..") && !isAbsolute(inside),
    "Deploy config must point inside hashed dist",
  );
  const built = readJson(configPath);
  requireValue(
    built.name === WORKER && digest(canonical(lifecycle(built))) === plan.lifecycleFingerprint,
    "Built lifecycle differs from reviewed source plan",
  );
  return {
    schemaVersion: 1,
    candidateSha: plan.candidateSha,
    candidateTree: plan.candidateTree,
    lifecycleFingerprint: plan.lifecycleFingerprint,
    artifactSha256: digest(canonical(files)),
    deployConfigPath: inside.replaceAll("\\", "/"),
    files,
  };
}
export async function executeLifecycle(action, io) {
  requireValue(
    ["prepare", "artifact", "before-upload", "after-upload", "recover", "before-rollback"].includes(action),
    "Invalid lifecycle action",
  );
  const { identity, remoteState, writeJson, readJson, file, git, output, artifactManifest } = io;
  if (action === "prepare") {
    const remote = await remoteState();
    writeJson(file("do-lifecycle-before.json"), { candidateSha: identity.sha, candidateTree: identity.tree, remote });
    requireValue(remote.versionTag && remote.versionMessage, "Active production release belongs to unknown provenance");
    const baseSha = remote.versionTag.slice(3);
    requireValue(
      remote.versionMessage.startsWith(
        `commit=${baseSha} run=https://github.com/isuyee88/keitaro-benchmark-cf/actions/runs/`,
      ),
      "Active production release belongs to unknown provenance",
    );
    git(["merge-base", "--is-ancestor", baseSha, identity.sha]);
    const paths = git(["diff", "--name-only", baseSha, identity.sha]).split("\n").filter(Boolean);
    const get = (ref, path) => git(["show", `${ref}:${path}`]) + "\n";
    const baseFiles = { "src/index.ts": get(baseSha, "src/index.ts") };
    const candidateFiles = Object.fromEntries(
      ["src/index.ts", "src/durable/ClickContextShard.ts", "worker-configuration.d.ts"]
        .filter((path) => paths.includes(path))
        .map((path) => [path, get(identity.sha, path)]),
    );
    const baseConfig = parseConfig(get(baseSha, "wrangler.jsonc"));
    const candidateConfig = parseConfig(get(identity.sha, "wrangler.jsonc"));
    if (remote.migrationTag !== baseConfig.migrations?.at(-1)?.tag) {
      writeJson(file("do-lifecycle-blocked.json"), {
        action: "forward",
        candidateSha: identity.sha,
        candidateTree: identity.tree,
        baseSha,
        remote,
        baseMigrationTag: baseConfig.migrations?.at(-1)?.tag ?? null,
        reason: "Remote migration state and active code differ; no generic retry or pre-boundary rollback is permitted",
      });
      output({
        mode: "unproven",
        rollback_allowed: false,
        action: "forward",
        migration_before: remote.migrationTag,
        migration_after: candidateConfig.migrations?.at(-1)?.tag || "unknown",
      });
      throw new Error(
        "Remote migration tag differs from active code; preserve evidence and submit a reviewed forward recovery PR; do not rerun deploy",
      );
    }
    const plan = planLifecycle({
      baseSha,
      baseTree: git(["rev-parse", `${baseSha}^{tree}`]),
      candidateSha: identity.sha,
      candidateTree: identity.tree,
      baseIsAncestor: true,
      baseConfig,
      candidateConfig,
      baseFiles,
      candidateFiles,
      changedPaths: paths,
      remote,
    });
    // Tie the existing rollback snapshot to this same remotely observed active version.
    const previous = activeDeployment(readJson(file("previous-deployment.json")));
    requireValue(
      previous.id === remote.deploymentId && previous.versions[0].version_id === remote.versionId,
      "Previous deployment changed before lifecycle planning",
    );
    writeJson(file("do-lifecycle-plan.json"), { ...plan, plannedAt: new Date().toISOString() });
    output({
      mode: plan.mode,
      rollback_allowed: plan.rollbackAllowed,
      migration_before: plan.previousMigrationTag,
      migration_after: plan.candidateMigrationTag,
    });
    console.log(`[do-lifecycle] ${plan.mode}; rollbackAllowed=${plan.rollbackAllowed}`);
    return;
  }
  const plan = loadPlan(identity, io);
  if (action === "artifact") {
    writeJson(file("do-lifecycle-artifact.json"), artifactManifest(plan));
    console.log("[do-lifecycle] built artifact recorded before upload");
    return;
  }
  if (action === "before-upload") {
    requireValue(
      equal(readJson(file("do-lifecycle-artifact.json")), artifactManifest(plan)),
      "Built artifact changed after recording",
    );
    const current = await remoteState();
    requireValue(
      current.versionId === plan.previousVersionId &&
        current.deploymentId === plan.previousDeploymentId &&
        current.versionTag === plan.previousVersionTag &&
        current.migrationTag === plan.previousMigrationTag,
      "Production state changed before upload; forward review required",
    );
    console.log("[do-lifecycle] exact artifact and production baseline confirmed");
    return;
  }
  if (action === "after-upload") {
    const current = await remoteState();
    writeJson(file("do-lifecycle-after.json"), current);
    requireValue(
      current.versionTag === `gh-${identity.sha}` &&
        current.versionMessage === identity.message &&
        current.migrationTag === plan.candidateMigrationTag,
      "Uploaded lifecycle/ownership did not match the plan",
    );
    console.log("[do-lifecycle] uploaded lifecycle confirmed");
    return;
  }
  let current = null;
  try {
    current = await remoteState();
  } catch {
    /* unavailable state must still create a safe recovery decision */
  }
  const decision = recoveryDecision(plan, current, identity.message);
  if (action === "before-rollback") {
    const prior = readJson(file("do-lifecycle-recovery.json"));
    requireValue(
      decision.action === "rollback" && prior.action === "rollback" && equal(prior.current, current),
      "Lifecycle or deployment changed; automatic rollback blocked",
    );
    console.log("[do-lifecycle] same-boundary rollback remains authorized");
    return;
  }
  writeJson(file("do-lifecycle-recovery.json"), decision);
  output({
    action: decision.action,
    reason: decision.reason,
    evidence: JSON.stringify(decision),
    current_version_id: current?.versionId || "unavailable",
    current_deployment_id: current?.deploymentId || "unavailable",
    current_version_tag: current?.versionTag || "unavailable",
  });
  console.log(`[do-lifecycle] recovery=${decision.action}`);
}

async function main() {
  requireValue(process.argv.length === 3, "Invalid lifecycle arguments");
  await executeLifecycle(process.argv[2], {
    identity: releaseIdentity(),
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
    remoteState,
    writeJson,
    readJson,
    file,
    git,
    output,
    artifactManifest,
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  main().catch(() => {
    console.error(
      "[do-lifecycle] Lifecycle operation failed; review recorded lifecycle evidence. No raw remote response was logged.",
    );
    process.exitCode = 2;
  });
