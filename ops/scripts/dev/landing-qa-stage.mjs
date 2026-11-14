import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { validReceipt } from "./preflight-evidence.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const digest = (value) => createHash("sha256").update(value).digest("hex");
function existing(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}
function safeDirectory(base, path, create = false) {
  const suffix = relative(base, path);
  assert.ok(
    !isAbsolute(suffix) && suffix !== ".." && !suffix.startsWith(`..${sep}`),
    "QA output directory escapes its root",
  );
  let current = base;
  for (const part of ["", ...suffix.split(sep).filter(Boolean)]) {
    current = part ? join(current, part) : current;
    let stat = existing(current);
    if (!stat && create) {
      mkdirSync(current);
      stat = lstatSync(current);
    }
    assert.ok(
      !stat || (!stat.isSymbolicLink() && stat.isDirectory()),
      "QA output directory must be a real directory, never a link",
    );
  }
}
function safeFile(path, required = false) {
  const stat = existing(path);
  assert.ok(
    (!required && !stat) || (stat && !stat.isSymbolicLink() && stat.isFile()),
    "QA output must be a regular file, never a link",
  );
}

export function validQaBusiness(value, tree) {
  const checks = value?.checks;
  return Boolean(
    value?.kind === "landing-qa-local" &&
    value.environment === "local-workerd" &&
    value.remoteBindings === false &&
    value.mocked === false &&
    value.sourceTree === tree &&
    value.trackerChainTested === false &&
    Array.isArray(checks) &&
    ["workerd-sqlite", "browser-navigation"].every((name) =>
      checks.some((check) => check.name === name && check.status === 0),
    ) &&
    checks.every(
      (check) => typeof check.name === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(check.name) && check.status === 0,
    ) &&
    new Set(checks.map((check) => check.name)).size === checks.length,
  );
}

export async function executeQaStage(identity, io) {
  await io.assertSource();
  await io.assertPreflight();
  if (await io.reuse()) return { reused: true };
  const artifactSha256 = await io.build();
  const business = await io.verify();
  assert.ok(validQaBusiness(business, identity.tree), "QA local workerd/browser acceptance failed");
  await io.assertSource();
  await io.archive({ artifactSha256, business });
  return { reused: false, artifactSha256 };
}

export async function createQaStageIo(identity, { root = ROOT, invoke = spawnSync, env = process.env } = {}) {
  const { QA, validateQaConfig, qaArtifactSha256, validQaStage, qaToolchain } =
    await import("./landing-qa-evidence.mjs");
  const run = (command, args, options = {}) => {
    const result = invoke(command, args, {
      cwd: root,
      env,
      encoding: "utf8",
      windowsHide: true,
      shell: false,
      timeout: 180000,
      maxBuffer: 8 * 1024 * 1024,
      ...options,
    });
    if (result.error || result.signal || result.status !== 0)
      throw new Error("QA stage command failed; inspect retained local evidence");
    return String(result.stdout ?? "").trim();
  };
  const git = (args) => run("git", args);
  const common = resolve(root, git(["rev-parse", "--git-common-dir"]));
  const archive = join(common, "local-qa-release-evidence", identity.head);
  const evidence = join(root, ".gstack", "landing-qa-stage", identity.head, randomUUID());
  const artifact = join(root, QA.artifactDir);
  const script = join(root, QA.checkPath);
  const toolchain = qaToolchain(root);
  const scriptSha256 = digest(readFileSync(script));
  const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
  let businessBytes;
  const assertArtifactOutputs = () => {
    safeDirectory(root, artifact);
    if (existing(artifact))
      assert.ok(
        readdirSync(artifact).every((name) => ["worker.js", "wrangler.json"].includes(name)),
        "Unexpected QA artifact contents; preserve before rebuilding",
      );
    for (const name of ["worker.js", "wrangler.json"]) safeFile(join(artifact, name));
  };
  return {
    assertSource: async () => {
      assert.equal(
        git(["status", "--porcelain", "--untracked-files=normal"]),
        "",
        "QA stage requires clean committed source",
      );
      assert.equal(git(["rev-parse", "HEAD"]), identity.head);
      assert.equal(git(["rev-parse", "HEAD^{tree}"]), identity.tree);
      assert.equal(digest(readFileSync(script)), scriptSha256, "QA acceptance script changed during stage");
    },
    assertPreflight: async () =>
      assert.ok(
        validReceipt(
          readJson(join(common, "local-release-evidence", identity.head, "preflight.json")),
          identity.head,
          identity.tree,
        ),
        "QA stage requires actual exact-head preflight",
      ),
    reuse: async () => {
      try {
        const stage = readJson(join(archive, "stage.json"));
        const bytes = readFileSync(join(archive, "business.json"));
        assert.ok(validQaStage(stage, identity.head, identity.tree, toolchain));
        assert.deepEqual(stage.toolchain, toolchain);
        assert.equal(stage.check.sha256, scriptSha256);
        assert.equal(stage.build.artifactSha256, qaArtifactSha256(root));
        assert.equal(stage.business.evidenceSha256, digest(bytes));
        const business = JSON.parse(bytes.toString("utf8"));
        assert.ok(validQaBusiness(business, identity.tree));
        for (const key of ["environment", "sourceTree", "remoteBindings", "mocked", "checks"])
          assert.deepEqual(stage.business[key], business[key]);
        return true;
      } catch {
        return false;
      }
    },
    build: async () => {
      safeDirectory(root, evidence);
      assertArtifactOutputs();
      safeDirectory(root, evidence, true);
      const parsed = ts.parseConfigFileTextToJson(QA.configPath, readFileSync(join(root, QA.configPath), "utf8"));
      assert.equal(parsed.error, undefined, "Invalid QA JSONC configuration");
      const config = parsed.config;
      validateQaConfig(config);
      const output = join(evidence, "worker.js");
      const buildEnv = { ...env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false" };
      delete buildEnv.CLOUDFLARE_API_TOKEN;
      // --outfile serializes the HTTP multipart upload, not executable JavaScript.
      const result = invoke(
        process.execPath,
        [
          join(root, "node_modules/wrangler/bin/wrangler.js"),
          "deploy",
          "--dry-run",
          "--config",
          join(root, QA.configPath),
          "--outdir",
          evidence,
          "--upload-source-maps",
          "false",
        ],
        {
          cwd: root,
          env: buildEnv,
          encoding: "utf8",
          windowsHide: true,
          shell: false,
          timeout: 180000,
          maxBuffer: 8 * 1024 * 1024,
        },
      );
      safeDirectory(root, evidence);
      safeFile(join(evidence, "build.log"));
      writeFileSync(join(evidence, "build.log"), String(result.stdout ?? "") + "\n" + String(result.stderr ?? ""), {
        flag: "wx",
      });
      assert.ok(
        !result.error && !result.signal && result.status === 0,
        "QA build failed; inspect retained local evidence",
      );
      safeFile(output, true);
      assertArtifactOutputs();
      safeDirectory(root, artifact, true);
      const deployed = { ...config, main: "worker.js" };
      delete deployed.$schema;
      validateQaConfig(deployed);
      writeFileSync(join(artifact, "worker.js"), readFileSync(output));
      writeFileSync(join(artifact, "wrangler.json"), JSON.stringify(deployed, null, 2) + "\n");
      return qaArtifactSha256(root);
    },
    verify: async () => {
      safeDirectory(root, evidence);
      const file = join(evidence, "business.json");
      safeFile(file);
      safeFile(join(evidence, "verify.log"));
      const result = invoke(process.execPath, [script], {
        cwd: root,
        env: {
          ...env,
          QA_STAGE_EVIDENCE_FILE: file,
          QA_STAGE_TREE: identity.tree,
          QA_STAGE_ARTIFACT_CONFIG: join(artifact, "wrangler.json"),
        },
        encoding: "utf8",
        shell: false,
        windowsHide: true,
        timeout: 180000,
        maxBuffer: 8 * 1024 * 1024,
      });
      safeDirectory(root, evidence);
      safeFile(join(evidence, "verify.log"));
      writeFileSync(join(evidence, "verify.log"), String(result.stdout ?? "") + String(result.stderr ?? ""), {
        flag: "wx",
      });
      assert.ok(
        !result.error && !result.signal && result.status === 0,
        "QA real local acceptance failed; report retained",
      );
      safeFile(file, true);
      businessBytes = readFileSync(file);
      return JSON.parse(businessBytes.toString("utf8"));
    },
    archive: async ({ artifactSha256, business }) => {
      assert.equal(qaArtifactSha256(root), artifactSha256, "QA artifact changed during verification");
      assert.equal(digest(readFileSync(script)), scriptSha256);
      const stage = {
        version: 1,
        kind: "landing-qa-local",
        ...identity,
        toolchain,
        at: new Date().toISOString(),
        build: { status: 0, artifactSha256 },
        check: { path: QA.checkPath, sha256: scriptSha256 },
        business: { ...business, evidenceSha256: digest(businessBytes) },
      };
      assert.ok(validQaStage(stage, identity.head, identity.tree, toolchain));
      safeDirectory(common, archive);
      safeFile(join(archive, "business.json"));
      safeFile(join(archive, "stage.json"));
      safeDirectory(common, archive, true);
      // Source or environment changes invalidate reuse; the original attempt remains in .gstack.
      writeFileSync(join(archive, "business.json"), businessBytes);
      writeFileSync(join(archive, "stage.json"), JSON.stringify(stage, null, 2) + "\n");
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    assert.equal(process.argv.length, 2, "QA stage accepts no overrides");
    const git = (args) => {
      const r = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", windowsHide: true });
      assert.equal(r.status, 0);
      return r.stdout.trim();
    };
    const identity = { head: git(["rev-parse", "HEAD"]), tree: git(["rev-parse", "HEAD^{tree}"]) };
    const result = await executeQaStage(identity, await createQaStageIo(identity));
    console.log(
      `[landing-qa-stage] PASS ${result.reused ? "reused unchanged evidence" : "local workerd and browser verified"}; tracker chain remains separate`,
    );
  } catch {
    console.error("[landing-qa-stage] FAIL; no successful stage receipt created");
    process.exitCode = 1;
  }
}
