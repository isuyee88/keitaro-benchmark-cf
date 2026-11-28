#!/usr/bin/env node
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { localReceiptRoot, validLocalStage } from "./local-release-evidence.mjs";
import { validReceipt } from "./preflight-evidence.mjs";
import { fixtureInputs, fixtureIdentity } from "./local-fixture.mjs";
import { executeFixtureStage } from "./fixture-stage.mjs";
import { verifyFixtureGitInputs, verifyRemoteGitScope } from "./fixture-stage-evidence.mjs";

import {
  BOT_PREVIEW_CHECK,
  BOT_PREVIEW_MODE,
  previewArchiveMatches,
  runBotRemotePreview,
} from "./remote-preview-stage.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const HASH = /^[0-9a-f]{64}$/;
const digest = (value) => createHash("sha256").update(value).digest("hex");
const blocked = (reason) => {
  throw new Error("Stage blocked: " + reason);
};
const BUSINESS_FIELDS = ["base", "environment", "sourceTree", "remoteBindings", "mocked", "checks"];
const businessFields = (record) => Object.fromEntries(BUSINESS_FIELDS.map((key) => [key, record?.[key]]));
function origin(value) {
  try {
    const url = new URL(value);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/"
    )
      throw Error();
    return url.origin;
  } catch {
    throw new Error("A loopback development origin without credentials or query is required.");
  }
}

export function parseStageArguments(argv) {
  if (!Array.isArray(argv) || ![4, 6, 8].includes(argv.length))
    throw new Error("Usage: stage-verify.mjs --base <loopback-origin> --check <script.mjs>");
  const values = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (
      !["--base", "--check", "--mode", "--contract"].includes(argv[i]) ||
      Object.hasOwn(values, argv[i]) ||
      !argv[i + 1] ||
      argv[i + 1].startsWith("--")
    )
      throw new Error("Usage: stage-verify.mjs --base <loopback-origin> --check <script.mjs>");
    values[argv[i]] = argv[i + 1];
  }
  if (!/\.(?:mjs|cjs|js)$/i.test(values["--check"] ?? ""))
    throw new Error("An explicit Node check script is required.");
  if (argv.length === 6 && values["--mode"] === BOT_PREVIEW_MODE && !values["--contract"])
    return { base: origin(values["--base"]), check: values["--check"], mode: BOT_PREVIEW_MODE };
  if (argv.length === 8) {
    if (values["--mode"] !== "local-fixture+remote-contract" || !values["--contract"])
      throw Error("Usage: stage fixture mode requires --contract");
    return {
      base: origin(values["--base"]),
      check: values["--check"],
      mode: values["--mode"],
      contract: values["--contract"],
    };
  }
  if (values["--mode"] || values["--contract"]) throw Error("Usage: incomplete fixture arguments");
  return { base: origin(values["--base"]), check: values["--check"] };
}

function sameSource(before, after) {
  return after?.clean === true && before.head === after.head && before.tree === after.tree;
}
function readBusiness(bytes) {
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    blocked("business script did not produce a valid JSON evidence record");
  }
}
function recordMatches(stage, bytes) {
  try {
    return (
      digest(bytes) === stage.business.evidenceSha256 &&
      JSON.stringify(businessFields(readBusiness(bytes))) === JSON.stringify(businessFields(stage.business))
    );
  } catch {
    return false;
  }
}

/** Runs only changed-stage work; unchanged receipts never manufacture more business traffic. */
export async function executeStageVerification({ base, check, mode, contract }, io) {
  base = origin(base);
  if (mode === "local-fixture+remote-contract") return executeFixtureStage({ base, check, contract }, io);
  if (typeof check !== "string" || !/\.(?:mjs|cjs|js)$/i.test(check))
    blocked("an explicit Node business check is required");
  const source = await io.inspect();
  if (source?.clean !== true || !validReceipt(await io.preflight(source?.head), source?.head, source?.tree))
    blocked("clean exact HEAD/tree with successful local preflight is required");
  const scriptHash = await io.checkHash(check);
  if (!HASH.test(scriptHash ?? "")) blocked("business script hash is unavailable");
  let scriptPath;
  try {
    scriptPath = await io.checkPath(check, source.head);
  } catch (error) {
    await io.invalidate(source.head);
    throw error;
  }
  const preview = mode === BOT_PREVIEW_MODE;
  if (preview && scriptPath !== BOT_PREVIEW_CHECK) blocked("remote preview requires the Bot UA business check");
  const cached = await io.cached(source.head);
  if (
    !preview &&
    // These checks consume selected external reports or sample manifests.
    // Re-run their read-only checks so changed inputs cannot hide behind a source-only cache.
    ![
      "ops/scripts/dev/reader-floor-stage.mjs",
      "ops/scripts/dev/workbench-stage.mjs",
      "ops/scripts/dev/conversion-history-stage.mjs",
      "ops/scripts/dev/mobile-search-stage.mjs",
    ].includes(scriptPath) &&
    cached?.stage?.version === 1 &&
    cached.stage.mode === "local-remote" &&
    validLocalStage(cached?.stage, source.head, source.tree) &&
    cached.stage.check?.sha256 === scriptHash &&
    cached.stage.check?.path === scriptPath &&
    cached.stage.business.base === base &&
    recordMatches(cached.stage, cached.businessBytes)
  ) {
    let currentArtifact;
    try {
      currentArtifact = await io.artifactHash();
    } catch {
      /* absent or stale dist requires a fresh build */
    }
    if (currentArtifact === cached.stage.build.artifactSha256) {
      if (!sameSource(source, await io.inspect()) || (await io.checkHash(check)) !== scriptHash)
        blocked("source or business script changed while reusing stage");
      return { head: source.head, tree: source.tree, reused: true, artifactSha256: currentArtifact };
    }
  }
  // Invalidate before any effect: failed checks must not leave an older success as the current certificate.
  await io.invalidate(source.head);
  await io.build();
  await io.bundle();
  const artifactSha256 = await io.artifactHash();
  if (!HASH.test(artifactSha256 ?? "")) blocked("built artifact hash is unavailable");
  if (!sameSource(source, await io.inspect())) blocked("source changed during build");
  const runCheck = (remotePreview) => io.runCheck({ base, check, head: source.head, tree: source.tree, remotePreview });
  const { businessBytes, previewBytes } = preview
    ? await io.runPreview({ base, source, artifactSha256, runCheck })
    : { businessBytes: await runCheck() };
  const record = readBusiness(businessBytes);
  const stage = {
    version: 1,
    mode: preview ? BOT_PREVIEW_MODE : "local-remote",
    ...(preview ? { previewSha256: digest(previewBytes) } : {}),
    head: source.head,
    tree: source.tree,
    build: { status: 0, artifactSha256 },
    bundle: { status: 0 },
    check: { path: scriptPath, sha256: scriptHash },
    business: { ...businessFields(record), evidenceSha256: digest(businessBytes) },
    recordedAt: io.now(),
  };
  if (
    record?.base !== base ||
    !validLocalStage(stage, source.head, source.tree) ||
    (preview && !previewArchiveMatches(stage, previewBytes))
  )
    blocked("business evidence must confirm the selected runtime, source and passing checks");
  if (
    !sameSource(source, await io.inspect()) ||
    (await io.checkHash(check)) !== scriptHash ||
    (await io.artifactHash()) !== artifactSha256
  )
    blocked("source, business script or built artifact changed during verification");
  await io.persist(source.head, { stage, businessBytes, previewBytes });
  return { head: source.head, tree: source.tree, reused: false, artifactSha256 };
}

export function createStageIo(
  root = ROOT,
  { invoke = spawnSync, receiptRoot = localReceiptRoot(root), artifactHash } = {},
) {
  // Hooks export repository selectors; all stage Git reads must resolve against root.
  const gitEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const command = (program, args, options = {}) => {
    const result = invoke(program, args, {
      cwd: root,
      encoding: "utf8",
      shell: false,
      windowsHide: true,
      timeout: 300_000,
      maxBuffer: 2 * 1024 * 1024,
      ...options,
      ...(program === "git" ? { env: gitEnv() } : {}),
    });
    if (result.error || result.signal || result.status !== 0)
      blocked("selected verification command failed; no stage was certified");
    return String(result.stdout ?? "").trim();
  };
  const path = (head, name) => join(receiptRoot, head, name);
  const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
  const nodeScript = (script, args = [], options = {}) => command(process.execPath, [script, ...args], options);
  const npmCli = join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
  const atomicJson = (head, name, value) => {
    mkdirSync(join(receiptRoot, head), { recursive: true });
    writeFileSync(path(head, name) + ".tmp", JSON.stringify(value, null, 2) + "\n");
    renameSync(path(head, name) + ".tmp", path(head, name));
  };
  const optionalJson = (file) => {
    try {
      return readJson(file);
    } catch {
      return null;
    }
  };
  // Git blobs are hash inputs. Never use command(), which trims display output.
  const gitObjects = (args) => {
    const r = invoke("git", args, {
      cwd: root,
      env: gitEnv(),
      encoding: "utf8",
      shell: false,
      windowsHide: true,
      timeout: 10_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    if (r.error || r.signal || r.status !== 0) blocked("fixture Git provenance unavailable");
    return r.stdout;
  };
  return {
    inspect: () => ({
      head: command("git", ["rev-parse", "HEAD"]),
      tree: command("git", ["rev-parse", "HEAD^{tree}"]),
      clean: !command("git", ["status", "--porcelain", "--untracked-files=normal"]),
    }),
    preflight: (head) => {
      try {
        return readJson(path(head, "preflight.json"));
      } catch {
        return null;
      }
    },
    checkHash: (check) => digest(readFileSync(resolve(root, check))),
    checkPath: (check, head) => {
      const selected = relative(root, resolve(root, check)).replaceAll("\\", "/");
      if (
        !selected ||
        isAbsolute(selected) ||
        selected.split("/").some((part) => !part || part === ".." || part === ".") ||
        selected.includes(":")
      )
        blocked("business script must be inside the repository");
      if (digest(gitObjects(["show", `${head}:${selected}`])) !== digest(readFileSync(resolve(root, check))))
        blocked("business script must match the selected Git tree");
      return selected;
    },
    fixtureIdentity: () => fixtureIdentity(fixtureInputs(root)),
    scope: (source) => {
      const baseHead = command("git", ["rev-parse", "origin/main"]);
      return {
        name: "development-tooling",
        baseHead,
        changedPaths: command("git", ["diff", "--name-only", baseHead, source.head, "--"])
          .split(/\r?\n/)
          .filter(Boolean),
      };
    },
    verifyInputs: (input) => verifyFixtureGitInputs(input, gitObjects),
    verifyRemoteScope: (remote, head) => verifyRemoteGitScope(remote, head, gitObjects),
    partial: (head) => ({
      build: optionalJson(path(head, "fixture-build.json")),
      local: optionalJson(path(head, "fixture-local.json")),
      businessBytes: existsSync(path(head, "fixture-business.json"))
        ? readFileSync(path(head, "fixture-business.json"))
        : null,
    }),
    saveBuild: (head, value) => atomicJson(head, "fixture-build.json", value),
    saveLocal: (head, value, bytes) => {
      mkdirSync(join(receiptRoot, head), { recursive: true });
      writeFileSync(path(head, "fixture-business.json"), bytes);
      atomicJson(head, "fixture-local.json", value);
    },
    failure: (head, value) => atomicJson(head, "stage-failure.json", value),
    cached: (head) => {
      try {
        return {
          stage: readJson(path(head, "stage.json")),
          businessBytes: readFileSync(path(head, "business.json")),
          remoteBytes: existsSync(path(head, "remote-contract.json"))
            ? readFileSync(path(head, "remote-contract.json"))
            : null,
        };
      } catch {
        return null;
      }
    },
    artifactHash:
      artifactHash ??
      (async () => {
        const { builtArtifactSha256 } = await import("./local-deploy.mjs");
        return builtArtifactSha256(root);
      }),
    invalidate: (head) => {
      if (existsSync(path(head, "stage.json"))) unlinkSync(path(head, "stage.json"));
    },
    build: () => nodeScript(npmCli, ["run", "build"]),
    bundle: () => nodeScript(npmCli, ["run", "check:bundle"]),
    runPreview: (input) => runBotRemotePreview({ ...input, root, receiptRoot, git: gitObjects }),
    runCheck: ({ base, check, head, tree, fixture, scope, remotePreview }) => {
      const temp = mkdtempSync(join(tmpdir(), "track-stage-check-"));
      const evidenceFile = join(temp, "business.json");
      try {
        nodeScript(resolve(root, check), [], {
          ...(resolve(root, check) === resolve(root, "ops/scripts/dev/shared-flow-stage.mjs")
            ? { timeout: 900_000 }
            : {}),
          env: {
            ...process.env,
            LOCAL_STAGE_BASE_URL: base,
            LOCAL_STAGE_HEAD: head,
            LOCAL_STAGE_TREE: tree,
            LOCAL_STAGE_EVIDENCE_FILE: evidenceFile,
            LOCAL_STAGE_REMOTE_PREVIEW: remotePreview ? JSON.stringify(remotePreview) : "",
            ...(fixture
              ? { LOCAL_STAGE_FIXTURE: JSON.stringify(fixture), LOCAL_STAGE_SCOPE: JSON.stringify(scope) }
              : {}),
          },
        });
        return readFileSync(evidenceFile);
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
    },
    runContract: ({ contract, fixture }) => {
      const temp = mkdtempSync(join(tmpdir(), "track-remote-contract-")),
        evidenceFile = join(temp, "remote.json");
      try {
        const r = invoke(process.execPath, [resolve(root, contract)], {
          cwd: root,
          encoding: "utf8",
          shell: false,
          windowsHide: true,
          timeout: 35_000,
          maxBuffer: 128 * 1024,
          env: {
            ...process.env,
            LOCAL_STAGE_EVIDENCE_FILE: evidenceFile,
            LOCAL_STAGE_SCHEMA_VERSION: fixture.schemaVersion,
          },
        });
        if (r.error || r.signal || ![0, 1].includes(r.status) || !existsSync(evidenceFile))
          throw Object.assign(new Error("Stage blocked: remote transport unavailable"), {
            category: "environment",
            code: "remote-process-unavailable",
          });
        const bytes = readFileSync(evidenceFile),
          record = JSON.parse(bytes);
        if (record.status !== r.status) blocked("remote process status disagrees with evidence");
        return bytes;
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
    },
    persist: (head, { stage, businessBytes, remoteBytes, previewBytes }) => {
      mkdirSync(join(receiptRoot, head), { recursive: true });
      const businessPath = path(head, "business.json"),
        stagePath = path(head, "stage.json");
      writeFileSync(businessPath + ".tmp", businessBytes);
      renameSync(businessPath + ".tmp", businessPath);
      if (remoteBytes) {
        writeFileSync(path(head, "remote-contract.json") + ".tmp", remoteBytes);
        renameSync(path(head, "remote-contract.json") + ".tmp", path(head, "remote-contract.json"));
      }
      if (previewBytes) {
        writeFileSync(path(head, "remote-preview.json") + ".tmp", previewBytes);
        renameSync(path(head, "remote-preview.json") + ".tmp", path(head, "remote-preview.json"));
      }
      writeFileSync(stagePath + ".tmp", JSON.stringify(stage, null, 2) + "\n");
      renameSync(stagePath + ".tmp", stagePath);
    },
    now: () => new Date().toISOString(),
  };
}

async function main() {
  const result = await executeStageVerification(parseStageArguments(process.argv.slice(2)), createStageIo());
  console.log(`[stage] ${result.reused ? "REUSED" : "PASS"} ${result.head}; selected evidence mode recorded`);
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  main().catch((error) => {
    console.error(
      `[stage] FAIL: ${/^(Stage blocked:|Usage:|A loopback|An explicit)/.test(error.message) ? error.message : "verification evidence unavailable; no stage certified"}`,
    );
    process.exitCode = 1;
  });
