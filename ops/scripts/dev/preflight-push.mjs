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
    if (flags.has("--full") || !validReceipt(readReceipt(path), head, tree)) {
      if (existsSync(path)) unlinkSync(path);
      const scripts = readdirSync("ops/scripts", { recursive: true })
        .filter((path) => path.endsWith(".test.mjs"))
        .sort()
        .map((path) => join("ops/scripts", path));
      const commands = {
        lint: [["npm", ["run", "lint"]]],
        typecheck: [["npm", ["run", "typecheck"]]],
        unit: [["npm", ["test"]]],
        scripts: [[process.execPath, ["--test", ...scripts]]],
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
