import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { LOCAL_CHECKS } from "./preflight-evidence.mjs";

const verify = await import("./stage-verify.mjs").catch(() => ({}));
const head = "a".repeat(40),
  tree = "b".repeat(40),
  artifact = "c".repeat(64),
  script = "d".repeat(64);
const base = "http://127.0.0.1:8810";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const business = () => ({
  base,
  environment: "remote",
  sourceTree: tree,
  remoteBindings: true,
  mocked: false,
  checks: [{ name: "signed-click-postback", status: 0 }],
});
function fixture(options = {}) {
  const calls = [];
  let saved = options.cached ?? null;
  let inspections = 0;
  let hashes = 0;
  const io = {
    inspect: () => {
      calls.push("inspect");
      inspections++;
      return options.inspect?.(inspections) ?? { head, tree, clean: true };
    },
    preflight: () =>
      options.preflight ?? { version: 1, head, tree, checks: LOCAL_CHECKS.map((name) => ({ name, status: 0 })) },
    checkHash: () => options.checkHash ?? script,
    checkPath: () => args.check,
    cached: () => saved,
    artifactHash: () => {
      hashes++;
      return options.artifactHash?.(hashes) ?? artifact;
    },
    invalidate: () => {
      calls.push("invalidate");
      saved = null;
    },
    build: async () => {
      calls.push("build");
      if (options.buildError) throw Error("build failed");
    },
    bundle: async () => {
      calls.push("bundle");
      if (options.bundleError) throw Error("bundle failed");
    },
    runCheck: async (args) => {
      calls.push("check");
      assert.equal(args.base, base);
      assert.equal(args.head, head);
      assert.equal(args.tree, tree);
      if (options.checkError) throw Error("check failed");
      return options.report ?? Buffer.from(JSON.stringify(business()));
    },
    persist: (sha, value) => {
      calls.push("persist");
      assert.equal(sha, head);
      saved = value;
    },
    now: () => "2026-11-13T00:00:00Z",
  };
  return { io, calls, saved: () => saved };
}
const args = { base, check: ".gstack/live-check.mjs" };

test("stage executes build and one real check before persisting exact source evidence", async () => {
  assert.equal(typeof verify.executeStageVerification, "function", "stage verification implementation required");
  const f = fixture();
  const result = await verify.executeStageVerification(args, f.io);
  assert.equal(result.reused, false);
  assert.equal(result.head, head);
  assert.deepEqual(
    f.calls.filter((c) => !["inspect"].includes(c)),
    ["invalidate", "build", "bundle", "check", "persist"],
  );
  const saved = f.saved();
  assert.equal(saved.stage.mode, "local-remote");
  assert.equal(saved.stage.build.artifactSha256, artifact);
  assert.equal(saved.stage.business.evidenceSha256, hash(saved.businessBytes));
  assert.equal(saved.stage.check.sha256, script);
  assert.equal(saved.stage.check.path, args.check);
});

test("valid exact stage is reused without rebuilding or reissuing real business traffic", async () => {
  assert.equal(typeof verify.executeStageVerification, "function");
  const first = fixture();
  await verify.executeStageVerification(args, first.io);
  const second = fixture({ cached: first.saved() });
  const result = await verify.executeStageVerification(args, second.io);
  assert.equal(result.reused, true);
  assert.deepEqual(second.calls, ["inspect", "inspect"]);
});

test("reader floor stage always rechecks selected report and installed artifact instead of reusing an opaque cache", async () => {
  const selected = { base, check: "ops/scripts/dev/reader-floor-stage.mjs" };
  const first = fixture();
  first.io.checkPath = () => selected.check;
  await verify.executeStageVerification(selected, first.io);
  const second = fixture({ cached: first.saved(), checkError: true });
  second.io.checkPath = () => selected.check;
  await assert.rejects(verify.executeStageVerification(selected, second.io), /check failed/);
  assert.equal(second.saved(), null);
  assert.ok(second.calls.includes("check"));
});

test("workbench stage rechecks external samples instead of reusing a source-only cache", async () => {
  const selected = { base, check: "ops/scripts/dev/workbench-stage.mjs" };
  const first = fixture();
  first.io.checkPath = () => selected.check;
  await verify.executeStageVerification(selected, first.io);
  const second = fixture({ cached: first.saved(), checkError: true });
  second.io.checkPath = () => selected.check;
  await assert.rejects(verify.executeStageVerification(selected, second.io), /check failed/);
  assert.equal(second.saved(), null);
  assert.ok(second.calls.includes("check"));
});

test("mobile search stage rechecks the selected Campaign instead of reusing a source-only cache", async () => {
  const selected = { base, check: "ops/scripts/dev/mobile-search-stage.mjs" };
  const first = fixture();
  first.io.checkPath = () => selected.check;
  await verify.executeStageVerification(selected, first.io);
  const second = fixture({ cached: first.saved(), checkError: true });
  second.io.checkPath = () => selected.check;
  await assert.rejects(verify.executeStageVerification(selected, second.io), /check failed/);
  assert.equal(second.saved(), null);
  assert.ok(second.calls.includes("check"));
});

test("conversion history stage executes the selected run instead of reusing a previous sample", async () => {
  const selected = { base, check: "ops/scripts/dev/conversion-history-stage.mjs" };
  const first = fixture();
  first.io.checkPath = () => selected.check;
  await verify.executeStageVerification(selected, first.io);
  const second = fixture({ cached: first.saved(), checkError: true });
  second.io.checkPath = () => selected.check;
  await assert.rejects(verify.executeStageVerification(selected, second.io), /check failed/);
  assert.equal(second.saved(), null);
  assert.ok(second.calls.includes("check"));
});

test("cache invalidates on script, artifact, base, source or business digest changes", async () => {
  assert.equal(typeof verify.executeStageVerification, "function");
  const original = fixture();
  await verify.executeStageVerification(args, original.io);
  const cached = original.saved();
  const cases = [
    { ...cached, stage: { ...cached.stage, check: { sha256: "f".repeat(64) } } },
    { ...cached, stage: { ...cached.stage, build: { status: 0, artifactSha256: "f".repeat(64) } } },
    { ...cached, stage: { ...cached.stage, business: { ...cached.stage.business, base: "http://localhost:8810" } } },
    { ...cached, stage: { ...cached.stage, tree: head } },
    { ...cached, businessBytes: Buffer.from("{}") },
  ];
  for (const value of cases) {
    const f = fixture({ cached: value });
    assert.equal((await verify.executeStageVerification(args, f.io)).reused, false);
    assert.equal(f.calls.filter((c) => c === "check").length, 1);
  }
});

test("dirty source or stale local preflight stops before builds and external business script", async () => {
  assert.equal(typeof verify.executeStageVerification, "function");
  for (const options of [
    { inspect: () => ({ head, tree, clean: false }) },
    { preflight: { version: 1, head, tree, checks: [] } },
  ]) {
    const f = fixture(options);
    await assert.rejects(verify.executeStageVerification(args, f.io), /Stage blocked/);
    assert.equal(f.calls.includes("build"), false);
    assert.equal(f.calls.includes("check"), false);
    assert.equal(f.saved(), null);
  }
});

test("failed build, bundle or business execution invalidates prior stage and never persists", async () => {
  assert.equal(typeof verify.executeStageVerification, "function");
  for (const options of [{ buildError: true }, { bundleError: true }, { checkError: true }]) {
    const f = fixture({ ...options, cached: { stage: {}, businessBytes: Buffer.from("{}") } });
    await assert.rejects(verify.executeStageVerification(args, f.io));
    assert.equal(f.saved(), null);
    assert.equal(f.calls.includes("persist"), false);
  }
});

test("mock, empty, wrong-source, wrong-base or invalid business records cannot create a stage", async () => {
  assert.equal(typeof verify.executeStageVerification, "function");
  for (const record of [
    { ...business(), mocked: true },
    { ...business(), sourceTree: head },
    { ...business(), checks: [] },
    { ...business(), base: "https://example.com" },
    { ...business(), checks: [{ name: "failed", status: 1 }] },
  ]) {
    const f = fixture({ report: Buffer.from(JSON.stringify(record)) });
    await assert.rejects(verify.executeStageVerification(args, f.io), /Stage blocked/);
    assert.equal(f.saved(), null);
  }
  const invalid = fixture({ report: Buffer.from("not JSON") });
  await assert.rejects(verify.executeStageVerification(args, invalid.io), /Stage blocked/);
  assert.equal(invalid.saved(), null);
});

test("source, artifact or external script changes while checks run cannot be certified", async () => {
  assert.equal(typeof verify.executeStageVerification, "function");
  const source = fixture({ inspect: (n) => ({ head: n > 1 ? tree : head, tree, clean: true }) });
  await assert.rejects(verify.executeStageVerification(args, source.io), /Stage blocked/);
  assert.equal(source.saved(), null);
  const artifactChanged = fixture({ artifactHash: (n) => (n > 1 ? "f".repeat(64) : artifact) });
  await assert.rejects(verify.executeStageVerification(args, artifactChanged.io), /Stage blocked/);
  assert.equal(artifactChanged.saved(), null);
});

test("argument parser requires explicit loopback base and a single selected Node check script", () => {
  assert.equal(typeof verify.parseStageArguments, "function");
  assert.deepEqual(verify.parseStageArguments(["--base", base, "--check", "probe.mjs"]), { base, check: "probe.mjs" });
  for (const argv of [
    [],
    ["--base", "https://example.com", "--check", "probe.mjs"],
    ["--base", base, "--check", "probe.mjs", "--force"],
    ["--base", base, "--check", "probe.mjs", "--check", "other.mjs"],
    ["--base", base, "--check", "--help"],
  ]) {
    assert.throws(() => verify.parseStageArguments(argv), /Usage|loopback|script/);
  }
});

test("filesystem adapter executes selected Node script with scoped evidence variables and archives real bytes", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "stage-io-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const receipts = join(root, "receipts");
  mkdirSync(join(receipts, head), { recursive: true });
  writeFileSync(
    join(receipts, head, "preflight.json"),
    JSON.stringify({ version: 1, head, tree, checks: LOCAL_CHECKS.map((name) => ({ name, status: 0 })) }),
  );
  const check = join(root, "live-check.mjs");
  writeFileSync(check, "// selected real check\n");
  const invoked = [];
  const invoke = (program, argv, options) => {
    invoked.push({ program, argv, options });
    assert.equal(options.shell, false);
    if (program === "git")
      return {
        status: 0,
        stdout:
          argv[0] === "show"
            ? "// selected real check\n"
            : argv[0] === "status"
              ? ""
              : argv[1] === "HEAD"
                ? head
                : tree,
      };
    assert.equal(program, process.execPath);
    if (argv[0] === check) {
      assert.equal(options.env.LOCAL_STAGE_BASE_URL, base);
      assert.equal(options.env.LOCAL_STAGE_HEAD, head);
      assert.equal(options.env.LOCAL_STAGE_TREE, tree);
      writeFileSync(options.env.LOCAL_STAGE_EVIDENCE_FILE, JSON.stringify(business()));
    }
    return { status: 0, stdout: "not echoed" };
  };
  const io = verify.createStageIo(root, { invoke, receiptRoot: receipts, artifactHash: () => artifact });
  assert.equal((await verify.executeStageVerification({ base, check }, io)).reused, false);
  const record = readFileSync(join(receipts, head, "business.json"));
  const stage = JSON.parse(readFileSync(join(receipts, head, "stage.json"), "utf8"));
  assert.equal(hash(record), stage.business.evidenceSha256);
  assert.equal(stage.check.sha256, hash(readFileSync(check)));
  assert.equal(stage.check.path, "live-check.mjs");
  assert.equal((await verify.executeStageVerification({ base, check }, io)).reused, true);
  assert.equal(invoked.filter((call) => call.argv[0] === check).length, 1);
  writeFileSync(check, "// changed check\n");
  const failed = verify.createStageIo(root, {
    receiptRoot: receipts,
    artifactHash: () => artifact,
    invoke: (program, argv, options) =>
      argv[0] === check ? { status: 1, stdout: "secret" } : invoke(program, argv, options),
  });
  await assert.rejects(verify.executeStageVerification({ base, check }, failed), /Stage blocked/);
  assert.equal(existsSync(join(receipts, head, "stage.json")), false);
});

test("stage script provenance rejects outside paths and bytes absent from the selected Git tree", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "stage-provenance-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "check.mjs"), "// working bytes\n");
  const io = verify.createStageIo(root, {
    receiptRoot: join(root, "receipts"),
    invoke: () => ({ status: 0, stdout: "// different Git bytes\n" }),
  });
  assert.throws(() => io.checkPath("../outside.mjs", head), /Stage blocked/);
  assert.throws(() => io.checkPath("check.mjs", head), /Stage blocked/);
});

test("CLI rejects malformed arguments without a build or business script execution", () => {
  const script = fileURLToPath(new URL("./stage-verify.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script, "--base", "https://example.com", "--check", "probe.mjs"], {
    encoding: "utf8",
    shell: false,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /loopback/);
  assert.doesNotMatch(result.stdout, /PASS|REUSED/);
});

test("only the fixed Shared Flow business check has a longer child process budget", (t) => {
  const root = mkdtempSync(join(tmpdir(), "stage-budget-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const budgets = [];
  const io = verify.createStageIo(root, {
    receiptRoot: join(root, "receipts"),
    invoke(_program, _argv, options) {
      budgets.push(options.timeout);
      if (options.env?.LOCAL_STAGE_EVIDENCE_FILE) writeFileSync(options.env.LOCAL_STAGE_EVIDENCE_FILE, "{}");
      return { status: 0 };
    },
  });
  io.build();
  io.bundle();
  io.runCheck({ base, check: "ops/scripts/dev/shared-flow-stage.mjs", head, tree });
  io.runCheck({ base, check: "other/shared-flow-stage.mjs", head, tree });
  assert.deepEqual(budgets, [300_000, 300_000, 900_000, 300_000]);
});
