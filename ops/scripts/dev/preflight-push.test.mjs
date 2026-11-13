import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LOCAL_CHECKS } from "./preflight-evidence.mjs";
const script = fileURLToPath(new URL("./preflight-push.mjs", import.meta.url));
const root = fileURLToPath(new URL("../../../", import.meta.url));
// Hooks export GIT_DIR and related variables for the caller's repository.
// Fixture commands must discover their own repository from cwd, including when
// this suite is launched by the real pre-push hook.
const fixtureEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
function repository(t) {
  const cwd = mkdtempSync(join(tmpdir(), "preflight-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8", env: fixtureEnv });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "--quiet");
  writeFileSync(join(cwd, "tracked.txt"), "committed");
  git("add", ".");
  git(
    "-c",
    "user.name=Preflight Test",
    "-c",
    "user.email=preflight@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "test: fixture",
  );
  const head = git("rev-parse", "HEAD");
  const tree = git("rev-parse", "HEAD^{tree}");
  const receiptPath = resolve(cwd, git("rev-parse", "--git-path", "local-preflight.json"));
  writeFileSync(
    receiptPath,
    JSON.stringify({ version: 1, head, tree, checks: LOCAL_CHECKS.map((name) => ({ name, status: 0 })) }),
  );
  return { cwd, receiptPath };
}
test("CLI reuses only exact clean HEAD receipts without running npm", (t) => {
  const { cwd } = repository(t);
  const result = spawnSync(process.execPath, [script], { cwd, encoding: "utf8", env: fixtureEnv });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Reusing successful local checks/);
});

test("successful receipts are archived by exact head in the shared Git directory", (t) => {
  const { cwd, receiptPath } = repository(t);
  const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
  const result = spawnSync(process.execPath, [script], { cwd, encoding: "utf8", env: fixtureEnv });
  assert.equal(result.status, 0, result.stderr);
  const archived = join(cwd, ".git", "local-release-evidence", receipt.head, "preflight.json");
  assert.deepEqual(JSON.parse(readFileSync(archived, "utf8")), receipt);
});
test("CLI rejects dirty tree even with a previously valid receipt", (t) => {
  const { cwd } = repository(t);
  writeFileSync(join(cwd, "tracked.txt"), "changed");
  const result = spawnSync(process.execPath, [script, "--publish"], { cwd, encoding: "utf8", env: fixtureEnv });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /worktree changes/);
});
test("CLI cannot publish missing or stale evidence", (t) => {
  const { cwd, receiptPath } = repository(t);
  writeFileSync(receiptPath, JSON.stringify({ version: 1, head: "0".repeat(40) }));
  const result = spawnSync(process.execPath, [script, "--publish"], { cwd, encoding: "utf8", env: fixtureEnv });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Missing or stale/);
});
test("publish does not silently ignore requested checks", (t) => {
  const { cwd } = repository(t);
  for (const flag of ["--full", "--e2e"]) {
    const result = spawnSync(process.execPath, [script, "--publish", flag], { cwd, encoding: "utf8", env: fixtureEnv });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--publish cannot be combined/);
  }
});
test("cloud CLIs reject invalid repository and commit inputs before API calls", () => {
  for (const name of ["verify-local-preflight", "verify-merge-gate"]) {
    const result = spawnSync(process.execPath, [join(root, `ops/scripts/ci/${name}.mjs`)], {
      encoding: "utf8",
      env: { ...process.env, PREFLIGHT_SHA: "bad", GITHUB_SHA: "bad", GITHUB_REPOSITORY: "../bad" },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Expected/);
  }
});
test("local release has no automatic GitHub workflow that can double deploy", async () => {
  const { existsSync, readdirSync } = await import("node:fs");
  const directory = join(root, ".github/workflows");
  assert.deepEqual(existsSync(directory) ? readdirSync(directory).filter((name) => /\.ya?ml$/.test(name)) : [], []);
});
test("publish-after-push refuses to publish when the remote never advertises HEAD", (t) => {
  const { cwd } = repository(t);
  const bare = mkdtempSync(join(tmpdir(), "preflight-remote-"));
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  assert.equal(spawnSync("git", ["init", "--bare", "--quiet", bare], { encoding: "utf8", env: fixtureEnv }).status, 0);
  assert.equal(
    spawnSync("git", ["remote", "add", "origin", bare], { cwd, encoding: "utf8", env: fixtureEnv }).status,
    0,
  );
  const result = spawnSync(process.execPath, [script, "--publish-after-push"], {
    cwd,
    encoding: "utf8",
    env: { ...fixtureEnv, PREFLIGHT_PUBLISH_WAIT_MS: "1" },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /never advertised/);
  assert.doesNotMatch(result.stdout + result.stderr, /Published local\/preflight/);
});
test("publish-after-push rejects combination with check flags", (t) => {
  const { cwd } = repository(t);
  const result = spawnSync(process.execPath, [script, "--publish-after-push", "--full"], {
    cwd,
    encoding: "utf8",
    env: fixtureEnv,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--publish cannot be combined/);
});
