import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import ts from "typescript";
import { ghApi, readMergedPull } from "../ci/release-evidence.mjs";
import { localReceiptRoot } from "./local-release-evidence.mjs";
import { localStatusPasses, validReceipt } from "./preflight-evidence.mjs";

export const QA_WORKER_NAME = "keitaro-landing-qa";
export const QA_HOST = "landing-qa.isuyee.com";
export const QA_CONFIG_PATH = "qa/landing-receiver/wrangler.jsonc";
export const QA_ARTIFACT_DIR = ".gstack/landing-qa-artifact";
export const QA_CHECK_PATH = "qa/landing-receiver/verify-local.mjs";
export const QA_CHECK_NAMES = Object.freeze(["workerd-sqlite", "browser-navigation"]);
export const QA_ARTIFACT_FILES = Object.freeze(["worker.js", "wrangler.json"]);
export const QA = Object.freeze({
  name: QA_WORKER_NAME,
  domain: QA_HOST,
  configPath: QA_CONFIG_PATH,
  artifactDir: QA_ARTIFACT_DIR,
  checkPath: QA_CHECK_PATH,
  checkNames: QA_CHECK_NAMES,
});

const SHA = /^[0-9a-f]{40}$/;
const HASH = /^[0-9a-f]{64}$/;
const REPO = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+$/;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const blocked = (reason) => {
  throw new Error("QA release blocked: " + reason);
};

/** Exact isolated QA surface; tracker resources and additional Wrangler options fail closed. */
export function validateQaConfig(config) {
  if (!config || typeof config !== "object" || Array.isArray(config)) blocked("invalid QA configuration");
  if (!["src/worker.ts", "worker.js"].includes(config.main)) blocked("unexpected QA main entry");
  const expected = {
    ...(Object.hasOwn(config, "$schema") ? { $schema: "../../node_modules/wrangler/config-schema.json" } : {}),
    name: QA_WORKER_NAME,
    main: config.main,
    compatibility_date: "2026-11-10",
    workers_dev: false,
    preview_urls: false,
    logpush: false,
    observability: {
      enabled: false,
      redact_query_string: true,
      logs: { enabled: false, invocation_logs: false },
      traces: { enabled: false },
      issues: { enabled: false },
    },
    limits: { cpu_ms: 50 },
    version_metadata: { binding: "CF_VERSION_METADATA" },
    routes: [{ pattern: QA_HOST, custom_domain: true }],
    secrets: { required: ["QA_ADMIN_TOKEN", "QA_RECEIVER_TOKEN"] },
    durable_objects: { bindings: [{ name: "QA_JOURNAL", class_name: "LandingQaJournal" }] },
    migrations: [{ tag: "landing-qa-v1", new_sqlite_classes: ["LandingQaJournal"] }],
  };
  if (!isDeepStrictEqual(config, expected)) blocked("configuration differs from the fixed isolated QA allowlist");
  return true;
}

function regularBytes(path, label) {
  let stat, bytes;
  try {
    stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isFile()) blocked(label + " is not a regular non-symlink file");
    bytes = readFileSync(path);
  } catch (error) {
    if (error.message?.startsWith("QA release blocked:")) throw error;
    blocked(label + " is unavailable");
  }
  return bytes;
}

function regularDirectory(path, label) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    blocked(label + " is unavailable");
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) blocked(label + " is not a non-symlink directory");
}

function validateWorkerExport(bytes) {
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    blocked("QA worker is not UTF-8 JavaScript");
  }
  if (!text.trim()) blocked("QA worker is empty");
  const ast = ts.createSourceFile("worker.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (ast.parseDiagnostics.length) blocked("QA worker contains invalid JavaScript");
  const localClasses = new Set();
  let journalLocal,
    defaultExport = false;
  for (const statement of ast.statements) {
    if (ts.isClassDeclaration(statement) && statement.name) {
      localClasses.add(statement.name.text);
      if (
        statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) &&
        statement.name.text === "LandingQaJournal"
      )
        journalLocal = statement.name.text;
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (
          ts.isIdentifier(declaration.name) &&
          declaration.initializer &&
          ts.isClassExpression(declaration.initializer)
        )
          localClasses.add(declaration.name.text);
      }
    }
    if (ts.isExportAssignment(statement) && !statement.isExportEquals) defaultExport = true;
    if (
      ts.isExportDeclaration(statement) &&
      !statement.moduleSpecifier &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    ) {
      for (const element of statement.exportClause.elements) {
        if (!element.isTypeOnly && element.name.text === "LandingQaJournal")
          journalLocal = element.propertyName?.text ?? element.name.text;
        if (!element.isTypeOnly && element.name.text === "default") defaultExport = true;
      }
    }
  }
  if (!journalLocal || !localClasses.has(journalLocal) || !defaultExport)
    blocked("QA worker must export its local LandingQaJournal class and default handler");
}

/** Fingerprint only the fixed two-file standalone upload directory, never an arbitrary Wrangler build. */
export function qaArtifactSha256(root = process.cwd()) {
  const workspace = resolve(root);
  regularDirectory(workspace, "QA workspace");
  regularDirectory(join(workspace, ".gstack"), "QA artifact parent");
  const artifact = resolve(workspace, QA_ARTIFACT_DIR);
  regularDirectory(artifact, "QA artifact directory");
  const names = readdirSync(artifact).sort();
  if (!isDeepStrictEqual(names, [...QA_ARTIFACT_FILES].sort()))
    blocked("QA artifact must contain exactly worker.js and wrangler.json");
  const files = QA_ARTIFACT_FILES.map((path) => {
    const bytes = regularBytes(join(artifact, path), "QA artifact " + path);
    if (path === "worker.js") validateWorkerExport(bytes);
    else {
      let config;
      try {
        config = JSON.parse(bytes.toString("utf8"));
      } catch {
        blocked("QA artifact configuration is not JSON");
      }
      validateQaConfig(config);
      if (config.main !== "worker.js") blocked("QA artifact main must be worker.js");
    }
    return { path, bytes: bytes.length, sha256: digest(bytes) };
  });
  return digest(JSON.stringify({ version: 1, kind: "landing-qa-artifact", files }));
}

export function qaReceiptRoot(root = process.cwd()) {
  return resolve(localReceiptRoot(root), "..", "local-qa-release-evidence");
}

export function qaToolchain(root = process.cwd()) {
  let installed;
  try {
    installed = JSON.parse(
      regularBytes(resolve(root, "node_modules/wrangler/package.json"), "installed Wrangler package"),
    );
  } catch (error) {
    if (error.message?.startsWith("QA release blocked:")) throw error;
    blocked("installed Wrangler version is unavailable");
  }
  if (installed?.name !== "wrangler" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(installed.version ?? ""))
    blocked("installed Wrangler package has no valid version");
  return { node: process.version, wrangler: installed.version };
}

/** This receipt proves two local workerd/browser checks, never remote tracker acceptance. */
export function validQaStage(stage, head, tree, expectedToolchain) {
  let toolchain;
  try {
    toolchain = expectedToolchain ?? qaToolchain();
  } catch {
    return false;
  }
  const checks = stage?.business?.checks;
  return Boolean(
    SHA.test(head ?? "") &&
    SHA.test(tree ?? "") &&
    stage?.version === 1 &&
    stage.kind === "landing-qa-local" &&
    stage.head === head &&
    stage.tree === tree &&
    isDeepStrictEqual(stage.toolchain, toolchain) &&
    stage.build?.status === 0 &&
    HASH.test(stage.build.artifactSha256 ?? "") &&
    stage.check?.path === QA_CHECK_PATH &&
    HASH.test(stage.check.sha256 ?? "") &&
    stage.business?.environment === "local-workerd" &&
    stage.business.kind === "landing-qa-local" &&
    stage.business.trackerChainTested === false &&
    stage.business.sourceTree === tree &&
    stage.business.remoteBindings === false &&
    stage.business.mocked === false &&
    HASH.test(stage.business.evidenceSha256 ?? "") &&
    Array.isArray(checks) &&
    checks.every(
      (check) =>
        typeof check?.name === "string" &&
        /^[A-Za-z0-9][A-Za-z0-9 _./:-]{0,127}$/.test(check.name) &&
        check.status === 0,
    ) &&
    new Set(checks.map((check) => check.name)).size === checks.length &&
    QA_CHECK_NAMES.every((name) => checks.some((check) => check.name === name)),
  );
}

function readArchive(head, tree, { root, receiptRoot, preflightRoot }) {
  let receipt, stage, business, businessBytes;
  try {
    receipt = JSON.parse(regularBytes(join(preflightRoot, head, "preflight.json"), "QA preflight receipt"));
    stage = JSON.parse(regularBytes(join(receiptRoot, head, "stage.json"), "QA stage receipt"));
    businessBytes = regularBytes(join(receiptRoot, head, "business.json"), "QA business evidence");
    business = JSON.parse(businessBytes);
  } catch (error) {
    if (error.message?.startsWith("QA release blocked:")) throw error;
    blocked("exact-head QA receipts are missing or invalid");
  }
  if (!validReceipt(receipt, head, tree)) blocked("local preflight does not match the QA PR head and tree");
  if (!validQaStage(stage, head, tree, qaToolchain(root)))
    blocked("QA stage must prove exact-head local workerd and browser checks with the current toolchain");
  if (digest(businessBytes) !== stage.business.evidenceSha256) blocked("QA business evidence bytes changed");
  for (const field of ["kind", "trackerChainTested", "environment", "sourceTree", "remoteBindings", "mocked", "checks"])
    if (!isDeepStrictEqual(business?.[field], stage.business[field]))
      blocked("QA business evidence fields differ from stage receipt");
  if (qaArtifactSha256(root) !== stage.build.artifactSha256)
    blocked("QA upload artifact differs from the accepted stage");
  if (digest(regularBytes(resolve(root, QA_CHECK_PATH), "QA local verifier")) !== stage.check.sha256)
    blocked("QA local verifier differs from the accepted stage");
  return { receipt, stage, business };
}

function optionsWithRoots({ api = ghApi, root = process.cwd(), receiptRoot, preflightRoot } = {}) {
  const workspace = resolve(root);
  return {
    api,
    root: workspace,
    receiptRoot: receiptRoot ?? qaReceiptRoot(workspace),
    preflightRoot: preflightRoot ?? localReceiptRoot(workspace),
  };
}

function headEvidence(repo, head, api) {
  if (!SHA.test(head ?? "")) blocked("invalid QA PR head");
  const prefix = `repos/${repo}/`;
  const pages = api(`${prefix}commits/${head}/status?per_page=100`, { paginate: true });
  if (
    !Array.isArray(pages) ||
    !pages.length ||
    pages.some((page) => page?.sha !== head || !Array.isArray(page.statuses))
  )
    blocked("invalid exact-head local status response");
  const local = { sha: head, statuses: pages.flatMap((page) => page.statuses) };
  if (!localStatusPasses(local, head)) blocked("one successful exact-head local/preflight status is required");
  const commit = api(`${prefix}git/commits/${head}`);
  if (commit?.sha !== head || !SHA.test(commit.tree?.sha ?? "")) blocked("QA PR head tree is unavailable");
  return { local, tree: commit.tree.sha };
}

export function readQaReleaseEvidence(repo, mergeSha, options = {}) {
  if (!REPO.test(repo ?? "") || !SHA.test(mergeSha ?? "")) throw new Error("Expected QA release SHA and repository.");
  const settings = optionsWithRoots(options),
    { api } = settings;
  const prefix = `repos/${repo}/`;
  if (api(prefix + "git/ref/heads/main")?.object?.sha !== mergeSha)
    blocked("QA release commit is not the current remote main");
  const pull = readMergedPull(repo, mergeSha, api);
  const head = pull.head.sha,
    evidence = headEvidence(repo, head, api);
  const merge = api(`${prefix}git/commits/${mergeSha}`);
  if (merge?.sha !== mergeSha || merge.tree?.sha !== evidence.tree)
    blocked("QA merge tree differs from the verified PR head");
  return {
    number: pull.number,
    mainSha: mergeSha,
    pr: { state: "MERGED", mergeCommit: { oid: mergeSha }, baseRefName: "main", headRefOid: head },
    local: evidence.local,
    trees: { head: evidence.tree, merge: merge.tree.sha },
    ...readArchive(head, evidence.tree, settings),
  };
}

/** Inspection only; an open PR proof is never accepted by readQaReleaseEvidence. */
export function readQaPrEvidence(repo, number, options = {}) {
  if (!REPO.test(repo ?? "") || !Number.isSafeInteger(number) || number <= 0)
    throw new Error("Expected QA repository and PR number.");
  const settings = optionsWithRoots(options),
    { api } = settings;
  const pull = api(`repos/${repo}/pulls/${number}`);
  if (
    pull?.number !== number ||
    pull.state !== "open" ||
    pull.merged !== false ||
    pull.merged_at !== null ||
    pull.base?.ref !== "main" ||
    pull.base.repo?.full_name !== repo ||
    !SHA.test(pull.head?.sha ?? "")
  )
    blocked("an open main QA PR with an exact head is required");
  const head = pull.head.sha,
    evidence = headEvidence(repo, head, api);
  return {
    number,
    pr: { state: "OPEN", baseRefName: "main", headRefOid: head },
    local: evidence.local,
    trees: { head: evidence.tree },
    ...readArchive(head, evidence.tree, settings),
  };
}
