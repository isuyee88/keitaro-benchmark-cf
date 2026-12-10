import test from "node:test";
import assert from "node:assert/strict";
import { validLocalStage, readLocalPrEvidence } from "./local-release-evidence.mjs";
import { executeStageVerification, createStageIo } from "./stage-verify.mjs";
import { LOCAL_CHECKS } from "./preflight-evidence.mjs";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { fixtureIdentity, fixtureInputs, digest, FIXTURE_TOOLING, FIXTURE_SQL } from "./local-fixture.mjs";
const evidence = await import("./fixture-stage-evidence.mjs").catch(() => ({}));

test("fixture stage must validate local and remote coverage independently and reject session/batch health substitutions", () => {
  assert.equal(typeof evidence.validFixtureStage, "function", "layered fixture evidence required");
  const s = evidence.exampleStageForTest;
  assert.equal(s, undefined, "production must not export fabricated certificates");
  assert.equal(
    validLocalStage(
      { version: 2, mode: "local-fixture+remote-contract", business: { remoteBindings: true } },
      "a".repeat(40),
      "b".repeat(40),
    ),
    false,
  );
  assert.equal(
    evidence.remoteCoveragePasses({ coverage: ["d1-schema-read", "admin-auth-boundary"] }, ["d1-batch-atomicity"]),
    false,
  );
  assert.equal(
    evidence.remoteCoveragePasses({ coverage: ["d1-schema-read", "admin-auth-boundary"] }, ["d1-session-consistency"]),
    false,
  );
  assert.equal(evidence.remoteCoveragePasses({ coverage: ["d1-schema-read"] }, ["d1-schema-read"]), true);
});

const head = "a".repeat(40),
  tree = "b".repeat(40),
  baseHead = "c".repeat(40),
  artifact = "d".repeat(64),
  script = "e".repeat(64);
const args = {
  base: "http://127.0.0.1:8811",
  check: "ops/scripts/dev/local-fixture-check.mjs",
  contract: "ops/scripts/dev/remote-contract.mjs",
  mode: "local-fixture+remote-contract",
};
function setup() {
  const state = {
    stage: null,
    partial: {},
    failures: [],
    calls: [],
    fixture: {
      schemaSha256: "1".repeat(64),
      fixtureSha256: "2".repeat(64),
      toolingSha256: "3".repeat(64),
      schemaVersion: "1.60.0",
    },
    scope: { name: "development-tooling", baseHead, changedPaths: ["ops/scripts/dev/stage-verify.mjs"] },
    script,
    artifact,
    networkFails: false,
  };
  const io = {
    inspect: () => ({ head, tree, clean: true }),
    preflight: () => ({ version: 1, head, tree, checks: LOCAL_CHECKS.map((name) => ({ name, status: 0 })) }),
    fixtureIdentity: () => state.fixture,
    scope: () => state.scope,
    checkHash: () => state.script,
    checkPath: (check) => check,
    verifyInputs: () => {},
    verifyRemoteScope: () => {},
    cached: () => state.stage,
    partial: () => state.partial,
    invalidate: () => {
      state.stage = null;
      state.calls.push("invalidate");
    },
    artifactHash: () => state.artifact,
    build: () => state.calls.push("build"),
    bundle: () => state.calls.push("bundle"),
    saveBuild: (_, build) => {
      state.partial = { ...state.partial, build };
    },
    saveLocal: (_, local, businessBytes) => {
      state.partial = { ...state.partial, local, businessBytes };
    },
    runCheck: () => {
      state.calls.push("local");
      return Buffer.from(
        JSON.stringify({
          base: args.base,
          environment: "local-fixture",
          sourceTree: tree,
          remoteBindings: false,
          mocked: false,
          certifiable: true,
          fixture: state.fixture,
          scope: state.scope,
          coverage: evidence.LOCAL_CAPABILITIES,
          checks: evidence.LOCAL_CAPABILITIES.map((name) => ({ name, status: 0 })),
        }),
      );
    },
    runContract: () => {
      state.calls.push("remote");
      return Buffer.from(
        JSON.stringify(
          state.networkFails
            ? { status: 1, failure: { category: "environment", code: "timeout" } }
            : {
                version: 1,
                status: 0,
                transport: "http-api",
                origin: "https://p.isuyee.com",
                readOnly: true,
                executesCandidate: false,
                coverage: evidence.REMOTE_CAPABILITIES,
                checks: evidence.REMOTE_CAPABILITIES.map((name) => ({ name, status: 0 })),
                deployed: {
                  id: "08cf8f61-8845-44d9-a1cc-1bb5e7bb0fbc",
                  tag: `gh-${baseHead}`,
                  schemaVersion: state.fixture.schemaVersion,
                },
                startedAt: "2026-11-27T03:00:00Z",
                finishedAt: "2026-11-27T03:00:01Z",
              },
        ),
      );
    },
    persist: (_, value) => {
      state.stage = value;
      state.calls.push("persist");
    },
    failure: (_, value) => state.failures.push(value),
    now: () => "2026-11-27T03:00:02Z",
  };
  return { state, io };
}
test("layered stage accepts real local fixture and different deployed code without remoteBindings forgery", async () => {
  const { state, io } = setup();
  await executeStageVerification(args, io);
  assert.equal(validLocalStage(state.stage.stage, head, tree), true);
  assert.equal(state.stage.stage.remote.deployed.tag, `gh-${baseHead}`);
  assert.equal(state.stage.stage.business.remoteBindings, false);
  const forged = structuredClone(state.stage.stage);
  forged.business.remoteBindings = true;
  assert.equal(validLocalStage(forged, head, tree), false);
  const backend = structuredClone(state.stage.stage);
  backend.scope.changedPaths = ["src/routes/admin.ts"];
  assert.equal(validLocalStage(backend, head, tree), false);
});
test("unchanged work reuses build and local journey but probes current remote identity", async () => {
  const { state, io } = setup();
  await executeStageVerification(args, io);
  state.calls = [];
  assert.equal((await executeStageVerification(args, io)).reused, true);
  assert.deepEqual(state.calls, ["invalidate", "remote", "persist"]);
});

test("legacy CLI cannot reuse a v2 certificate without its mandatory remote probe", async () => {
  const { state, io } = setup();
  await executeStageVerification(args, io);
  io.runCheck = () => {
    throw Error("legacy checker cannot certify fixture mode");
  };
  await assert.rejects(executeStageVerification({ base: args.base, check: args.check }, io), /legacy checker/);
  assert.equal(state.stage, null);
});

test("real stage adapter preserves Git blob bytes and ignores the invoking hook repository", (t) => {
  const root = mkdtempSync(join(tmpdir(), "fixture-git-bytes-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  const git = (args) =>
    execFileSync("git", args, {
      cwd: root,
      env,
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git(["init", "-q"]);
  git(["config", "user.name", "Fixture test"]);
  git(["config", "user.email", "fixture@example.invalid"]);
  git(["config", "core.hooksPath", ".no-hooks"]);
  git(["config", "core.autocrlf", "false"]);
  writeFileSync(
    join(root, "vite.config.ts"),
    execFileSync("git", ["show", "3eaad254fd6957fae919115dfabd561494315144:vite.config.ts"], { env }),
  );
  git(["add", "."]);
  git(["commit", "-qm", "baseline"]);
  const base = git(["rev-parse", "HEAD"]);
  writeFileSync(join(root, "vite.config.ts"), readFileSync("vite.config.ts"));
  git(["add", "."]);
  git(["commit", "-qm", "reviewed offline bootstrap"]);
  const head = git(["rev-parse", "HEAD"]);
  const hookEnv = {
    GIT_DIR: execFileSync("git", ["rev-parse", "--absolute-git-dir"], { env, encoding: "utf8" }).trim(),
    GIT_WORK_TREE: process.cwd(),
  };
  const previous = Object.fromEntries(Object.keys(hookEnv).map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, hookEnv);
  const io = createStageIo(root, { receiptRoot: join(root, ".git/local-release-evidence") });
  io.verifyRemoteScope({ deployed: { tag: `gh-${base}` } }, head);
  assert.deepEqual(io.inspect(), { head, tree: git(["rev-parse", "HEAD^{tree}"]), clean: true });
});

test("tooling scope constrains package contents and reviewed production Vite inputs in both ranges", async () => {
  const baselinePackage = JSON.parse(readFileSync("package.json", "utf8"));
  delete baselinePackage.scripts["fixture:local"];
  delete baselinePackage.scripts["contract:remote"];
  const candidatePackage = JSON.parse(readFileSync("package.json", "utf8"));
  const git = (argv) =>
    argv[0] === "show"
      ? argv[1].startsWith(baseHead + ":")
        ? JSON.stringify(baselinePackage)
        : JSON.stringify(candidatePackage)
      : argv[0] === "diff"
        ? "package.json"
        : "";
  evidence.verifyToolingContent(baseHead, head, ["package.json"], git);
  for (const mutate of [
    (p) => {
      p.dependencies.hono = "0.0.0";
    },
    (p) => {
      p.scripts.build = "node arbitrary-build.mjs";
    },
    (p) => {
      p.scripts["contract:remote"] = "curl https://example.com";
    },
  ]) {
    const altered = structuredClone(candidatePackage);
    mutate(altered);
    const changedGit = (a) => (a[0] === "show" && a[1] === `${head}:package.json` ? JSON.stringify(altered) : git(a));
    assert.throws(() => evidence.verifyToolingContent(baseHead, head, ["package.json"], changedGit), /package/);
    assert.throws(
      () => evidence.verifyRemoteGitScope({ deployed: { tag: `gh-${baseHead}` } }, head, changedGit),
      /package/,
    );
    assert.throws(
      () =>
        evidence.verifyFixtureGitInputs({ head, tree, scope: { baseHead, changedPaths: ["package.json"] } }, (a) =>
          a[0] === "rev-parse" ? tree : changedGit(a),
        ),
      /package/,
    );
  }
  assert.equal(evidence.toolingPathsOnly(["package-lock.json"]), false);
  assert.equal(evidence.toolingPathsOnly(["ops/scripts/dev/analytics-engine-lifecycle.mjs"]), false);
  assert.equal(evidence.toolingPathsOnly(["ops/scripts/dev/deploy-retry.mjs"]), false);
  assert.equal(
    evidence.toolingPathsOnly([
      ".husky/pre-push",
      "ops/scripts/dev/pre-push-fast.mjs",
      "ops/scripts/dev/pre-push-fast.test.mjs",
    ]),
    true,
  );
  assert.equal(evidence.toolingPathsOnly([".husky/pre-commit"]), false);
  for (const path of ["vite.config.ts", "ops/scripts/dev/cloudflare-dev.ts", "ops/scripts/dev/local-fixture.mjs"]) {
    const current = readFileSync(path);
    evidence.verifyToolingContent(baseHead, head, [path], () => current);
    assert.throws(
      () =>
        evidence.verifyToolingContent(baseHead, head, [path], (a) =>
          a[1].startsWith(head + ":") ? Buffer.from("export default { build: { minify: false } }") : current,
        ),
      /reviewed/,
    );
    assert.throws(
      () =>
        evidence.verifyToolingContent(baseHead, head, [path], (a) =>
          a[1].startsWith(baseHead + ":") ? Buffer.from("unreviewed production baseline") : current,
        ),
      /reviewed/,
    );
  }
});

test("deployed ancestry permits documentation drift but rejects any untested production delta", () => {
  const remote = { deployed: { tag: `gh-${baseHead}` } };
  const commands = [];
  const git = (argv) => {
    commands.push(argv);
    return argv[0] === "diff" ? "docs/new-main.md\nops/scripts/dev/fixture-stage.mjs\n" : "";
  };
  evidence.verifyRemoteGitScope(remote, head, git);
  assert.deepEqual(commands[0], ["merge-base", "--is-ancestor", baseHead, head]);
  assert.deepEqual(commands[1], ["diff", "--name-only", baseHead, head, "--"]);
  assert.throws(
    () => evidence.verifyRemoteGitScope(remote, head, (a) => (a[0] === "diff" ? "src/index.ts" : "")),
    /scope/,
  );
  assert.throws(() => evidence.verifyRemoteGitScope(remote, baseHead, git), /identity/);
  assert.throws(
    () =>
      evidence.verifyRemoteGitScope(remote, head, () => {
        throw Error("not ancestor");
      }),
    /ancestor/,
  );
});

test("fresh remote scope is checked on cache reuse and a changed deployment revokes certification", async () => {
  const { state, io } = setup();
  await executeStageVerification(args, io);
  state.calls = [];
  io.verifyRemoteScope = () => {
    throw Error("deployed scope includes untested backend");
  };
  await assert.rejects(executeStageVerification(args, io), /scope/);
  assert.equal(state.stage, null);
  assert.equal(state.calls.includes("build"), false);
  assert.equal(state.calls.includes("local"), false);
});

test("a changed artifact invalidates the local journey as well as the build receipt", async () => {
  const { state, io } = setup();
  await executeStageVerification(args, io);
  state.artifact = "f".repeat(64);
  state.calls = [];
  await executeStageVerification(args, io);
  assert.ok(state.calls.includes("build"));
  assert.ok(state.calls.includes("local"));
  assert.equal(validLocalStage({ ...state.stage.stage, business: undefined }, head, tree), false);
});
test("network failure revokes the old certificate, records a safe category, and recovery reuses local work", async () => {
  const { state, io } = setup();
  await executeStageVerification(args, io);
  state.networkFails = true;
  state.calls = [];
  await assert.rejects(executeStageVerification(args, io));
  assert.equal(state.stage, null);
  assert.equal(state.failures.at(-1).category, "environment");
  assert.equal(state.failures.at(-1).code, "timeout");
  state.networkFails = false;
  state.calls = [];
  await executeStageVerification(args, io);
  assert.equal(state.calls.includes("build"), false);
  assert.equal(state.calls.includes("local"), false);
});
test("fixture/schema/script changes and tampered local bytes rerun local checks without rebuilding unchanged artifacts", async () => {
  for (const mutate of [
    (s) => {
      s.fixture = { ...s.fixture, fixtureSha256: "f".repeat(64) };
    },
    (s) => {
      s.fixture = { ...s.fixture, schemaSha256: "f".repeat(64) };
    },
    (s) => {
      s.script = "f".repeat(64);
    },
    (s) => {
      s.stage.businessBytes = Buffer.from("{}");
      s.partial.businessBytes = Buffer.from("{}");
    },
  ]) {
    const { state, io } = setup();
    await executeStageVerification(args, io);
    mutate(state);
    state.calls = [];
    await executeStageVerification(args, io);
    assert.equal(state.calls.includes("local"), true);
    assert.equal(state.calls.includes("build"), false);
  }
});
test("remote archive tampering is rejected and cloud batch/session assertions cannot be smuggled into coverage", async () => {
  const { state, io } = setup();
  await executeStageVerification(args, io);
  assert.equal(evidence.fixtureArchiveMatches(state.stage.stage, state.stage.businessBytes, Buffer.from("{}")), false);
  for (const capability of ["d1-batch-atomicity", "d1-session-consistency", "analytics-engine", "durable-objects"]) {
    const s = structuredClone(state.stage.stage);
    s.remote.coverage.push(capability);
    assert.equal(validLocalStage(s, head, tree), false);
  }
});
test("scope and missing coverage failures cannot persist a success", async () => {
  for (const bad of ["src/routes/admin.ts", "migrations/0064_schema.sql", "wrangler.jsonc", "shared/protocol.ts"]) {
    const { state, io } = setup();
    state.scope = { ...state.scope, changedPaths: [bad] };
    await assert.rejects(executeStageVerification(args, io));
    assert.equal(state.stage, null);
    assert.equal(state.calls.includes("build"), false);
  }
  const { state, io } = setup();
  io.runCheck = () => Buffer.from("{}");
  await assert.rejects(executeStageVerification(args, io));
  assert.equal(state.stage, null);
});

test("release archive revalidates Git scripts, full migration chain, fixture bytes and changed scope", async () => {
  const { state, io } = setup();
  const inputs = fixtureInputs(process.cwd());
  state.fixture = fixtureIdentity(inputs);
  io.checkHash = (path) => digest(readFileSync(path));
  await executeStageVerification(args, io);
  const archive = { business: state.stage.businessBytes.toString(), remote: state.stage.remoteBytes.toString() };
  const git = (argv) => {
    if (argv[0] === "merge-base") return "";
    if (argv[0] === "rev-parse") return tree;
    if (argv[0] === "diff") return state.scope.changedPaths.join("\n");
    if (argv[0] === "ls-tree") return inputs.migrations.map((m) => "migrations/" + m.name).join("\n");
    if (argv[0] === "show") return readFileSync(argv[1].slice(41));
    assert.fail("unexpected Git read");
  };
  evidence.verifyFixtureReleaseArchive(state.stage.stage, archive, git);
  for (const target of [
    args.check,
    args.contract,
    "ops/fixtures/local-development.sql",
    "migrations/0063_campaign_flows.sql",
  ]) {
    assert.throws(
      () =>
        evidence.verifyFixtureReleaseArchive(state.stage.stage, archive, (argv) =>
          argv[0] === "show" && argv[1].slice(41) === target ? Buffer.from("changed") : git(argv),
        ),
      /differs|version/,
    );
  }
  assert.throws(
    () => evidence.verifyFixtureReleaseArchive(state.stage.stage, { ...archive, remote: "{}" }, git),
    /changed/,
  );
  assert.throws(
    () =>
      evidence.verifyFixtureReleaseArchive(state.stage.stage, archive, (argv) =>
        argv[0] === "diff" ? "src/routes/admin.ts" : git(argv),
      ),
    /scope/,
  );
});

test("changing remote identity, dirty source or unverified exercise evidence revokes certification", async () => {
  const { state, io } = setup();
  await executeStageVerification(args, io);
  io.inspect = () => ({ head, tree, clean: false });
  await assert.rejects(executeStageVerification(args, io));
  assert.equal(state.stage, null);
  const f = setup();
  const realCheck = f.io.runCheck;
  f.io.runCheck = () => Buffer.from(JSON.stringify({ ...JSON.parse(realCheck()), certifiable: false }));
  await assert.rejects(executeStageVerification(args, f.io));
  assert.equal(f.state.stage, null);
  const g = setup();
  const remote = g.io.runContract;
  g.io.runContract = () => {
    const r = JSON.parse(remote());
    return Buffer.from(JSON.stringify({ ...r, deployed: { ...r.deployed, tag: `gh-${head}` } }));
  };
  await assert.rejects(executeStageVerification(args, g.io));
  assert.equal(g.state.stage, null);
});

test("PR reader accepts actual Git-backed v2 archive and fails closed on altered bytes or source claims", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "fixture-archive-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  const git = (args) =>
    execFileSync("git", args, {
      cwd: root,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }).trim();
  git(["init", "-q"]);
  git(["config", "user.email", "fixture@example.invalid"]);
  git(["config", "user.name", "Fixture test"]);
  git(["config", "core.hooksPath", ".no-hooks"]);
  git(["config", "core.autocrlf", "false"]);
  const inputs = fixtureInputs(process.cwd());
  for (const path of [
    ...FIXTURE_TOOLING,
    FIXTURE_SQL,
    args.check,
    args.contract,
    ...inputs.migrations.map((m) => "migrations/" + m.name),
  ]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), readFileSync(path));
  }
  git(["add", "."]);
  git(["commit", "-qm", "fixture baseline"]);
  const base = git(["rev-parse", "HEAD"]);
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "docs/fixture-test.md"), "# Candidate tooling documentation\n");
  git(["add", "."]);
  git(["commit", "-qm", "candidate"]);
  const candidate = git(["rev-parse", "HEAD"]),
    candidateTree = git(["rev-parse", "HEAD^{tree}"]);
  const { state, io } = setup();
  await executeStageVerification(args, io);
  const original = state.stage.stage,
    scope = { name: "development-tooling", baseHead: base, changedPaths: ["docs/fixture-test.md"] },
    f = fixtureIdentity(inputs);
  const business = { ...JSON.parse(state.stage.businessBytes), sourceTree: candidateTree, scope, fixture: f };
  // remote-contract 的 schemaVersion 必须与 fixture 身份一致（validRemoteContract 的不变量）。
  // 这里从 f 派生而不是沿用 setup() 里的硬编码值：迁移链前进时硬编码会漂移，
  // 使该用例在“代码没坏”的情况下变红（2026-12-10 实测：硬编码 1.60.0 vs 实际 1.65.0）。
  const remote = {
    ...JSON.parse(state.stage.remoteBytes),
    deployed: { ...original.remote.deployed, tag: `gh-${base}`, schemaVersion: f.schemaVersion },
  };
  const businessBytes = JSON.stringify(business),
    remoteBytes = JSON.stringify(remote);
  const stage = {
    ...original,
    head: candidate,
    tree: candidateTree,
    scope,
    fixture: f,
    check: { path: args.check, sha256: digest(readFileSync(args.check)) },
    contract: { path: args.contract, sha256: digest(readFileSync(args.contract)) },
    business: { ...business, evidenceSha256: digest(businessBytes) },
    remote: { ...remote, evidenceSha256: digest(remoteBytes) },
  };
  const receiptRoot = join(root, ".git/local-release-evidence"),
    folder = join(receiptRoot, candidate);
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "preflight.json"),
    JSON.stringify({
      version: 1,
      head: candidate,
      tree: candidateTree,
      checks: LOCAL_CHECKS.map((name) => ({ name, status: 0 })),
    }),
  );
  writeFileSync(join(folder, "stage.json"), JSON.stringify(stage));
  writeFileSync(join(folder, "business.json"), businessBytes);
  writeFileSync(join(folder, "remote-contract.json"), remoteBytes);
  const api = (path) => {
    if (path.endsWith("pulls/1"))
      return {
        number: 1,
        state: "open",
        merged: false,
        merged_at: null,
        base: { ref: "main", repo: { full_name: "fixture/repo" } },
        head: { sha: candidate },
      };
    if (path.includes("/status?"))
      return [{ sha: candidate, statuses: [{ context: "local/preflight", state: "success" }] }];
    if (path.endsWith("git/commits/" + candidate)) return { sha: candidate, tree: { sha: candidateTree } };
    assert.fail(path);
  };
  assert.equal(readLocalPrEvidence("fixture/repo", 1, { api, receiptRoot }).stage.mode, args.mode);
  writeFileSync(join(folder, "remote-contract.json"), "{}");
  assert.throws(() => readLocalPrEvidence("fixture/repo", 1, { api, receiptRoot }), /archive/);
  writeFileSync(join(folder, "remote-contract.json"), remoteBytes);
  writeFileSync(
    join(folder, "stage.json"),
    JSON.stringify({ ...stage, check: { ...stage.check, sha256: "0".repeat(64) } }),
  );
  assert.throws(() => readLocalPrEvidence("fixture/repo", 1, { api, receiptRoot }), /source provenance/);
});
