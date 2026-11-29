import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./agent-handoff.mjs", import.meta.url));
const repository = "example/track";
const gitFile = process.platform === "win32" ? "git.exe" : "git";
const gitExecutable = await findGitOnHostPath();

async function findGitOnHostPath() {
  for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!path.isAbsolute(directory)) continue;
    try {
      const executable = await realpath(path.join(directory, gitFile));
      await access(executable, constants.X_OK);
      return executable;
    } catch (error) {
      if (!["ENOENT", "ENOTDIR", "EACCES"].includes(error.code)) throw error;
    }
  }
  throw new Error("Test requires Git on the host PATH");
}

const git = (cwd, ...args) =>
  execFileSync(gitExecutable, ["-C", cwd, ...args], {
    encoding: "utf8",
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
  }).trim();

async function fixture(t) {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), "agent-handoff-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const root = path.join(sandbox, "source");
  await mkdir(root);
  git(root, "init", "--quiet");
  git(root, "config", "user.name", "Test User");
  git(root, "config", "user.email", "test@example.invalid");
  git(root, "config", "core.autocrlf", "false");
  git(root, "remote", "add", "origin", `git@dsh-github:${repository}.git`);
  await writeFile(path.join(root, "tracked.txt"), "baseline\n");
  await writeFile(path.join(root, ".gitignore"), "ignored/\n");
  git(root, "add", ".");
  git(root, "commit", "--quiet", "-m", "baseline");
  const manifestPath = path.join(sandbox, "manifest.json");
  const receiptPath = path.join(sandbox, "receipt.json");
  const capture = (output = manifestPath, gitArgs = ["--git-executable", gitExecutable]) =>
    cli(
      root,
      "capture",
      "--handoff-id",
      "handoff-1",
      "--repo",
      repository,
      "--issue",
      "606",
      "--base-ref",
      "HEAD",
      "--output",
      output,
      ...gitArgs,
    );
  let observedCandidateId;
  const verify = (
    cwd = root,
    handoff = "handoff-1",
    run = "run-1",
    candidate = observedCandidateId,
    gitArgs = ["--git-executable", gitExecutable],
  ) =>
    cli(
      cwd,
      "verify",
      "--manifest",
      manifestPath,
      "--receipt",
      receiptPath,
      "--handoff-id",
      handoff,
      "--run-id",
      run,
      "--candidate-id",
      candidate,
      ...gitArgs,
    );
  async function receipt(overrides = {}) {
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    observedCandidateId = manifest.candidateId;
    const receipt = {
      schemaVersion: 1,
      handoffId: manifest.handoffId,
      runId: "run-1",
      status: "completed",
      candidateId: manifest.candidateId,
      ...overrides,
    };
    await writeFile(receiptPath, JSON.stringify(receipt));
    return manifest;
  }
  return { sandbox, root, manifestPath, capture, verify, receipt };
}

function cli(cwd, ...args) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8" });
  if (result.error) throw result.error;
  return result;
}

function ok(result) {
  assert.equal(result.status, 0, result.stderr);
}

function rejected(result, expected) {
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, expected);
}

test("captures a staged and dirty candidate, and validates an observed completed run", async (t) => {
  const { root, capture, verify, receipt } = await fixture(t);
  await writeFile(path.join(root, "tracked.txt"), "staged\n");
  git(root, "add", "tracked.txt");
  await writeFile(path.join(root, "tracked.txt"), "unstaged\n");
  await writeFile(path.join(root, "新文件.txt"), Buffer.from([1, 2, 3]));
  ok(capture());
  const manifest = await receipt();
  assert.equal(manifest.repository, repository);
  assert.equal(manifest.issue, 606);
  assert.equal(manifest.checkout.head, git(root, "rev-parse", "HEAD"));
  assert.match(manifest.candidateId, /^[a-f0-9]{64}$/);
  await mkdir(path.join(root, "ignored"));
  await writeFile(path.join(root, "ignored", "report.json"), "outside source fingerprint");
  ok(verify());
});

test("requires an explicit Git executable during capture", async (t) => {
  const { capture } = await fixture(t);
  rejected(capture(undefined, []), /missing option --git-executable/i);
});

test("rejects untrusted Git paths during capture and verify", async (t) => {
  const { sandbox, root, capture, verify, receipt } = await fixture(t);
  ok(capture());
  await receipt();
  const nested = path.join(root, "ignored");
  await mkdir(nested);
  const placeholder = path.join(root, gitFile);
  // Never create an executable here, even on platforms that honor executable mode bits.
  await writeFile(placeholder, "fixture placeholder", { mode: 0o600 });
  for (const [args, diagnostic] of [
    [[], /missing option --git-executable/i],
    [["--git-executable", gitFile], /--git-executable.*absolute/i],
    [["--git-executable", placeholder], /--git-executable.*outside.*checkout/i],
  ]) {
    rejected(capture(path.join(sandbox, "other-manifest.json"), args), diagnostic);
    rejected(verify(nested, undefined, undefined, undefined, args), diagnostic);
  }
});

test("isolates fixture Git commands from the caller index environment", async (t) => {
  const { root } = await fixture(t);
  const callerIndex = path.join(root, ".git", "index");
  const originalIndex = await readFile(callerIndex);
  const previousIndex = process.env.GIT_INDEX_FILE;
  try {
    process.env.GIT_INDEX_FILE = callerIndex;
    const other = await fixture(t);
    await writeFile(path.join(other.root, "tracked.txt"), "other fixture contents\n");
    git(other.root, "add", "tracked.txt");
  } finally {
    if (previousIndex === undefined) delete process.env.GIT_INDEX_FILE;
    else process.env.GIT_INDEX_FILE = previousIndex;
  }
  assert.deepEqual(await readFile(callerIndex), originalIndex, "fixture must preserve the caller's index");
});

test("rejects different checkout even with the same Git common directory and HEAD", async (t) => {
  const { sandbox, root, capture, verify, receipt } = await fixture(t);
  const other = path.join(sandbox, "other-worktree");
  git(root, "worktree", "add", "--quiet", "--detach", other, "HEAD");
  ok(capture());
  await receipt();
  assert.equal(git(root, "rev-parse", "HEAD"), git(other, "rev-parse", "HEAD"));
  rejected(verify(other), /checkout/i);
});

test("rejects staging alone, edited staged contents, and unstaged changes", async (t) => {
  const { root, capture, verify, receipt } = await fixture(t);
  await writeFile(path.join(root, "tracked.txt"), "staged\n");
  git(root, "add", "tracked.txt");
  ok(capture());
  await receipt();
  await writeFile(path.join(root, "tracked.txt"), "other index contents\n");
  git(root, "add", "tracked.txt");
  await writeFile(path.join(root, "tracked.txt"), "staged\n");
  rejected(verify(), /fingerprint/i);
  git(root, "add", "tracked.txt");
  ok(verify());
  await writeFile(path.join(root, "tracked.txt"), "unstaged alteration\n");
  rejected(verify(), /fingerprint/i);
  await writeFile(path.join(root, "tracked.txt"), "staged\n");
  git(root, "reset", "--quiet", "HEAD", "--", "tracked.txt");
  rejected(verify(), /fingerprint/i);
});

test("rejects edited and newly added untracked files", async (t) => {
  const { root, capture, verify, receipt } = await fixture(t);
  const untracked = path.join(root, "new\nfile.txt".replaceAll("\n", process.platform === "win32" ? "-" : "\n"));
  await writeFile(untracked, "start\n");
  ok(capture());
  await receipt();
  await writeFile(untracked, "edited\n");
  rejected(verify(), /fingerprint/i);
  await writeFile(untracked, "start\n");
  await writeFile(path.join(root, "new-after-freeze.txt"), "new\n");
  rejected(verify(), /fingerprint/i);
});

test("rejects a source path replaced by a link during capture or verify", async (t) => {
  const { sandbox, root, capture, verify, receipt } = await fixture(t);
  ok(capture());
  await receipt();
  const source = path.join(root, "tracked.txt");
  const target = path.join(sandbox, "outside-source");
  await rm(source);
  if (process.platform === "win32") {
    await mkdir(target);
    await symlink(target, source, "junction");
  } else {
    await writeFile(target, "outside checkout\n");
    await symlink(target, source, "file");
  }
  rejected(capture(path.join(sandbox, "linked-manifest.json")), /source.*link.*tracked\.txt/i);
  rejected(verify(), /source.*link.*tracked\.txt/i);
});

test("rejects a symlink-mode index entry with a regular worktree file during capture or verify", async (t) => {
  const { sandbox, root, capture, verify, receipt } = await fixture(t);
  ok(capture());
  await receipt();
  // Mimic Git with core.symlinks=false without requiring filesystem link privileges.
  git(root, "config", "core.symlinks", "false");
  const blob = git(root, "hash-object", "tracked.txt");
  git(root, "update-index", "--cacheinfo", `120000,${blob},tracked.txt`);
  assert.match(git(root, "ls-files", "--stage", "--", "tracked.txt"), /^120000 /);
  assert.ok((await lstat(path.join(root, "tracked.txt"))).isFile());
  rejected(capture(path.join(sandbox, "mode-manifest.json")), /symbolic link.*tracked\.txt/i);
  rejected(verify(), /symbolic link.*tracked\.txt/i);
});

test("rejects mismatched and unfinished run receipts even if output exists", async (t) => {
  const { capture, verify, receipt } = await fixture(t);
  ok(capture());
  for (const [overrides, reason] of [
    [{ handoffId: "other-handoff" }, /handoff/i],
    [{ runId: "other-run" }, /run/i],
    [{ candidateId: "0".repeat(64) }, /candidate/i],
    [{ status: "running", output: "available" }, /completed/i],
    [{ status: "timed_out", output: "available" }, /completed/i],
    [{ status: undefined }, /completed/i],
  ]) {
    await receipt(overrides);
    rejected(verify(), reason);
  }
  await receipt();
  rejected(verify(undefined, "other-handoff"), /handoff/i);
  rejected(verify(undefined, undefined, "other-run"), /run/i);
  rejected(verify(undefined, undefined, undefined, "0".repeat(64)), /candidate/i);
});

test("refuses a tracked output path, rejects overwrites, and detects edited manifest metadata", async (t) => {
  const { root, manifestPath, capture, verify, receipt } = await fixture(t);
  rejected(capture(path.join(root, "inside-root.json")), /outside|ignored/i);
  ok(capture());
  const original = await readFile(manifestPath, "utf8");
  rejected(capture(), /exists/i);
  assert.equal(await readFile(manifestPath, "utf8"), original);
  const manifest = await receipt();
  await writeFile(manifestPath, JSON.stringify({ ...manifest, issue: 605 }));
  rejected(verify(), /candidate/i);
});
