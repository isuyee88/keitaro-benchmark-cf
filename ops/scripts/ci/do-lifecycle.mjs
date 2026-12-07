import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { activeDeployment, healthyRelease } from "./release-record.mjs";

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
  "ops/scripts/ci/release-evidence.mjs",
  "ops/scripts/dev/local-deploy.mjs",
  "ops/scripts/dev/local-deploy.test.mjs",
  "ops/scripts/dev/local-release-evidence.mjs",
  "ops/scripts/dev/local-release-evidence.test.mjs",
  "ops/scripts/dev/stage-verify.mjs",
  "ops/scripts/dev/stage-verify.test.mjs",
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

/**
 * 追加式 DO 变更审核（2026-11-16 新增，覆盖 #347 global 层这类「新增一个 DO class」）：
 * 允许在既有迁移链**末尾追加** new_sqlite_classes 迁移，并**同步追加**同名的 durable_objects 绑定；
 * 既有迁移条目、既有绑定、其余配置必须逐字不变。删除/改名/转移/新增非 SQLite class 一律拒绝。
 * 与 legacy v2→v3 bootstrap 的区别：bootstrap 是历史一次性引导（现在已越过），本路径是常规增量发布。
 */
function additiveDoChange(baseConfig, candidateConfig) {
  const baseMigrations = baseConfig.migrations ?? [];
  const candidateMigrations = candidateConfig.migrations ?? [];
  if (candidateMigrations.length <= baseMigrations.length) return null;
  if (!equal(candidateMigrations.slice(0, baseMigrations.length), baseMigrations)) return null;
  const appended = candidateMigrations.slice(baseMigrations.length);
  const newClasses = new Set();
  for (const migration of appended) {
    if (!migration || typeof migration.tag !== "string") return null;
    if (!Array.isArray(migration.new_sqlite_classes) || migration.new_sqlite_classes.length === 0) return null;
    if (
      migration.new_classes ||
      migration.renamed_classes ||
      migration.deleted_classes ||
      migration.transferred_classes
    )
      return null;
    for (const name of migration.new_sqlite_classes) {
      if (newClasses.has(name)) return null;
      newClasses.add(name);
    }
  }
  const baseBindings = baseConfig.durable_objects?.bindings ?? [];
  const candidateBindings = candidateConfig.durable_objects?.bindings ?? [];
  if (baseBindings.some((binding) => !candidateBindings.some((candidate) => equal(candidate, binding)))) return null;
  const addedBindings = candidateBindings.filter(
    (candidate) => !baseBindings.some((binding) => equal(binding, candidate)),
  );
  if (!addedBindings.length) return null;
  if (addedBindings.some((binding) => !newClasses.has(binding.class_name))) return null;
  const basePreview = baseConfig.previews?.durable_objects?.bindings ?? [];
  const candidatePreview = candidateConfig.previews?.durable_objects?.bindings ?? [];
  if (!equal(candidatePreview, candidateBindings)) return null;
  if (basePreview.some((binding) => !candidatePreview.some((candidate) => equal(candidate, binding)))) return null;
  // 除 migrations / durable_objects / previews.durable_objects 外，配置必须完全相同。
  const withoutLifecycle = (config) => {
    const { migrations: _migrations, durable_objects: _bindings, ...rest } = config;
    const previews = config.previews ? { ...config.previews, durable_objects: undefined } : config.previews;
    return { ...rest, previews };
  };
  if (!equal(withoutLifecycle(baseConfig), withoutLifecycle(candidateConfig))) return null;
  return { appendedMigrations: appended, addedBindings };
}

function validDeliveryProtocol(value) {
  return value && [1, 2].includes(value.reader) && [1, 2].includes(value.publisher) && value.publisher <= value.reader;
}

/** A publisher may emit only formats understood by the actual rollback target. */
export function planDeliveryProtocol(previous, candidate) {
  requireValue(
    validDeliveryProtocol(previous) && validDeliveryProtocol(candidate),
    "Invalid Landing delivery protocol declaration",
  );
  requireValue(candidate.reader >= previous.reader, "Landing delivery reader downgrade is forbidden");
  requireValue(candidate.publisher <= previous.reader, "Landing delivery publisher exceeds the deployed reader floor");
  return { previous: { ...previous }, candidate: { ...candidate }, rollbackAllowed: true };
}

export function verifyDeliveryProtocolHealth(body, versionId, versionTag, expected, opts) {
  // 版本 tag 的「空串」与「缺失」必须等价：wrangler secret put 产生的 secret-successor 版本
  // 在 health 里 tag 为 ""，而 inspectRemoteState 归一化为 null（2026-11-16 生产实测）。
  requireValue(
    healthyRelease(body) &&
      (opts?.allowedVersionIds
        ? opts.allowedVersionIds.includes(body.cloudflareVersion?.id)
        : body.cloudflareVersion?.id === versionId) &&
      (body.cloudflareVersion?.tag || null) === (versionTag ?? null) &&
      validDeliveryProtocol(expected) &&
      equal(body.landingDeliveryProtocol, expected),
    "Actual Landing delivery protocol, health or version does not match the source plan",
  );
  return { ...expected };
}

/** Inspect the exact Git source, never an environment-controlled reader marker. */
export function deliveryProtocolSource(source, healthSource, config) {
  requireValue(typeof source === "string" && typeof healthSource === "string", "Landing protocol source unavailable");
  const ast = ts.createSourceFile("landing-delivery-release.ts", source, ts.ScriptTarget.Latest, true);
  const readers = ast.statements.flatMap((statement) =>
    ts.isVariableStatement(statement) &&
    (statement.declarationList.flags & ts.NodeFlags.Const) !== 0 &&
    statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
      ? statement.declarationList.declarations.filter(
          (declaration) => declaration.name.getText(ast) === "LANDING_DELIVERY_READER",
        )
      : [],
  );
  requireValue(
    readers.length === 1 &&
      readers[0].initializer &&
      ts.isNumericLiteral(readers[0].initializer) &&
      readers[0].initializer.text === "2",
    "Landing delivery reader must be a reviewed compiled constant",
  );
  const health = ts.createSourceFile("health.ts", healthSource, ts.ScriptTarget.Latest, true);
  let importFound = false,
    callFound = false;
  const visit = (node) => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === "../../shared/landing-delivery-release"
    )
      importFound ||=
        node.importClause?.namedBindings &&
        ts.isNamedImports(node.importClause.namedBindings) &&
        node.importClause.namedBindings.elements.some((element) => element.name.text === "landingDeliveryProtocol");
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText(health) === "landingDeliveryProtocol" &&
      ts.isCallExpression(node.initializer)
    )
      callFound ||=
        node.initializer.expression.getText(health) === "landingDeliveryProtocol" &&
        node.initializer.arguments.length === 1 &&
        node.initializer.arguments[0].getText(health) === "c.env";
    ts.forEachChild(node, visit);
  };
  visit(health);
  requireValue(importFound && callFound, "Health must report the compiled Landing delivery protocol");
  const publisher = config?.vars?.LANDING_DELIVERY_PUBLISHER;
  requireValue(
    publisher === "1" || publisher === "2",
    "Landing delivery publisher must be explicitly declared as 1 or 2",
  );
  return {
    protocol: { reader: 2, publisher: Number(publisher) },
    sourceSha256: digest(normalized(source)),
    healthSourceSha256: digest(normalized(healthSource)),
    configSha256: digest(canonical(config)),
  };
}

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
  const previousCodeProvenance = secretSuccessorProvenance(remote);
  requireValue(
    (previousCodeProvenance?.tag ?? remote.versionTag) === `gh-${baseSha}`,
    "Production version tag does not identify the compared base",
  );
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
    // 追加式 DO 变更（新增 class + 绑定）是常规发布，不进入 bootstrap 的不可回滚语义。
    // 历史 v2→v3 bootstrap 必须先判定（它同样满足「追加」形状，但走更严格的专用校验）。
    const legacyBootstrap = equal(baseMigrations, [V2]) && equal(candidateMigrations, [V2, V3]);
    if (!legacyBootstrap && additiveDoChange(baseConfig, candidateConfig)) {
      mode = "additive";
    } else {
      mode = "bootstrap";
      requireValue(legacyBootstrap, "Only the reviewed v2 to v3 ClickContext bootstrap is permitted");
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
      requireValue(
        equal(expected, candidateConfig),
        "Bootstrap may only append the approved migration and two bindings",
      );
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
  }
  return {
    schemaVersion: 1,
    mode,
    // additive：只追加了新 DO class 的迁移与绑定，旧版本代码不认识新 class，回滚安全。
    rollbackAllowed: mode === "ordinary" || mode === "additive",
    accountId: remote.accountId,
    workerName: WORKER,
    baseSha,
    baseTree,
    candidateSha,
    candidateTree,
    previousVersionId: remote.versionId,
    previousDeploymentId: remote.deploymentId,
    previousVersionTag: remote.versionTag,
    previousCodeProvenance,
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
    equal(current.codeProvenance ?? null, plan.previousCodeProvenance ?? null) &&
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
/** A source identity is trusted only when the complete message names the tagged commit. */
/** Strict release provenance; bypass mode admits a tag-only floor after explicit operator approval. */
export function resolveReleaseProvenance(remote, { bypass = false } = {}) {
  const proof = secretSuccessorProvenance(remote);
  const parsed = parseReleaseProvenance(proof?.tag ?? remote?.versionTag, proof?.message ?? remote?.versionMessage);
  if (parsed) return parsed;
  if (!bypass) return null;
  const sha = /^gh-([a-f0-9]{40})$/.exec(remote?.versionTag ?? "")?.[1];
  return sha ? { source: "local", sha, prNumber: null, releaseId: null, bypass: true } : null;
}

export function parseReleaseProvenance(tag, message) {
  if (typeof tag !== "string" || !/^gh-[a-f0-9]{40}$/.test(tag) || typeof message !== "string") return null;
  const sha = tag.slice(3);
  const actions = message.match(
    /^commit=([a-f0-9]{40}) run=https:\/\/github\.com\/isuyee88\/keitaro-benchmark-cf\/actions\/runs\/([1-9]\d*)$/,
  );
  if (actions?.[1] === sha) return { source: "actions", sha, runId: actions[2] };
  const local = message.match(
    /^commit=([a-f0-9]{40}) source=local pr=https:\/\/github\.com\/isuyee88\/keitaro-benchmark-cf\/pull\/([1-9]\d*) release=([a-f0-9-]{36})$/,
  );
  if (local?.[1] !== sha || !UUID.test(local[3]) || !Number.isSafeInteger(Number(local[2]))) return null;
  return { source: "local", sha, prNumber: Number(local[2]), releaseId: local[3] };
}

function secretSuccessorProvenance(remote) {
  const proof = remote?.codeProvenance;
  if (proof === undefined || proof === null) return null;
  requireValue(
    remote.versionTag === null &&
      remote.versionMessage === null &&
      proof.source === "secret-successor" &&
      UUID.test(proof.referenceVersionId || "") &&
      proof.referenceVersionId !== remote.versionId &&
      /^[a-f0-9]{64}$/.test(proof.fingerprint || "") &&
      parseReleaseProvenance(proof.tag, proof.message),
    "Secret successor code provenance is invalid",
  );
  return {
    source: proof.source,
    referenceVersionId: proof.referenceVersionId,
    tag: proof.tag,
    message: proof.message,
    fingerprint: proof.fingerprint,
  };
}

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const migrationTagValid = (value) => typeof value === "string" && /^[A-Za-z0-9_.-]{1,128}$/.test(value);

function timestamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value)) return NaN;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 19) === value.slice(0, 19) ? parsed : NaN;
}

/** Compare every resource field except secret values; reject ambiguous binding names before filtering. */
export function nonsecretResources(version) {
  const resources = version?.resources;
  requireValue(
    isRecord(resources) &&
      isRecord(resources.script) &&
      typeof resources.script.etag === "string" &&
      resources.script.etag.trim().length > 0 &&
      isRecord(resources.script_runtime) &&
      migrationTagValid(resources.script_runtime.migration_tag) &&
      typeof resources.script_runtime.compatibility_date === "string" &&
      Number.isFinite(timestamp(`${resources.script_runtime.compatibility_date}T00:00:00Z`)) &&
      Array.isArray(resources.script_runtime.compatibility_flags) &&
      resources.script_runtime.compatibility_flags.every((flag) => typeof flag === "string" && flag.length > 0) &&
      Array.isArray(resources.bindings),
    "Secret successor requires complete script, runtime and binding resources",
  );
  const names = new Set();
  for (const binding of resources.bindings) {
    requireValue(
      isRecord(binding) &&
        typeof binding.name === "string" &&
        binding.name.length > 0 &&
        typeof binding.type === "string" &&
        binding.type.length > 0 &&
        !names.has(binding.name),
      "Secret successor has invalid or duplicate bindings",
    );
    names.add(binding.name);
  }
  return {
    ...resources,
    bindings: resources.bindings
      .filter((binding) => binding.type !== "secret_text")
      .toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  };
}

async function proveSecretSuccessor(current, baselineVersionId, run) {
  const absent = (value) => value === undefined || value === null || value === "";
  requireValue(
    typeof baselineVersionId === "string" &&
      UUID.test(baselineVersionId) &&
      current.id !== baselineVersionId &&
      absent(current.annotations?.["workers/tag"]) &&
      absent(current.annotations?.["workers/message"]) &&
      current.annotations?.["workers/triggered_by"] === "secret",
    "Explicit secret-only successor and reference version required",
  );
  const reference = await run(["versions", "view", baselineVersionId, "--name", WORKER, "--json"]);
  const tag = reference?.annotations?.["workers/tag"],
    message = reference?.annotations?.["workers/message"];
  const created = timestamp(current.metadata?.created_on),
    referenceCreated = timestamp(reference?.metadata?.created_on);
  requireValue(
    reference?.id === baselineVersionId &&
      parseReleaseProvenance(tag, message) &&
      Number.isFinite(created) &&
      Number.isFinite(referenceCreated) &&
      referenceCreated < created,
    "Secret successor reference identity or chronology is unproven",
  );
  const resources = nonsecretResources(current);
  requireValue(
    equal(resources, nonsecretResources(reference)),
    "Secret successor code, runtime or nonsecret resources differ from reference",
  );
  return {
    source: "secret-successor",
    referenceVersionId: baselineVersionId,
    tag,
    message,
    fingerprint: digest(canonical(resources)),
  };
}

/** Local callers provide their own release identity; no fabricated runner context is accepted. */
export function createLocalLifecycleIdentity({ sha, tree, prNumber, releaseId }, gitRead = git) {
  requireValue(
    SHA.test(sha || "") &&
      SHA.test(tree || "") &&
      Number.isSafeInteger(prNumber) &&
      prNumber > 0 &&
      typeof releaseId === "string" &&
      UUID.test(releaseId),
    "Explicit local commit, tree, PR and release identities required",
  );
  requireValue(
    gitRead(["rev-parse", "HEAD"]) === sha &&
      gitRead(["rev-parse", "HEAD^{tree}"]) === tree &&
      !gitRead(["status", "--porcelain", "--untracked-files=normal"]),
    "Lifecycle requires clean exact local release checkout",
  );
  const message = `commit=${sha} source=local pr=https://github.com/isuyee88/keitaro-benchmark-cf/pull/${prNumber} release=${releaseId}`;
  requireValue(parseReleaseProvenance(`gh-${sha}`, message), "Invalid local release provenance");
  return { sha, tree, message };
}

export async function inspectRemoteState({ run, fetchImpl = fetch, accountId, token, baselineVersionId }) {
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
  requireValue(service?.success === true && migrationTagValid(migrationTag), "Cloudflare migration tag unavailable");
  const deployment = activeDeployment(await run(["deployments", "status", "--name", WORKER, "--json"]));
  const version = await run(["versions", "view", deployment.versions[0].version_id, "--name", WORKER, "--json"]);
  requireValue(version?.id === deployment.versions[0].version_id, "Version/deployment snapshot mismatch");
  const tag = version.annotations?.["workers/tag"],
    message = version.annotations?.["workers/message"];
  const versionTag = typeof tag === "string" && /^gh-[a-f0-9]{40}$/.test(tag) ? tag : null;
  const versionMessage = parseReleaseProvenance(versionTag, message) ? message : null;
  const codeProvenance =
    !versionMessage && baselineVersionId !== undefined
      ? await proveSecretSuccessor(version, baselineVersionId, run)
      : null;
  return {
    accountId,
    workerName: WORKER,
    migrationTag,
    versionId: version.id,
    deploymentId: deployment.id,
    versionTag,
    versionMessage,
    ...(codeProvenance ? { codeProvenance } : {}),
  };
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
  if (plan.deliveryProtocol)
    requireValue(
      built.vars?.LANDING_DELIVERY_PUBLISHER === String(plan.deliveryProtocol.candidate.publisher),
      "Built Landing delivery publisher differs from reviewed source plan",
    );
  return {
    schemaVersion: 1,
    candidateSha: plan.candidateSha,
    candidateTree: plan.candidateTree,
    lifecycleFingerprint: plan.lifecycleFingerprint,
    ...(plan.deliveryProtocol ? { deliveryProtocol: plan.deliveryProtocol.candidate } : {}),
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
    const provenance = resolveReleaseProvenance(remote, { bypass: io.bypass === true });
    requireValue(provenance, "Active production release belongs to unknown provenance");
    const baseSha = provenance.sha;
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
        equal(current.codeProvenance ?? null, plan.previousCodeProvenance ?? null) &&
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

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  console.error("[do-lifecycle] Use the guarded local release entry: node ops/run.mjs deploy prod");
  process.exitCode = 2;
}
