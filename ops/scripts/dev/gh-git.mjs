#!/usr/bin/env node
// ops/scripts/dev/gh-git.mjs
// 统一、可靠的 GitHub Git/CLI 传输入口：
//   - 主通道：HTTPS + HTTP/1.1 + OpenSSL + socks5h://127.0.0.1:7897（实测 ~1.3s）
//   - 兜底通道：SSH over 443 (ssh.github.com:443 + ~/.ssh/github_dsh)（实测 ~3.1s）
//   - 工作流变更推送：自动检测 .github/workflows/ 变更并按需注入 GITHUB_classicPCtoken（仅内存）
//   - gh CLI：自动设置 HTTPS_PROXY=socks5h://127.0.0.1:7897 与仓内 tmp/gh-cache 避开沙箱权限问题
//
// 用法：
//   node ops/scripts/dev/gh-git.mjs probe
//   node ops/scripts/dev/gh-git.mjs push [git push 参数...] [--workflow-token]
//   node ops/scripts/dev/gh-git.mjs pull [git pull 参数...]
//   node ops/scripts/dev/gh-git.mjs fetch [git fetch 参数...]
//   node ops/scripts/dev/gh-git.mjs ls-remote [git ls-remote 参数...]
//   node ops/scripts/dev/gh-git.mjs run-log <run-id> [--failed] [--job <job-id>]
//   node ops/scripts/dev/gh-git.mjs gh <gh 参数...>

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  GITHUB_SSH_443_URL,
  buildGhEnv,
  buildGitHttpsArgs,
  buildGitSshEnv,
  resolveGitHubProxy,
  resolveToolPaths,
} from "./net-env.mjs";

function runCmd(cmd, args, { env = process.env, capture = false } = {}) {
  const start = Date.now();
  const res = spawnSync(cmd, args, {
    env,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    shell: false,
    windowsHide: true,
  });
  return {
    ok: res.status === 0,
    status: res.status ?? 1,
    elapsedMs: Date.now() - start,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function hasOutgoingWorkflowChanges() {
  for (const range of ["@{u}..HEAD", "origin/main..HEAD"]) {
    try {
      const out = execFileSync("git", ["diff", "--name-only", range], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
      return out.split(/\r?\n/).some((line) => line.startsWith(".github/workflows/"));
    } catch {
      /* 新分支尚无 @{u}，回退到 origin/main..HEAD */
    }
  }
  return false;
}

function runGitWithFallback(subcmd, rawArgs) {
  const args = [...rawArgs];
  const wantWorkflowToken = args.includes("--workflow-token");
  const cleanArgs = args.filter((a) => a !== "--workflow-token");
  const needsWorkflowScope = subcmd === "push" && (wantWorkflowToken || hasOutgoingWorkflowChanges());
  const workflowToken = needsWorkflowScope ? process.env.GITHUB_classicPCtoken || "" : "";

  if (needsWorkflowScope && !workflowToken) {
    console.warn(
      "[gh-git] 检测到 .github/workflows/ 变更但未设置 GITHUB_classicPCtoken；若 PAT 无 workflow scope，HTTPS 推送可能被拒，届时将自动尝试 SSH-443。",
    );
  }

  const proxy = resolveGitHubProxy();
  const httpsArgs = [...buildGitHttpsArgs({ proxy, workflowToken }), subcmd, ...cleanArgs];
  console.log(`[gh-git] 主通道 HTTPS (HTTP/1.1 + ${proxy || "direct"}) -> git ${subcmd} ${cleanArgs.join(" ")}`);
  const primary = runCmd("git", httpsArgs);
  if (primary.ok) {
    console.log(`[gh-git] 主通道成功 (${primary.elapsedMs}ms)`);
    return 0;
  }

  console.warn(`[gh-git] 主通道失败 (exit=${primary.status}, ${primary.elapsedMs}ms)，尝试兜底通道 SSH-443...`);
  const { sshKeyPath } = resolveToolPaths();
  if (!existsSync(sshKeyPath)) {
    console.error(`[gh-git] 无可用 SSH 私钥 (${sshKeyPath})，放弃兜底。`);
    return primary.status;
  }

  const sshEnv = buildGitSshEnv(process.env);
  const rewrittenArgs = cleanArgs.map((a) => (a === "origin" ? GITHUB_SSH_443_URL : a));
  if (
    rewrittenArgs.length === 0 ||
    (subcmd === "push" && !rewrittenArgs.some((a) => a.includes("://") || a === GITHUB_SSH_443_URL))
  ) {
    rewrittenArgs.unshift(GITHUB_SSH_443_URL);
  }
  const fallback = runCmd("git", [subcmd, ...rewrittenArgs], { env: sshEnv });
  if (fallback.ok) {
    console.log(`[gh-git] 兜底通道 SSH-443 成功 (${fallback.elapsedMs}ms)`);
    // 2026-12-06 实测：用 URL（而非 remote 名）fetch 只会写 FETCH_HEAD，**不会**更新
    // refs/remotes/origin/<branch>；而 module-deliver 的 baseline 用 `HEAD..origin/main` 判落后，
    // 于是「实际落后」被误判为「最新」，PR 基于旧 main 提交、merge-when-ready 也可能卡住。
    // 这里把 FETCH_HEAD 同步到远端跟踪引用，保证后续判定基于真实远端。
    if (subcmd === "fetch") {
      // 参数形如 `fetch origin main`：必须取**最后一个**位置参数作为分支名，
      // 否则会把 remote 名（origin）当成分支，写出 refs/remotes/origin/origin 这种脏引用（2026-12-06 实测）。
      const positional = cleanArgs.filter((a) => !a.startsWith("-"));
      const branch = positional.length > 1 ? positional[positional.length - 1] : positional[0];
      if (branch && /^[A-Za-z0-9._/-]+$/.test(branch)) {
        const synced = runCmd("git", ["update-ref", `refs/remotes/origin/${branch}`, "FETCH_HEAD"], { capture: true });
        console.log(
          synced.ok
            ? `[gh-git] 已同步 refs/remotes/origin/${branch} <- FETCH_HEAD`
            : `[gh-git] 同步 refs/remotes/origin/${branch} 失败（忽略）：${synced.stderr.trim().slice(-200)}`,
        );
      }
    }
    return 0;
  }
  console.error(`[gh-git] 兜底通道 SSH-443 同样失败 (exit=${fallback.status})`);
  return fallback.status;
}

function runProbe() {
  const proxy = resolveGitHubProxy();
  const { sshKeyPath } = resolveToolPaths();
  const results = [];

  // 1. HTTPS + HTTP/1.1 + socks5h (使用 inherit 避免 Windows 沙箱 piped stdio EPERM)
  console.log(`\n[1/4] 探测 HTTPS HTTP/1.1 + ${proxy || "direct"}...`);
  const httpsArgs = [...buildGitHttpsArgs({ proxy }), "ls-remote", "origin", "HEAD"];
  const r1 = runCmd("git", httpsArgs);
  results.push({ channel: `HTTPS HTTP/1.1 + ${proxy || "direct"}`, ok: r1.ok, ms: r1.elapsedMs });

  // 2. SSH over 443
  if (existsSync(sshKeyPath)) {
    const key = sshKeyPath.replace(/\\/g, "/");
    console.log("\n[2/4] 探测 SSH over 443 (ssh.github.com)...");
    const r2 = runCmd("ssh", [
      "-i",
      key,
      "-p",
      "443",
      "-T",
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=8",
      "git@ssh.github.com",
    ]);
    // GitHub SSH 认证成功固定返回 exit 1 ("successfully authenticated, but GitHub does not provide shell access")
    results.push({ channel: "SSH over 443 (ssh.github.com)", ok: r2.status === 1, ms: r2.elapsedMs });

    console.log("\n[3/4] 探测 SSH over 22 (github.com)...");
    const r3 = runCmd("ssh", ["-i", key, "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "git@github.com"]);
    results.push({ channel: "SSH over 22 (github.com)", ok: r3.status === 1, ms: r3.elapsedMs });
  } else {
    results.push({ channel: "SSH", ok: false, ms: 0 });
  }

  // 4. gh CLI via socks5h
  const ghEnv = buildGhEnv(process.env);
  console.log(`\n[4/4] 探测 gh CLI (${ghEnv.HTTPS_PROXY || "direct"})...`);
  const r4 = runCmd("gh", ["api", "user", "--jq", ".login"], { env: ghEnv });
  results.push({ channel: `gh CLI (${ghEnv.HTTPS_PROXY || "direct"})`, ok: r4.ok, ms: r4.elapsedMs });

  console.log("\n=== GitHub 连接探测汇总 ===");
  for (const row of results) {
    console.log(`${row.ok ? "[PASS]" : "[FAIL]"} ${row.channel} (${row.ms}ms)`);
  }
  return results.some((r) => r.ok) ? 0 : 1;
}

function main() {
  const [subcmd, ...rest] = process.argv.slice(2);
  if (!subcmd || subcmd === "--help" || subcmd === "-h") {
    console.log(`用法:
  node ops/scripts/dev/gh-git.mjs probe
  node ops/scripts/dev/gh-git.mjs push [git push 参数...] [--workflow-token]
  node ops/scripts/dev/gh-git.mjs pull [git pull 参数...]
  node ops/scripts/dev/gh-git.mjs fetch [git fetch 参数...]
  node ops/scripts/dev/gh-git.mjs ls-remote [git ls-remote 参数...]
  node ops/scripts/dev/gh-git.mjs run-log <run-id> [--failed] [--job <id>]
  node ops/scripts/dev/gh-git.mjs gh <gh 参数...>`);
    process.exit(0);
  }

  if (subcmd === "probe") {
    process.exit(runProbe());
  }
  if (["push", "pull", "fetch", "ls-remote"].includes(subcmd)) {
    process.exit(runGitWithFallback(subcmd, rest));
  }
  if (subcmd === "run-log") {
    const runId = rest[0];
    if (!runId) {
      console.error("[gh-git] run-log 需要 <run-id>");
      process.exit(2);
    }
    const ghArgs = ["run", "view", runId];
    const hasFailed = rest.includes("--failed");
    const jobIdx = rest.indexOf("--job");
    if (jobIdx !== -1 && rest[jobIdx + 1]) {
      ghArgs.push("--job", rest[jobIdx + 1]);
    }
    ghArgs.push(hasFailed ? "--log-failed" : "--log");
    const r = runCmd("gh", ghArgs, { env: buildGhEnv(process.env) });
    process.exit(r.status);
  }
  if (subcmd === "gh") {
    const r = runCmd("gh", rest, { env: buildGhEnv(process.env) });
    process.exit(r.status);
  }

  console.error(`[gh-git] 未知子命令: ${subcmd}`);
  process.exit(2);
}

main();
