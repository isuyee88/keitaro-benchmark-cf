import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import ts from "typescript";
import {
  assertNoSymlink,
  durableExclusive,
  durableJson,
  digest,
  readSafeBytes,
} from "./local-upload-confirmation-evidence.mjs";
import { JourneyFailure, runSharedFlowJourney } from "./shared-flow-stage-journey.mjs";

import {
  RUN,
  SHA,
  RECONCILIATION,
  RECONCILIATION_RAW,
  hasValidObservation,
  readObservation,
  verifyObservation,
} from "./shared-flow-stage-reconciliation.mjs";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const STEP = /^[a-z][a-z0-9-]{1,60}$/;

const SAFE_PHASES = new Set([
  "ui_route_fetch",
  "ui_route_redirect",
  "ui_route_fulfill",
  "ui_wait_response",
  "ui_action",
  "ui_request_scope",
  "ui_response_status",
  "ui_response_json",
  "ui_response_schema",
  "browser_setup",
  "browser_login_redirect",
  "browser_request_scope",
  "node_request_scope",
  "browser_close",
  "stage_source",
  "stage_bindings_changed",
  "stage_browser_close",
  "stage_server_close",
  "stage_journal_close",
  "stage_output_write",
]);
const DENIAL_CATEGORIES = new Set([
  "local_api_read",
  "local_document",
  "local_write",
  "local_resource",
  "local_redirect",
]);
const READBACK_KINDS = new Set(["conversion", "click"]);
const READBACK_PHASE = /^(click|conversion)_readback_(request|http|json|schema|mismatch|deadline|not_visible)$/;
const unsigned = (value) => Number.isSafeInteger(value) && value >= 0;
const safeReadback = ({ status, attempts, readbackElapsedMs, rowCount }) => ({
  ...(Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : {}),
  ...(unsigned(attempts) && attempts <= 36 ? { attempts } : {}),
  ...(unsigned(readbackElapsedMs) ? { readbackElapsedMs } : {}),
  ...(unsigned(rowCount) ? { rowCount } : {}),
});
class StageError extends Error {}
function requireStage(condition, code) {
  if (!condition) throw new StageError(code);
}

export function stageOptions(env) {
  const {
    LOCAL_STAGE_BASE_URL: base,
    LOCAL_STAGE_HEAD: head,
    LOCAL_STAGE_TREE: tree,
    LOCAL_STAGE_EVIDENCE_FILE: evidenceFile,
    B2B_STAGE_RUN_ID: runId,
    B2B_STAGE_CREDENTIAL_FILE: credentialsFile,
    LOCAL_STAGE_FIXTURE: fixture,
    LOCAL_STAGE_SCOPE: scope,
  } = env;
  requireStage(
    /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(base ?? "") &&
      Number(base.split(":").at(-1)) <= 65535 &&
      SHA.test(head ?? "") &&
      SHA.test(tree ?? "") &&
      RUN.test(runId ?? "") &&
      evidenceFile &&
      credentialsFile &&
      fixture === undefined &&
      scope === undefined,
    "stage_inputs",
  );
  return { base, head, tree, evidenceFile, runId, credentialsFile };
}

export function verifyBindings(config, remote) {
  requireStage(config.name && config.name === remote.name && remote.vars?.ENVIRONMENT === "prod", "stage_bindings");
  for (const [collection, key] of [
    ["d1_databases", "database_id"],
    ["kv_namespaces", "id"],
    ["analytics_engine_datasets", "dataset"],
  ]) {
    const expected = config[collection];
    const actual = remote[collection];
    requireStage(
      Array.isArray(expected) &&
        expected.length > 0 &&
        Array.isArray(actual) &&
        expected.length === actual.length &&
        new Set(expected.map((binding) => binding.binding)).size === expected.length &&
        expected.every(
          (entry) =>
            entry.binding &&
            entry[key] &&
            actual.filter(
              (binding) => binding.binding === entry.binding && binding[key] === entry[key] && binding.remote === true,
            ).length === 1,
        ),
      "stage_bindings",
    );
  }
}

function lockJournal(root, identity) {
  assertNoSymlink(dirname(root));
  if (!existsSync(root)) mkdirSync(root, { mode: 0o700 });
  assertNoSymlink(root);
  const lock = join(root, "run.lock");
  try {
    durableJson(lock, identity);
  } catch (error) {
    if (error.code === "EEXIST") throw new StageError("journal_locked");
    throw error;
  }
  let closed = false;
  const close = () => {
    if (closed) return;
    unlinkSync(lock);
    closed = true;
  };
  return close;
}

const defaultVerifyTree = (head) => git("rev-parse", `${head}^{tree}`);
export function reconcileCreateFlow(
  root,
  input,
  { verifyTree = defaultVerifyTree, now = () => new Date().toISOString() } = {},
) {
  requireStage(RUN.test(input.runId ?? ""), "reconciliation_inputs");
  const close = lockJournal(root, { runId: input.runId, action: "reconciliation" });
  try {
    const directory = join(root, input.runId);
    assertNoSymlink(directory);
    const names = readdirSync(directory);
    requireStage(!names.includes(RECONCILIATION), "reconciliation_exists");
    const record = verifyObservation(directory, { ...input, confirmedAt: now(), verifyTree });
    const rawPath = join(directory, RECONCILIATION_RAW);
    // A process may have stopped after publishing the raw bytes and before sealing them.
    if (names.includes(RECONCILIATION_RAW)) {
      requireStage(digest(readObservation(rawPath)) === record.evidenceSha256, "reconciliation_raw_changed");
    } else {
      durableExclusive(rawPath, input.bytes);
    }
    durableJson(join(directory, RECONCILIATION), record);
    return record;
  } catch (error) {
    if (error instanceof StageError) throw error;
    throw new StageError("reconciliation_invalid");
  } finally {
    close();
  }
}

// A run ID is consumed once. A valid reconciliation only lets a fresh run begin.
export function openJournal(root, identity, { verifyTree = defaultVerifyTree } = {}) {
  requireStage(RUN.test(identity.runId), "journal_identity");
  const releaseLock = lockJournal(root, identity);
  let closed = false;
  const close = () => {
    releaseLock();
    closed = true;
  };
  const directory = join(root, identity.runId);
  try {
    for (const name of readdirSync(root)) {
      if (!RUN.test(name)) continue;
      const prior = join(root, name);
      assertNoSymlink(prior);
      const files = new Set(readdirSync(prior));
      for (const file of files) {
        if (/\.(pending|done)\.json$/.test(file)) {
          requireStage(lstatSync(join(prior, file)).isFile(), "journal_unresolved");
        }
      }
      const pending = [...files].filter(
        (file) => file.endsWith(".pending.json") && !files.has(file.replace(/\.pending\.json$/, ".done.json")),
      );
      if (!pending.length && !files.has(RECONCILIATION) && !files.has(RECONCILIATION_RAW)) continue;
      let reconciled = false;
      if (pending.length === 1 && pending[0] === "create-flow-f.pending.json") {
        try {
          reconciled = hasValidObservation(prior, name, verifyTree);
        } catch {
          /* Missing or inconsistent evidence stays blocked. */
        }
      }
      requireStage(reconciled, "journal_unresolved");
    }
    requireStage(!existsSync(directory), "journal_used");
    mkdirSync(directory, { mode: 0o700 });
    durableJson(join(directory, "run.json"), { ...identity, startedAt: new Date().toISOString() });
  } catch (error) {
    close();
    throw error;
  }
  const browserDenied = new Map();
  const attributionReadback = new Map();
  const archiveFailure = (name, error, started, fallback) => {
    const readback = error instanceof JourneyFailure && READBACK_PHASE.test(error.message);
    const approved = readback || (error instanceof JourneyFailure && SAFE_PHASES.has(error.message));
    const status =
      approved && Number.isInteger(error.status) && error.status >= 100 && error.status <= 599
        ? error.status
        : undefined;
    try {
      durableJson(join(directory, `${name}.failure.json`), {
        phase: approved ? error.message : fallback,
        elapsedMs: Math.round(performance.now() - started),
        ...(status === undefined ? {} : { status }),
        ...(readback ? safeReadback(error) : {}),
        ...(name === "run" && browserDenied.size ? { browserDenied: Object.fromEntries(browserDenied) } : {}),
        ...(name === "run" && attributionReadback.size
          ? { attributionReadback: Object.fromEntries(attributionReadback) }
          : {}),
      });
    } catch {
      throw new StageError("journal_failure_write");
    }
  };
  return {
    recordBrowserDenial(category) {
      if (DENIAL_CATEGORIES.has(category)) browserDenied.set(category, (browserDenied.get(category) ?? 0) + 1);
    },
    recordReadback(kind, metrics) {
      if (READBACK_KINDS.has(kind)) attributionReadback.set(kind, safeReadback(metrics));
    },
    recordFailure(error, started) {
      archiveFailure("run", error, started, "stage_unavailable");
    },
    async effect(name, action, subject = {}) {
      requireStage(!closed && STEP.test(name), "journal_step");
      durableJson(join(directory, `${name}.pending.json`), { ...subject, startedAt: new Date().toISOString() });
      const started = performance.now();
      let summary;
      try {
        summary = await action();
      } catch (error) {
        archiveFailure(name, error, started, "effect_action");
        throw new StageError(`unresolved_${name}`);
      }
      try {
        durableJson(join(directory, `${name}.done.json`), summary);
      } catch (error) {
        archiveFailure(name, error, started, "journal_done_write");
        throw new StageError(`unresolved_${name}`);
      }
      return summary;
    },
    close,
  };
}

function git(...args) {
  return execFileSync("git", args, {
    cwd: ROOT,
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 10_000,
    windowsHide: true,
  }).trim();
}

export async function finishSharedFlowStage({ run, publish, closeBrowser, closeServer, closeJournal, recordFailure }) {
  let failure;
  try {
    await run();
  } catch (error) {
    failure = error ?? new JourneyFailure("stage_unavailable");
  }
  for (const [phase, close] of [
    ["stage_browser_close", closeBrowser],
    ["stage_server_close", closeServer],
    ["stage_journal_close", closeJournal],
  ]) {
    try {
      await close();
    } catch {
      failure ??= new JourneyFailure(phase);
    }
  }
  if (!failure) {
    try {
      await publish();
    } catch {
      failure = new JourneyFailure("stage_output_write");
    }
  }
  if (failure) {
    recordFailure(failure);
    throw failure;
  }
}

async function main() {
  const { head, tree, base, runId, evidenceFile, credentialsFile } = stageOptions(process.env);
  const checkSource = () =>
    requireStage(
      git("rev-parse", "HEAD") === head && git("rev-parse", "HEAD^{tree}") === tree && !git("status", "--porcelain"),
      "stage_source",
    );
  checkSource();
  requireStage(!existsSync(evidenceFile), "stage_output");
  const {
    ADMIN_USERNAME: username,
    ADMIN_PASSWORD: password,
    POSTBACK_KEY: postbackKey,
  } = parseEnv(readSafeBytes(credentialsFile).toString("utf8"));
  requireStage(username && password && postbackKey, "stage_credentials");
  const configPath = join(ROOT, "wrangler.jsonc");
  const config = ts.parseConfigFileTextToJson(configPath, readSafeBytes(configPath).toString("utf8"));
  requireStage(!config.error, "stage_bindings");
  const { createServer } = await import("vite");
  const { chromium } = await import("playwright");
  const configRemotePath = join(ROOT, ".wrangler.dev-remote.jsonc");
  let server, browser, journal, report;
  const started = performance.now();
  await finishSharedFlowStage({
    async run() {
      server = await createServer({
        root: ROOT,
        configFile: join(ROOT, "vite.config.ts"),
        mode: "remote",
        logLevel: "silent",
        server: { host: "127.0.0.1", port: Number(base.split(":").at(-1)), strictPort: true, ws: false, watch: null },
        plugins: [
          {
            name: "shared-flow-stage-cleanup",
            enforce: "pre",
            configureServer: {
              order: "pre",
              handler(instance) {
                server = instance;
              },
            },
          },
        ],
      });
      await server.listen();
      const remoteBytes = readSafeBytes(configRemotePath);
      verifyBindings(config.config, JSON.parse(remoteBytes));
      const healthResponse = await fetch(`${base}/api/health`, {
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      });
      const health = await healthResponse.json();
      requireStage(
        healthResponse.status === 200 &&
          health.status === "ok" &&
          health.environment === "prod" &&
          /^\d+\.\d+\.\d+$/.test(health.db),
        "stage_remote_health",
      );
      browser = await chromium.launch({ headless: true });
      journal = openJournal(join(git("rev-parse", "--path-format=absolute", "--git-common-dir"), "shared-flow-stage"), {
        head,
        tree,
        base,
        runId,
      });
      const result = await runSharedFlowJourney({ base, runId, username, password, postbackKey, browser, journal });
      try {
        checkSource();
      } catch {
        throw new JourneyFailure("stage_source");
      }
      try {
        requireStage(digest(readSafeBytes(configRemotePath)) === digest(remoteBytes), "stage_bindings_changed");
      } catch {
        throw new JourneyFailure("stage_bindings_changed");
      }
      report = {
        base,
        environment: "remote",
        sourceTree: tree,
        remoteBindings: true,
        mocked: false,
        checks: [
          { name: "candidate-remote-bindings", status: 0, configurationSha256: digest(remoteBytes), schema: health.db },
          ...result,
        ],
      };
    },
    closeBrowser: () => browser?.close(),
    closeServer: () => server?.close(),
    closeJournal: () => journal?.close(),
    recordFailure: (error) => journal?.recordFailure(error, started),
    publish: () => durableJson(evidenceFile, report),
  });
  console.log(`[shared-flow-stage] PASS ${head}`);
}

export async function runSharedFlowStageCli(run = main) {
  try {
    await run();
    process.exit(0);
  } catch (error) {
    // Browser logs, headers, URL paths, and response bodies may carry credentials.
    const approved =
      error instanceof StageError ||
      (error instanceof JourneyFailure && (SAFE_PHASES.has(error.message) || READBACK_PHASE.test(error.message)));
    console.error(`[shared-flow-stage] FAIL ${approved ? error.message : "stage_unavailable"}`);
    process.exit(1);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await runSharedFlowStageCli(async () => {
    const argv = process.argv.slice(2);
    if (argv.length === 0) return main();
    const [mode, runId, evidenceFlag, evidencePath, shaFlag, sha, operatorFlag, confirmedBy] = argv;
    requireStage(
      argv.length === 8 &&
        mode === "--reconcile-create-flow" &&
        evidenceFlag === "--evidence" &&
        shaFlag === "--expected-evidence-sha256" &&
        operatorFlag === "--confirmed-by",
      "reconciliation_inputs",
    );
    let bytes;
    try {
      bytes = readObservation(evidencePath);
    } catch {
      throw new StageError("reconciliation_file");
    }
    const root = join(git("rev-parse", "--path-format=absolute", "--git-common-dir"), "shared-flow-stage");
    reconcileCreateFlow(root, { runId, bytes, expectedEvidenceSha256: sha, confirmedBy });
    console.log("[shared-flow-stage] reconciled committed Flow for a fresh sample");
  });
}
