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
test("deploy.yml certifies the exact PR head before deploying strict and confines --bypass to explicit dispatch", () => {
  // strict 门禁校验的是 merged PR 的 head commit，不是 main 的 merge commit：
  // local-release-evidence.mjs 先按 merge SHA 找到 PR，再要求该 PR head 上恰好一条
  // local/preflight success 以及 common-dir/local-release-evidence/<head>/ 的 preflight/stage/business 归档。
  // 因此 deploy.yml 必须先为 PR head 生成/发布证据，再以 strict 调用仓库唯一发布入口。
  const workflow = readFileSync(join(root, ".github/workflows/deploy.yml"), "utf8");
  const steps = [];
  const lines = workflow.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const start = /^ {6}- (?:name|uses): (.*)$/.exec(lines[index]);
    if (!start) continue;
    const body = [];
    let end = index + 1;
    for (; end < lines.length; end += 1) {
      if (/^ {6}- /.test(lines[end]) || /^ {0,4}\S/.test(lines[end])) break;
      body.push(lines[end]);
    }
    steps.push({ title: start[1], text: body.join("\n") });
    index = end - 1;
  }
  const preflightIndex = steps.findIndex(
    (step) => /preflight/i.test(step.title) && /ops\/scripts\/dev\/preflight-push\.mjs/.test(step.text),
  );
  const deployIndex = steps.findIndex((step) => /Deploy via ops\/run\.mjs/i.test(step.title));
  assert.ok(preflightIndex >= 0, "deploy.yml 必须包含生成 local/preflight 证据的步骤");
  assert.ok(deployIndex >= 0, "deploy.yml 必须包含唯一的 ops/run.mjs 部署步骤");
  assert.ok(preflightIndex < deployIndex, "preflight 证据步骤必须位于部署步骤之前");

  const preflight = steps[preflightIndex];
  assert.match(
    preflight.text,
    /^ {10}node ops\/scripts\/dev\/preflight-push\.mjs$/m,
    "必须在 PR head 上真实跑 preflight",
  );
  assert.match(preflight.text, /preflight-push\.mjs --publish/, "必须发布 local/preflight commit status");
  assert.match(preflight.text, /GH_TOKEN/, "发布 status 必须带 GH_TOKEN");
  assert.match(preflight.text, /github\.event\.inputs\.bypass/, "preflight 必须显式区分事故 bypass 路径");
  assert.match(
    preflight.text,
    /git checkout --detach/,
    "preflight 必须检出精确 PR head（strict 绑定 PR head，不是 merge SHA）",
  );

  const deploy = steps[deployIndex];
  const executed = deploy.text.split(/\r?\n/).filter((line) => !/^\s*#/.test(line));
  const bypass = executed.map((line, index) => ({ line, index })).filter(({ line }) => /--bypass/.test(line));
  const strict = executed
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => /node ops\/run\.mjs deploy prod --yes\s*$/.test(line));
  assert.equal(bypass.length, 1, "deploy.yml 只能保留一处 --bypass");
  assert.equal(strict.length, 1, "deploy.yml 必须保留一处 strict 部署命令");
  assert.match(bypass[0].line, /node ops\/run\.mjs deploy prod --yes --bypass/, "bypass 命令必须与 strict 命令同形");
  const guard = executed.findIndex((line) => /if \[ "\$ALLOW_BYPASS" = "true" \]/.test(line));
  assert.ok(guard >= 0 && guard < bypass[0].index, "--bypass 必须在显式守卫之后");
  const fallback = executed.findIndex((line, index) => index > bypass[0].index && /^\s*else\s*$/.test(line));
  assert.ok(
    fallback > bypass[0].index && fallback < strict[0].index,
    "strict 部署必须是守卫的 else 分支（自动触发永不 bypass）",
  );
  assert.match(
    deploy.text,
    /ALLOW_BYPASS: \$\{\{ github\.event_name == 'workflow_dispatch' && github\.event\.inputs\.bypass == 'true' \}\}/,
    "ALLOW_BYPASS 只能由 workflow_dispatch 且 inputs.bypass == true 打开",
  );

  const otherBypass = steps
    .filter((_, index) => index !== deployIndex)
    .some((step) => step.text.split(/\r?\n/).some((line) => /--bypass/.test(line) && !/^\s*#/.test(line)));
  assert.equal(otherBypass, false, "除部署步骤外任何步骤都不得执行 --bypass");

  const summary = steps.find((step) => /if: failure\(\)/.test(step.text) && /\$GITHUB_STEP_SUMMARY/.test(step.text));
  assert.ok(summary, "失败时必须写 job summary，明确失败原因而不是静默退回 bypass");
  assert.match(summary.text, /strict/i);
  assert.match(summary.text, /bypass/i);
  assert.doesNotMatch(workflow, /continue-on-error:\s*true/, "strict/preflight 步骤不得 continue-on-error");
  assert.match(workflow, /^ {2}statuses: write$/m, "发布 local/preflight 需要 statuses: write 权限");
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
