#!/usr/bin/env node
// Fast checks are cached by exact HEAD/tree; stage verification and deployment also run locally.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { LOCAL_CHECKS, validReceipt } from "./preflight-evidence.mjs";

function output(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.status !== 0)
    throw new Error(`${command} failed (exit ${result.status}): ${result.stderr || result.error?.message || ""}`);
  return result.stdout.trim();
}
function run(command, args, env = process.env) {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    env,
    shell: process.platform === "win32" && ["npm", "npx"].includes(command),
  });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed (exit ${result.status})`);
}
function requireClean() {
  if (output("git", ["status", "--porcelain", "--untracked-files=normal"])) {
    throw new Error("Commit or preserve worktree changes before certifying this exact HEAD.");
  }
}
function tryExit(command, args) {
  // 非抛出式退出：用于删除判定的只读 git 探测，失败当作“无法判定/未合并”。
  const result = spawnSync(command, args, { encoding: "utf8" });
  return { exitCode: result.status, stdout: String(result.stdout ?? "").trim() };
}
function integrationBranch() {
  // 已合并判定以 main 为准；若本地/远端都没有 main，退回当前检出分支，最后兜底 main。
  for (const ref of ["refs/heads/main", "refs/remotes/origin/main", "refs/heads/master"]) {
    if (tryExit("git", ["rev-parse", "--verify", ref]).exitCode === 0) return ref;
  }
  const current = tryExit("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (current.exitCode === 0 && current.stdout && current.stdout !== "HEAD") return `refs/heads/${current.stdout}`;
  return "refs/heads/main";
}
function deletedRefsMerged(refs, integration) {
  // 仅当被删 ref 是分支且其指向的提交已是 integration 的祖先，才视为“已合并”。
  for (const ref of refs) {
    if (!ref.remoteRef.startsWith("refs/heads/") || !/^[0-9a-f]{40}$/i.test(ref.remoteOid)) return false;
    if (tryExit("git", ["merge-base", "--is-ancestor", ref.remoteOid, integration]).exitCode !== 0) return false;
  }
  return refs.length > 0;
}
function readHookRefs() {
  // 钩子经 stdin 传入 ref 更新行；无管道/TTY（例如独立 CLI）视为不可判定，保持现有检查。
  if (process.stdin.isTTY) return "";
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}
function deleteOnlyPushRefs() {
  const lines = readHookRefs()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  if (lines.length === 0) return null;
  const refs = [];
  for (const line of lines) {
    const parts = line.split(/\s+/);
    if (parts.length < 4) return null;
    const [localRef, localOid, remoteRef, remoteOid] = parts;
    refs.push({
      localRef,
      localOid,
      remoteRef,
      remoteOid,
      isDeletion: localRef === "(delete)" || /^0{40}$/.test(localOid),
    });
  }
  if (!refs.every((ref) => ref.isDeletion)) return null;
  return refs;
}
function isDeletedMergedPush() {
  const refs = deleteOnlyPushRefs();
  if (!refs) return false;
  return deletedRefsMerged(refs, integrationBranch());
}
function readReceipt(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}
function archiveReceipt(path, head, tree) {
  const receipt = readReceipt(path);
  if (!validReceipt(receipt, head, tree)) throw new Error("Cannot archive missing or stale local preflight evidence.");
  const common = resolve(output("git", ["rev-parse", "--git-common-dir"]));
  const directory = join(common, "local-release-evidence", head);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "preflight.json"), JSON.stringify(receipt, null, 2) + "\n");
}
try {
  const flags = new Set(process.argv.slice(2));
  for (const flag of flags)
    if (!["--full", "--e2e", "--publish", "--publish-after-push"].includes(flag))
      throw new Error(`Unknown option: ${flag}`);
  if ((flags.has("--publish") || flags.has("--publish-after-push")) && flags.size > 1)
    throw new Error("--publish cannot be combined with --full or --e2e.");
  process.chdir(output("git", ["rev-parse", "--show-toplevel"]));
  const head = output("git", ["rev-parse", "HEAD"]);
  const tree = output("git", ["rev-parse", "HEAD^{tree}"]);
  const path = output("git", ["rev-parse", "--git-path", "local-preflight.json"]);
  requireClean();
  if (flags.has("--publish") || flags.has("--publish-after-push")) {
    if (!validReceipt(readReceipt(path), head, tree))
      throw new Error("Missing or stale local preflight receipt; run preflight first.");
    archiveReceipt(path, head, tree);
    if (flags.has("--publish-after-push")) {
      // pre-push 钩子在 push 成功前运行，没有 post-push 钩子；等远端出现该 HEAD 再发布，
      // 最多给 75 s 窗口。远端始终没有该 SHA（push 失败/被拒）则不发布。
      const remote = output("git", ["remote"]).split(/\r?\n/)[0] || "origin";
      const deadline = Date.now() + Number(process.env.PREFLIGHT_PUBLISH_WAIT_MS ?? 75_000);
      let seen = false;
      while (Date.now() < deadline) {
        const refs = spawnSync("git", ["ls-remote", "--heads", remote], { encoding: "utf8" });
        if (refs.status === 0 && refs.stdout.includes(head)) {
          seen = true;
          break;
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
      }
      if (!seen) throw new Error(`Remote ${remote} never advertised ${head}; local/preflight not published.`);
    }
    output("gh", [
      "api",
      "--method",
      "POST",
      `repos/{owner}/{repo}/statuses/${head}`,
      "-f",
      "state=success",
      "-f",
      "context=local/preflight",
      "-f",
      "description=Local lint, typecheck, unit, script and Codex policy checks passed",
    ]);
    console.log(`[preflight] Published local/preflight success for ${head}`);
  } else {
    const covered = validReceipt(readReceipt(path), head, tree);
    // 只删除已合并 ref 的 push 未上传任何内容，且当前 HEAD 已有收据：跳过重型检查，
    // 但仍按精确 HEAD 归档收据，保持发布证据一致。--full/--e2e/收据缺失/内容推送都不跳过。
    const deleteOnlyMerged = covered && !flags.has("--full") && !flags.has("--e2e") && isDeletedMergedPush();
    if (deleteOnlyMerged) {
      console.log(
        `[preflight] Delete-only push of merged refs from receipt-covered HEAD ${head}; skipping heavy checks`,
      );
    } else if (flags.has("--full") || !covered) {
      if (existsSync(path)) unlinkSync(path);
      // #331/本机：真实远端冒烟测试移出 preflight scripts（网络抖动会拖慢并抖动）。deploy/verify 边界仍跑。
      // 显式设 PREFLIGHT_LIVE_SMOKE=1 才纳入（不减弱 deploy 门禁）。
      const LIVE_SMOKE_TESTS = new Set([
        "ops/scripts/dev/cloudflare-readonly.test.mjs",
        "ops/scripts/dev/codex-mcp-smoke.test.mjs",
        "ops/scripts/dev/prod-smoke.test.mjs",
        "ops/scripts/dev/prod-verify.test.mjs",
        "ops/scripts/dev/worker-domain-reconcile.test.mjs",
      ]);
      const includeLiveSmoke = process.env.PREFLIGHT_LIVE_SMOKE === "1";
      const scripts = readdirSync("ops/scripts", { recursive: true })
        .filter((path) => path.endsWith(".test.mjs"))
        .sort()
        .map((path) => join("ops/scripts", path))
        .filter((path) => includeLiveSmoke || !LIVE_SMOKE_TESTS.has(path));
      const commands = {
        lint: [["npm", ["run", "lint"]]],
        typecheck: [["npm", ["run", "typecheck"]]],
        unit: [["npm", ["test"]]],
        // #450：限制并发，避免 40+ 文件同时 spawn 子进程导致超时假红。
        scripts: [[process.execPath, ["--test", "--test-concurrency=4", ...scripts]]],
        codex: [["npm", ["run", "check:codex"]]],
      };
      const checks = LOCAL_CHECKS.map((name) => {
        const start = Date.now();
        for (const [command, args] of commands[name]) run(command, args);
        console.log(`[preflight] PASS ${name}`);
        return { name, status: 0, ms: Date.now() - start };
      });
      requireClean();
      if (output("git", ["rev-parse", "HEAD"]) !== head) throw new Error("HEAD changed while checks were running.");
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify({ version: 1, head, tree, checks, at: new Date().toISOString() }, null, 2));
    } else {
      console.log(`[preflight] Reusing successful local checks for unchanged HEAD ${head}`);
    }
    archiveReceipt(path, head, tree);
    if (flags.has("--e2e")) {
      run("npm", ["run", "build"]);
      run("npm", ["run", "check:bundle"]);
      const env = { ...process.env };
      for (const key of ["NO_PROXY", "no_proxy"]) {
        env[key] = [...new Set([...(env[key] ?? "").split(","), "localhost", "127.0.0.1", "::1"].filter(Boolean))].join(
          ",",
        );
      }
      run("npx", ["playwright", "test"], env);
    }
    console.log("[preflight] Local gate passed. After push: node ops/scripts/dev/preflight-push.mjs --publish");
  }
} catch (error) {
  console.error(`[preflight] FAIL: ${error.message}`);
  process.exitCode = 1;
}
