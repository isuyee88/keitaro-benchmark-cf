import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import ts from "typescript";
import { nonsecretResources, parseReleaseProvenance } from "../ci/do-lifecycle.mjs";
import { activeDeployment, healthyRelease } from "../ci/release-record.mjs";
import { readonlyCommand, snapshotCommandError } from "./cloudflare-readonly.mjs";
import { waitForOwnedPreview } from "./remote-preview-ready.mjs";

export const BOT_PREVIEW_MODE = "remote-preview";
export const BOT_PREVIEW_ARCHIVE = "remote-preview-stage-archive.json";
export const BOT_PREVIEW_CHECK = "ops/scripts/dev/bot-ua-stage.mjs";
const WORKER = "keitaro-benchmark-cf";
const HOST = "p.isuyee.com";
const BUILD_CONFIG = "dist/keitaro_benchmark_cf/wrangler.json";
const MAIN = "dist/keitaro_benchmark_cf/index.js";
const ASSETS = "dist/client";
const INSTALLED_DOS = [
  { name: "UNIQUE_DO", class_name: "UniqueShard" },
  { name: "CLICK_CONTEXT_DO", class_name: "ClickContextShard" },
  { name: "GLOBAL_UNIQUE_DO", class_name: "GlobalUniqueShard" },
];
const PREVIEW_NAME = /^keitaro-benchmark-cf-ua-preview-[a-f0-9]{16}$/;
const SHA = /^[a-f0-9]{40}$/;
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const SCHEMA = /^\d+\.\d+\.\d+$/;
const RUNTIME_PATHS = [
  "src",
  "shared",
  "web",
  "migrations",
  "public",
  "wrangler.jsonc",
  "vite.config.ts",
  "index.html",
  "package.json",
  "package-lock.json",
  "worker-configuration.d.ts",
  "tsconfig.json",
  "tsconfig.web.json",
  "ops/scripts/dev/cloudflare-dev.ts",
];
const BOT_DIFF = new Set([
  "shared/bot-ua-seed.json",
  "shared/bot-ua.ts",
  "src/lib/bot-evidence.ts",
  "src/lib/live-click-config.ts",
  "src/lib/runtime-settings.ts",
  "src/lib/settings-audit.ts",
  "src/lib/settings.ts",
  "src/routes/click.ts",
  "src/routes/settings.ts",
  "web/src/components/BotUaCatalog.tsx",
  "web/src/lib/settings.ts",
  "web/src/pages/settings/BotSettings.tsx",
]);
const BOT_CHECKS = [
  "saved-disabled-rule-and-repeat-import",
  "edited-and-reopened-literal-rule",
  "four-click-redirects",
  "analytics-engine-bot-and-flow-readback",
  "test-rule-disabled",
];
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const blocked = (reason) => {
  throw new Error("Stage blocked: " + reason);
};
const wrangler = (root) => join(root, "node_modules/wrangler/bin/wrangler.js");
const runtimeEnv = () => ({
  ...process.env,
  WRANGLER_LOG: "log",
  WRANGLER_SEND_METRICS: "false",
  CLOUDFLARE_INCLUDE_PROCESS_ENV: "false",
  CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false",
});

function parseConfig(bytes) {
  const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", String(bytes));
  if (parsed.error || !parsed.config) blocked("production configuration could not be parsed");
  return parsed.config;
}

function bindings(config) {
  return {
    d1: config.d1_databases?.map(({ binding, database_id }) => ({ binding, database_id })),
    kv: config.kv_namespaces?.map(({ binding, id }) => ({ binding, id })),
    ae: config.analytics_engine_datasets?.map(({ binding, dataset }) => ({ binding, dataset })),
    analyticsSql: config.analytics?.binding,
    durableObjects: INSTALLED_DOS.map((item) => ({ ...item, script_name: WORKER })),
  };
}

export function buildPreviewConfig(production, built, name, paths) {
  const expectedRoutes = [{ pattern: HOST, custom_domain: true }];
  if (
    !PREVIEW_NAME.test(name) ||
    production.name !== WORKER ||
    built.name !== WORKER ||
    !isDeepStrictEqual(production.routes, expectedRoutes) ||
    !isDeepStrictEqual(built.routes, expectedRoutes) ||
    built.main !== "index.js" ||
    built.assets?.directory !== "../client" ||
    built.no_bundle !== true ||
    !isDeepStrictEqual(built.durable_objects?.bindings, INSTALLED_DOS) ||
    !isDeepStrictEqual(production.durable_objects?.bindings, INSTALLED_DOS) ||
    !isDeepStrictEqual(bindings(production), bindings(built)) ||
    !isDeepStrictEqual(production.vars, built.vars) ||
    built.analytics?.binding !== "ANALYTICS_SQL" ||
    built.compatibility_date !== production.compatibility_date ||
    !isDeepStrictEqual(built.compatibility_flags, production.compatibility_flags) ||
    built.d1_databases?.some((x) => x.preview_database_id && x.preview_database_id !== x.database_id) ||
    built.kv_namespaces?.some((x) => x.preview_id && x.preview_id !== x.id) ||
    built.version_metadata?.binding !== "CF_VERSION_METADATA"
  )
    blocked("preview build or binding configuration differs from production source");
  // Select the built Worker and assets explicitly without copying deployment-only configuration.
  const {
    account_id,
    compatibility_date,
    compatibility_flags,
    rules,
    d1_databases,
    kv_namespaces,
    analytics_engine_datasets,
    analytics,
    ratelimits,
    version_metadata,
    vars,
    assets,
  } = built;
  return {
    name,
    ...(account_id ? { account_id } : {}),
    main: paths.main,
    compatibility_date,
    compatibility_flags,
    rules,
    no_bundle: true,
    routes: expectedRoutes,
    workers_dev: false,
    preview_urls: false,
    vars: { ...vars, ENVIRONMENT: "prod" },
    assets: { ...assets, directory: paths.assets },
    d1_databases,
    kv_namespaces,
    analytics_engine_datasets,
    analytics,
    ratelimits,
    version_metadata,
    durable_objects: { bindings: bindings(production).durableObjects },
    dev: { ip: "127.0.0.1", local_protocol: "http", upstream_protocol: "https", enable_containers: false },
  };
}

export function verifyPreviewScope(changedPaths) {
  const files = changedPaths.filter((file) => !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file));
  if (!files.includes("shared/bot-ua.ts") || files.some((file) => !BOT_DIFF.has(file)))
    blocked("installed Worker and candidate differ beyond the Bot UA runtime scope");
  return files;
}

function readInstalledArchive(identity, receiptRoot) {
  const directory = join(dirname(receiptRoot), "local-releases", identity.releaseId);
  const bytes = readFileSync(join(directory, "release.json"));
  const release = JSON.parse(bytes);
  const cloudflare = JSON.parse(readFileSync(join(directory, "cloudflare-release.json")));
  if (
    release.status !== "success" ||
    release.releaseId !== identity.releaseId ||
    release.sha !== identity.head ||
    !SHA.test(release.tree ?? "") ||
    cloudflare.deployment_id !== identity.deploymentId ||
    cloudflare.version_id !== identity.versionId ||
    cloudflare.version_tag !== identity.versionTag ||
    cloudflare.version_message !== identity.versionMessage ||
    !["deployment_id", "version_id", "version_tag", "version_message"].every((key) => release[key] === cloudflare[key])
  )
    blocked("installed Worker does not match its local release archive");
  return { tree: release.tree, archiveSha256: digest(bytes) };
}

export function verifyArchivedPreview(preview, head, receiptRoot, git) {
  const { installed, resources, changedPaths } = preview;
  const config = parseConfig(git(["show", `${head}:wrangler.jsonc`]));
  if (
    !isDeepStrictEqual(readInstalledArchive(installed, receiptRoot), {
      tree: installed.tree,
      archiveSha256: installed.archiveSha256,
    }) ||
    String(git(["rev-parse", `${installed.head}^{tree}`])).trim() !== installed.tree ||
    !isDeepStrictEqual(
      verifyPreviewScope(
        String(git(["diff", "--name-only", "--no-renames", "-z", installed.head, head, "--", ...RUNTIME_PATHS]))
          .split("\0")
          .filter(Boolean),
      ),
      changedPaths,
    ) ||
    !isDeepStrictEqual(bindings(config), resources) ||
    installed.migrationTag !== config.migrations?.at(-1)?.tag ||
    !verifyInstalledResources(installed.bindings, resources)
  )
    blocked("preview resource or installed source provenance changed");
}

export function previewHealthMatches(body, schema) {
  return (
    healthyRelease(body) &&
    SCHEMA.test(schema ?? "") &&
    body.db === schema &&
    body.cloudflareVersion?.id === "" &&
    body.cloudflareVersion?.tag === "" &&
    body.cloudflareVersion?.timestamp === "0001-01-01T00:00:00Z"
  );
}

function validBotReadback(check) {
  const entityId = /^[1-9]\d{0,14}$/;
  const { campaignId, observations } = check ?? {};
  const expectedBot = [false, true, false, false];
  if (typeof campaignId !== "string" || !entityId.test(campaignId) || observations?.length !== expectedBot.length)
    return false;
  if (!Array.isArray(observations)) return false;
  const controlFlowId = observations[0]?.flowId;
  const botFlowId = observations[1]?.flowId;
  if (controlFlowId === botFlowId) return false;
  const clickIds = new Set();
  for (const [index, row] of observations.entries()) {
    const isBot = expectedBot[index];
    if (
      typeof row?.clickId !== "string" ||
      !UUID.test(row.clickId.toLowerCase()) ||
      typeof row.flowId !== "string" ||
      !entityId.test(row.flowId) ||
      row.flowId !== (isBot ? botFlowId : controlFlowId) ||
      row.isBot !== isBot ||
      row.listUa !== isBot
    )
      return false;
    clickIds.add(row.clickId.toLowerCase());
  }
  return clickIds.size === expectedBot.length;
}

export function validPreviewEvidence(preview, stage) {
  const { installed, resources } = preview ?? {};
  const checks = stage.business?.checks;
  if (!preview || !installed || !resources || !Array.isArray(checks) || checks.some((check) => check?.status !== 0))
    return false;
  const provenance = parseReleaseProvenance(installed.versionTag, installed.versionMessage);
  const expectedChecks = checks.map(({ name }) => name);
  const modeCheck = checks.find(({ name }) => name === "candidate-remote-preview");
  const readback = checks.find(({ name }) => name === "analytics-engine-bot-and-flow-readback");
  return Boolean(
    preview.version === 1 &&
    PREVIEW_NAME.test(preview.workerName ?? "") &&
    preview.host === HOST &&
    preview.transport === "wrangler-edge-preview" &&
    preview.environment === "prod" &&
    preview.noBundle === true &&
    preview.sourceHead === stage.head &&
    preview.sourceTree === stage.tree &&
    preview.artifactSha256 === stage.build?.artifactSha256 &&
    HASH.test(preview.uploadConfigSha256 ?? "") &&
    HASH.test(preview.moduleSha256 ?? "") &&
    SCHEMA.test(preview.schema ?? "") &&
    isDeepStrictEqual(
      resources.durableObjects,
      INSTALLED_DOS.map((item) => ({ ...item, script_name: WORKER })),
    ) &&
    verifyInstalledResources(installed.bindings, resources) &&
    /^v[1-9][0-9]*-[a-z0-9-]+$/.test(installed.migrationTag ?? "") &&
    UUID.test(installed.deploymentId ?? "") &&
    UUID.test(installed.versionId ?? "") &&
    UUID.test(installed.releaseId ?? "") &&
    SHA.test(installed.head ?? "") &&
    SHA.test(installed.tree ?? "") &&
    HASH.test(installed.archiveSha256 ?? "") &&
    provenance?.source === "local" &&
    provenance.sha === installed.head &&
    provenance.releaseId === installed.releaseId &&
    Array.isArray(preview.changedPaths) &&
    preview.changedPaths.includes("shared/bot-ua.ts") &&
    preview.changedPaths.every((file) => BOT_DIFF.has(file)) &&
    stage.check?.path === BOT_PREVIEW_CHECK &&
    preview.uploadConfigSha256 === modeCheck?.configurationSha256 &&
    preview.schema === modeCheck?.schema &&
    expectedChecks.length === BOT_CHECKS.length + 1 &&
    BOT_CHECKS.every((name) => expectedChecks.includes(name)) &&
    validBotReadback(readback),
  );
}

export function previewArchiveMatches(stage, bytes) {
  try {
    return (
      HASH.test(stage.previewSha256 ?? "") &&
      digest(bytes) === stage.previewSha256 &&
      validPreviewEvidence(JSON.parse(bytes), stage)
    );
  } catch {
    return false;
  }
}

export function verifyPreviewReleaseArchive(stage, archive, receiptRoot, git) {
  if (
    typeof archive?.business !== "string" ||
    typeof archive?.preview !== "string" ||
    !previewArchiveMatches(stage, Buffer.from(archive.preview)) ||
    digest(archive.business) !== stage.business.evidenceSha256
  )
    blocked("preview business or runtime archive is missing or changed");
  const business = JSON.parse(archive.business);
  const businessKeys = ["base", "environment", "sourceTree", "remoteBindings", "mocked", "checks"];
  if (
    businessKeys.some((key) => !isDeepStrictEqual(business[key], stage.business[key])) ||
    digest(git(["show", `${stage.head}:${BOT_PREVIEW_CHECK}`])) !== stage.check.sha256
  )
    blocked("preview business script or results differ from the stage record");
  verifyArchivedPreview(JSON.parse(archive.preview), stage.head, receiptRoot, git);
}

function resourceProjection(version) {
  const { bindings: bound, script_runtime: runtime } = nonsecretResources(version);
  const selected = [];
  for (const binding of bound) {
    const { name, type } = binding;
    if (type === "d1") selected.push({ name, type, database_id: binding.database_id });
    if (type === "kv_namespace") selected.push({ name, type, namespace_id: binding.namespace_id });
    if (type === "analytics_engine") selected.push({ name, type, dataset: binding.dataset });
    if (type === "analytics") selected.push({ name, type });
    if (type === "durable_object_namespace")
      selected.push({ name, type, class_name: binding.class_name, namespace_id: binding.namespace_id });
  }
  return { migrationTag: runtime.migration_tag, bindings: selected };
}

export function verifyInstalledResources(installed, resources) {
  if (
    !Array.isArray(installed) ||
    !Array.isArray(resources.d1) ||
    !Array.isArray(resources.kv) ||
    !Array.isArray(resources.ae) ||
    resources.analyticsSql !== "ANALYTICS_SQL"
  )
    return false;
  const byName = new Map(installed.map((item) => [item?.name, item]));
  const expected = [
    ...resources.d1.map(({ binding, database_id }) => ({ name: binding, type: "d1", database_id })),
    ...resources.kv.map(({ binding, id }) => ({ name: binding, type: "kv_namespace", namespace_id: id })),
    ...resources.ae.map(({ binding, dataset }) => ({ name: binding, type: "analytics_engine", dataset })),
    { name: resources.analyticsSql, type: "analytics" },
    ...INSTALLED_DOS.map(({ name, class_name }) => ({ name, class_name, type: "durable_object_namespace" })),
  ];
  return (
    expected.length === installed.length &&
    byName.size === installed.length &&
    expected.every((item) => {
      const actual = byName.get(item.name);
      if (item.type !== "durable_object_namespace") return isDeepStrictEqual(actual, item);
      return (
        /^[a-f0-9]{32}$/i.test(actual?.namespace_id ?? "") &&
        isDeepStrictEqual(actual, { ...item, namespace_id: actual.namespace_id })
      );
    })
  );
}

async function installedIdentity(root, receiptRoot) {
  const run = (args) =>
    readonlyCommand(args, async (approved) => {
      const r = spawnSync(process.execPath, [wrangler(root), ...approved], {
        cwd: root,
        env: runtimeEnv(),
        encoding: "utf8",
        timeout: 30_000,
        maxBuffer: 512 * 1024,
        windowsHide: true,
      });
      if (r.error || r.signal || r.status !== 0) throw snapshotCommandError(r);
      return JSON.parse(r.stdout);
    });
  const deployment = activeDeployment(await run(["deployments", "status", "--name", WORKER, "--json"]));
  const versionId = deployment.versions[0].version_id;
  const version = await run(["versions", "view", versionId, "--name", WORKER, "--json"]);
  const versionTag = version.annotations?.["workers/tag"],
    versionMessage = version.annotations?.["workers/message"];
  const provenance = parseReleaseProvenance(versionTag, versionMessage);
  if (version.id !== versionId || provenance?.source !== "local") blocked("installed Worker provenance unavailable");
  const identity = {
    deploymentId: deployment.id,
    versionId,
    versionTag,
    versionMessage,
    head: provenance.sha,
    releaseId: provenance.releaseId,
  };
  return { ...identity, ...readInstalledArchive(identity, receiptRoot), ...resourceProjection(version) };
}

export async function readPreviewHealth(url) {
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await fetch(url, {
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
        ...(attempt ? { headers: { connection: "close" } } : {}),
      });
      if (!result.ok) blocked("preview health request failed");
      return await result.json();
    } catch (error) {
      if (attempt || !["ECONNRESET", "UND_ERR_SOCKET"].includes(error.cause?.code)) throw error;
      // Health is read-only. Reconnect once; response and deployment checks still fail closed.
      await delay(250);
    }
  }
}

function requireFreePort(port) {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", () => reject(new Error("Stage blocked: preview loopback port is unavailable")));
    server.listen({ host: "127.0.0.1", port, exclusive: true }, () => server.close(resolve));
  });
}

async function stopPreview(child, exited) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      timeout: 5000,
      windowsHide: true,
    });
  } else {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      /* already exited */
    }
  }
  await Promise.race([exited, delay(3000)]);
  if (child.exitCode === null && child.signalCode === null) blocked("preview process did not stop");
}

export async function runBotRemotePreview({ root, receiptRoot, git, base, source, artifactSha256, runCheck }) {
  const origin = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(base);
  if (!origin || Number(origin[1]) > 65535) blocked("preview requires an explicit 127.0.0.1 port");
  const port = Number(origin[1]);
  const installed = await installedIdentity(root, receiptRoot);
  const live = await readPreviewHealth(`https://${HOST}/api/health`);
  if (
    !healthyRelease(live, { versionId: installed.versionId, versionTag: installed.versionTag }) ||
    !SCHEMA.test(live.db)
  )
    blocked("installed health and deployment identity differ");
  const production = parseConfig(git(["show", `${source.head}:wrangler.jsonc`]));
  const resources = bindings(production);
  const changedPaths = verifyPreviewScope(
    String(git(["diff", "--name-only", "--no-renames", "-z", installed.head, source.head, "--", ...RUNTIME_PATHS]))
      .split("\0")
      .filter(Boolean),
  );
  verifyArchivedPreview({ installed, resources, changedPaths }, source.head, receiptRoot, git);
  const workerName = `${WORKER}-ua-preview-${randomBytes(8).toString("hex")}`;
  const main = resolve(root, MAIN),
    assets = resolve(root, ASSETS);
  if (realpathSync(main) !== main || realpathSync(assets) !== assets) blocked("preview artifact paths changed");
  const built = JSON.parse(readFileSync(join(root, BUILD_CONFIG)));
  const config = buildPreviewConfig(production, built, workerName, { main, assets });
  const bytes = JSON.stringify(config, null, 2) + "\n";
  const uploadConfigSha256 = digest(bytes),
    moduleSha256 = digest(readFileSync(main));
  await requireFreePort(port);
  const parent = realpathSync(tmpdir());
  const directory = mkdtempSync(join(parent, "track-bot-preview-"));
  let result;
  try {
    const configPath = join(directory, "wrangler.json");
    writeFileSync(configPath, bytes, { flag: "wx" });
    writeFileSync(join(directory, ".dev.vars"), readFileSync(join(dirname(main), ".dev.vars")), {
      flag: "wx",
      mode: 0o600,
    });
    const child = spawn(
      process.execPath,
      [
        wrangler(root),
        "dev",
        "--remote",
        "--host",
        HOST,
        "--ip",
        "127.0.0.1",
        "--port",
        String(port),
        "--config",
        configPath,
        "--show-interactive-dev-session=false",
      ],
      {
        cwd: directory,
        env: runtimeEnv(),
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        windowsHide: true,
        detached: process.platform !== "win32",
      },
    );
    let failureCategory = "startup";
    const classify = (chunk) => {
      const text = String(chunk);
      if (/\b(?:401|403)\b|authentication error/i.test(text)) failureCategory = "authentication";
      else if (/EADDRINUSE|address already in use/i.test(text)) failureCategory = "port occupied";
      else if (/ETIMEDOUT|timeout/i.test(text)) failureCategory = "network timeout";
      else if (/preview token|preview session/i.test(text)) failureCategory = "preview session";
    };
    child.stdout.on("data", classify);
    child.stderr.on("data", classify);
    let stopped = false;
    const exited = new Promise((resolve) => {
      const stop = () => {
        stopped = true;
        resolve();
      };
      child.once("error", stop);
      child.once("exit", stop);
    });
    try {
      await waitForOwnedPreview(child, port);
      let ready = false;
      const deadline = Date.now() + 70_000;
      while (!stopped && Date.now() < deadline) {
        try {
          ready = previewHealthMatches(await readPreviewHealth(`${base}/api/health`), live.db);
        } catch {
          /* the managed preview may still be starting */
        }
        if (ready) break;
        await delay(600);
      }
      if (!ready || stopped) blocked(`candidate preview with native D1 did not become healthy (${failureCategory})`);
      result = await runCheck({ configurationSha256: uploadConfigSha256, schema: live.db });
      if (
        stopped ||
        !previewHealthMatches(await readPreviewHealth(`${base}/api/health`), live.db) ||
        digest(readFileSync(configPath)) !== uploadConfigSha256 ||
        digest(readFileSync(main)) !== moduleSha256
      )
        blocked("candidate preview changed during business verification");
    } finally {
      await stopPreview(child, exited);
    }
  } finally {
    if (dirname(directory) === parent)
      rmSync(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
  if (!isDeepStrictEqual(installed, await installedIdentity(root, receiptRoot)))
    blocked("installed Durable Objects deployment changed during verification");
  return {
    businessBytes: result,
    previewBytes: Buffer.from(
      JSON.stringify(
        {
          version: 1,
          workerName,
          host: HOST,
          transport: "wrangler-edge-preview",
          environment: "prod",
          noBundle: true,
          sourceHead: source.head,
          sourceTree: source.tree,
          artifactSha256,
          uploadConfigSha256,
          moduleSha256,
          schema: live.db,
          resources,
          installed,
          changedPaths,
        },
        null,
        2,
      ) + "\n",
    ),
  };
}
