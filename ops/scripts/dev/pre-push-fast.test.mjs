import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { LOCAL_CHECKS } from "./preflight-evidence.mjs";

const script = fileURLToPath(new URL("./pre-push-fast.mjs", import.meta.url));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "fast-push-reuse-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd, env, encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  writeFileSync(join(cwd, "source.txt"), "source\n");
  git("add", ".");
  git("-c", "user.name=Receipt Fixture", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture");
  const head = git("rev-parse", "HEAD"),
    tree = git("rev-parse", "HEAD^{tree}");
  const receipt = { version: 1, head, tree, checks: LOCAL_CHECKS.map((name) => ({ name, status: 0 })) };
  const local = resolve(cwd, git("rev-parse", "--git-path", "local-preflight.json"));
  const archived = join(cwd, ".git/local-release-evidence", head, "preflight.json");
  mkdirSync(join(cwd, ".git/local-release-evidence", head), { recursive: true });
  const save = (value) => {
    // Match preflight-push's actual local writer and archiveReceipt formats.
    writeFileSync(local, JSON.stringify(value, null, 2));
    writeFileSync(archived, JSON.stringify(value, null, 2) + "\n");
  };
  save(receipt);
  const run = (args = [], options = {}) =>
    spawnSync(process.execPath, [script, ...args], {
      cwd,
      env,
      encoding: "utf8",
      // Real Git identity reads have their own 10s bounds. The process budget also
      // covers the fallback npm startup on a shared Windows development machine.
      // Elapsed time is not a receipt-validity assertion.
      timeout: 120000,
      windowsHide: true,
      ...options,
    });
  const refs = `refs/heads/main ${head} refs/heads/main ${"0".repeat(40)}\n`;
  return { cwd, git, head, tree, local, archived, receipt, save, run, refs };
}

test("fast push reuses a complete clean exact-HEAD receipt and its matching archive", (t) => {
  const f = fixture(t),
    before = readFileSync(f.local),
    archivedBefore = readFileSync(f.archived);
  const r = f.run(["--hook"], { input: f.refs });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Reusing complete preflight/);
  assert.doesNotMatch(r.stdout + r.stderr, /npm error|hermetic ops scripts|Published local/);
  assert.deepEqual(readFileSync(f.local), before);
  assert.deepEqual(readFileSync(f.archived), archivedBefore);
});

test("fast push reads the chosen worktree despite inherited hook repository selectors", (t) => {
  const f = fixture(t),
    foreign = fixture(t);
  writeFileSync(join(foreign.cwd, "source.txt"), "foreign dirty\n");
  const r = f.run(["--hook"], {
    input: f.refs,
    env: { ...env, Git_Dir: join(foreign.cwd, ".git"), Git_Work_Tree: foreign.cwd },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Reusing complete preflight/);
});

test("standalone and branch deletion checks reuse complete receipts without publishing", (t) => {
  const f = fixture(t);
  for (const [args, input] of [
    [[], undefined],
    [["--hook"], `(delete) ${"0".repeat(40)} refs/heads/old ${f.head}\n`],
    [["--hook"], `${f.refs}(delete) ${"0".repeat(40)} refs/heads/old ${f.head}\n`],
  ]) {
    const r = f.run(args, { input });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Reusing complete preflight/);
  }
});

test("linked worktrees require their own receipt and the common archive", (t) => {
  const f = fixture(t);
  const linked = join(f.cwd, "linked");
  f.git("worktree", "add", "--detach", linked, f.head);
  const local = spawnSync("git", ["rev-parse", "--git-path", "local-preflight.json"], {
    cwd: linked,
    env,
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(local.status, 0, local.stderr);
  const receiptPath = resolve(linked, local.stdout.trim());
  writeFileSync(receiptPath, readFileSync(f.local));
  const r = f.run(["--hook"], { cwd: linked, input: f.refs });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Reusing complete preflight/);
  rmSync(receiptPath);
  const missing = f.run(["--hook"], { cwd: linked, input: f.refs });
  assert.equal(missing.status, 1);
  assert.doesNotMatch(missing.stdout, /Reusing complete preflight/);
});

for (const [name, mutate] of [
  ["dirty tracked tree", (f) => writeFileSync(join(f.cwd, "source.txt"), "changed")],
  ["untracked source", (f) => writeFileSync(join(f.cwd, "new.txt"), "new")],
  ["stale head", (f) => f.save({ ...f.receipt, head: "a".repeat(40) })],
  ["wrong tree", (f) => f.save({ ...f.receipt, tree: "b".repeat(40) })],
  [
    "failed check",
    (f) => f.save({ ...f.receipt, checks: f.receipt.checks.map((c) => (c.name === "unit" ? { ...c, status: 1 } : c)) }),
  ],
  ["missing check", (f) => f.save({ ...f.receipt, checks: f.receipt.checks.slice(1) })],
  ["missing archive", (f) => rmSync(f.archived)],
  ["different archive", (f) => writeFileSync(f.archived, JSON.stringify({ ...f.receipt, at: "different" }))],
  ["malformed receipt", (f) => writeFileSync(f.local, "{")],
])
  test(`fast push runs checks for ${name}`, (t) => {
    const f = fixture(t);
    mutate(f);
    const r = f.run(["--hook"], { input: f.refs });
    assert.equal(r.status, 1, r.stderr);
    assert.doesNotMatch(r.stdout, /Reusing complete preflight/);
    assert.match(r.stderr, /pre-push-fast.*FAIL/);
  });

test("push of a different commit or malformed/missing hook refs cannot reuse HEAD checks", (t) => {
  const f = fixture(t);
  for (const input of [f.refs.replace(f.head, "c".repeat(40)), "invalid refs\n", "", `${f.refs}incomplete\n`]) {
    const r = f.run(["--hook"], { input });
    assert.equal(r.status, 1, r.stderr);
    assert.doesNotMatch(r.stdout, /Reusing complete preflight/);
    assert.match(r.stderr, /pre-push-fast.*FAIL/);
  }
});

test("--full forces fast checks and unknown flags fail before any work", (t) => {
  const f = fixture(t);
  const forced = f.run(["--hook", "--full"], { input: f.refs });
  assert.equal(forced.status, 1);
  assert.doesNotMatch(forced.stdout, /Reusing complete preflight/);
  assert.match(forced.stderr, /pre-push-fast.*FAIL/);
  const unknown = f.run(["--skip"]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown option/);
});
