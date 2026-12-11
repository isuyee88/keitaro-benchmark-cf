import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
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
  // 固定默认分支为 main：删除判定以 main 为已合并基线，测试可预测。
  git("init", "--quiet", "-b", "main");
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
  return { cwd, receiptPath, head, git };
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
test("GitHub workflows never run bare wrangler deploy and deploy.yml serializes via ops/run.mjs", async () => {
  const { existsSync, readdirSync, readFileSync } = await import("node:fs");
  const directory = join(root, ".github/workflows");
  const files = existsSync(directory) ? readdirSync(directory).filter((name) => /\.ya?ml$/.test(name)) : [];
  for (const name of files) {
    const code = readFileSync(join(directory, name), "utf8")
      .split(/\r?\n/)
      .filter((line) => !/^\s*#/.test(line))
      .join("\n");
    assert.doesNotMatch(code, /\bwrangler\s+deploy\b/, `${name} must not run bare wrangler deploy`);
  }
  if (files.includes("deploy.yml")) {
    const deployText = readFileSync(join(directory, "deploy.yml"), "utf8");
    assert.match(deployText, /ops\/run\.mjs deploy prod/);
    assert.match(deployText, /concurrency:/);
  }
});
function deployWorkflow() {
  const workflow = readFileSync(join(root, ".github/workflows/deploy.yml"), "utf8").replaceAll("\r\n", "\n");
  const steps = workflow.split(/^ {6}- /m).slice(1);
  const byId = (id) => {
    const step = steps.find((text) => text.includes(`\n        id: ${id}\n`));
    assert.ok(step, `Missing deploy workflow step ${id}`);
    return step;
  };
  return { workflow, steps, byId };
}

test("deploy.yml gates scheme C behind CI results and preserves one explicit bypass release", () => {
  const { workflow, steps, byId } = deployWorkflow();
  const deploy = byId("deploy");
  const gate = byId("gate");
  const latest = byId("latest");
  const creds = byId("creds");
  assert.match(workflow, /workflows: \[ci\]\s+types: \[completed\]\s+branches: \[main\]/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /group: deploy-prod\s+cancel-in-progress: false/);
  assert.match(gate, /conclusion == 'failure' \|\| github\.event\.workflow_run\.conclusion == 'cancelled'/);
  assert.match(gate, /if \[ -n "\$blocking" \]; then[\s\S]*?exit 1/);
  assert.match(gate, /actions\/runs\/\$run_id\/jobs/);
  assert.match(gate, /\*e2e\*\|\*perf\*\|\*non-blocking\*/);
  assert.match(gate, /BLOCKING:/);
  assert.ok(latest.includes('if [ "$remote_main" != '));
  assert.ok(creds.includes('[ -z "$CF_TOKEN" ] || [ -z "$CF_ACCOUNT" ]'));
  assert.match(deploy, /if: steps\.latest\.outputs\.is_latest == 'true' && steps\.creds\.outputs\.ready == 'true'/);
  assert.ok(steps.indexOf(gate) < steps.indexOf(latest));
  assert.ok(steps.indexOf(latest) < steps.indexOf(creds));
  assert.ok(steps.indexOf(creds) < steps.indexOf(deploy));
  assert.match(deploy, /evidenceMode=bypass/);
  assert.match(
    deploy,
    /EMERGENCY_DISPATCH: \$\{\{ github\.event_name == 'workflow_dispatch' && github\.event\.inputs\.bypass == 'true' \}\}/,
  );
  assert.match(deploy, /ops\/run\.mjs deploy prod --yes --bypass/);
  assert.doesNotMatch(deploy, /if:\s*(?:always|failure|cancelled)\s*\(/);
  assert.doesNotMatch(deploy, /continue-on-error:\s*true/);
  assert.doesNotMatch(workflow, /continue-on-error:\s*true/);

  const otherBypass = steps
    .filter((step) => step !== deploy)
    .some((step) => step.split(/\r?\n/).some((line) => /--bypass/.test(line) && !/^\s*#/.test(line)));
  assert.equal(otherBypass, false, "Only the production deployment step may execute the authorized bypass");

  const health = steps.find((step) => /Post-deploy health check/.test(step));
  assert.ok(steps.indexOf(health) > steps.indexOf(deploy));
  assert.match(health, /wrangler deployments status/);
  assert.match(health, /if \[ "\$cur" != "\$expected" \]; then[\s\S]*?exit 1/);
  assert.match(health, /if \[ "\$tag" != "\$expected" \]; then[\s\S]*?exit 1/);
  const summary = steps.find((step) => step.includes("if: failure()") && step.includes("$GITHUB_STEP_SUMMARY"));
  assert.ok(summary);
  assert.match(summary, /failedStep.*uploadAttempted.*recovery/);
});

function workflowBash() {
  if (process.platform !== "win32") return "bash";
  const git = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
  assert.equal(git.status, 0, git.stderr);
  return resolve(git.stdout.trim(), "../../../bin/bash.exe");
}

for (const [failure, exitCode] of [
  ["success", 0],
  ["D1 migration failed", 12],
  ["capture registration failed", 13],
  ["versions upload returned an unknown result", 14],
  ["post-upload versions-view: SNAPSHOT_TIMEOUT", 15],
]) {
  test(`deploy.yml invokes production deployment once and preserves output for ${failure}`, () => {
    const { byId } = deployWorkflow();
    const run = /^ {8}run: \|\n([\s\S]*)/m.exec(byId("deploy"));
    assert.ok(run, "Expected the deployment step to contain a shell script");
    const body = run[1].replace(/^ {10}/gm, "").replaceAll("${{ github.event_name }}", "workflow_run");
    const stub = `
node() {
  printf 'CALL %s\n' "$*"
  printf 'failure context: %s\n' "$MOCK_DEPLOY_RESULT" >&2
  for line in {1..25}; do printf 'release detail %s\n' "$line"; done
  return "$MOCK_DEPLOY_EXIT"
}
sleep() { :; }
`;
    const result = spawnSync(workflowBash(), ["--noprofile", "--norc", "-e", "-o", "pipefail", "-s"], {
      encoding: "utf8",
      input: stub + body,
      env: {
        ...process.env,
        RELEASE_BASELINE: "",
        EMERGENCY_DISPATCH: "false",
        MOCK_DEPLOY_RESULT: failure,
        MOCK_DEPLOY_EXIT: String(exitCode),
      },
    });
    assert.ifError(result.error);
    assert.equal(result.status, exitCode, result.stderr);
    assert.deepEqual(result.stdout.match(/^CALL.*$/gm), ["CALL ops/run.mjs deploy prod --yes --bypass"]);
    assert.ok(result.stderr.includes(`failure context: ${failure}`));
    assert.ok(result.stdout.includes("release detail 1\n"));
  });
}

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

test("delete-only push of merged refs skips heavy checks but still archives the exact-HEAD receipt", (t) => {
  const { cwd, head } = repository(t);
  // 仅删除已合并分支：被删 ref 指向 main 的祖先提交，当前 HEAD 已有有效收据。
  const input = `(delete) ${"0".repeat(40)} refs/heads/merged-feature ${head}\n`;
  const result = spawnSync(process.execPath, [script], { cwd, encoding: "utf8", env: fixtureEnv, input });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Delete-only push of merged refs/);
  assert.doesNotMatch(result.stdout + result.stderr, /Reusing successful local checks/);
  assert.equal(existsSync(join(cwd, ".git", "local-release-evidence", head, "preflight.json")), true);
});

test("content push never takes the delete-only skip path", (t) => {
  const { cwd, head } = repository(t);
  // 普通更新：stdin 含非删除行，走完整契约（收据有效则复用）。
  const input = `refs/heads/main ${head} refs/heads/main ${"0".repeat(40)}\n`;
  const result = spawnSync(process.execPath, [script], { cwd, encoding: "utf8", env: fixtureEnv, input });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /Delete-only push/);
  assert.match(result.stdout, /Reusing successful local checks/);
});

test("delete of an unmerged branch does not skip heavy checks", (t) => {
  const { cwd, git, head } = repository(t);
  // 在 main 外建一个未合并提交，作为被删远程分支的旧 oid。
  git("checkout", "--quiet", "-b", "unmerged-feature");
  writeFileSync(join(cwd, "unmerged.txt"), "feature");
  git("add", ".");
  git(
    "-c",
    "user.name=Preflight Test",
    "-c",
    "user.email=preflight@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "test: unmerged",
  );
  const unmerged = git("rev-parse", "HEAD");
  git("checkout", "--quiet", "main");
  const input = `(delete) ${"0".repeat(40)} refs/heads/unmerged-feature ${unmerged}\n`;
  const result = spawnSync(process.execPath, [script], { cwd, encoding: "utf8", env: fixtureEnv, input });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /Delete-only push/);
  assert.match(result.stdout, /Reusing successful local checks/);
  assert.equal(existsSync(join(cwd, ".git", "local-release-evidence", head, "preflight.json")), true);
});

test("malformed or missing hook input never bypasses the full contract", (t) => {
  const { cwd } = repository(t);
  for (const input of ["", "refs/heads/main only-two-fields\n", "(delete) only-one-short-line\n"]) {
    const result = spawnSync(process.execPath, [script], { cwd, encoding: "utf8", env: fixtureEnv, input });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /Delete-only push/);
  }
});

test("delete-only merged push with --full still runs the heavy suite", (t) => {
  const { cwd, head } = repository(t);
  const input = `(delete) ${"0".repeat(40)} refs/heads/merged-feature ${head}\n`;
  const result = spawnSync(process.execPath, [script, "--full"], { cwd, encoding: "utf8", env: fixtureEnv, input });
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout + result.stderr, /Delete-only push/);
});

test("delete-only merged push with an uncovered HEAD still runs the heavy suite", (t) => {
  const { cwd, receiptPath, head } = repository(t);
  writeFileSync(receiptPath, JSON.stringify({ version: 1, head: "0".repeat(40), tree: "0".repeat(40), checks: [] }));
  const input = `(delete) ${"0".repeat(40)} refs/heads/merged-feature ${head}\n`;
  const result = spawnSync(process.execPath, [script], { cwd, encoding: "utf8", env: fixtureEnv, input });
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout + result.stderr, /Delete-only push/);
});
