#!/usr/bin/env node
/**
 * auto-land-and-deploy.mjs —— 具备容错自愈能力的自动化 PR 合入与上线脚本：
 *   1. 网络瞬断自动退避重试 + `gh-git.mjs` 通道兜底；
 *   2. 自动区分阻塞门禁与非阻塞门禁（如 `async-e2e` / `perf telemetry`）；
 *   3. 自动处理 `BEHIND`（`update-branch`）与 `GITHUB_TOKEN` 缺 `workflow` scope（自动切换 `keyring`）；
 *   4. 合入后自动同步 `.wt-deploy` 到 `origin/main` 执行 `ops/run.mjs deploy prod --yes [--bypass]`，
 *      校验 `/api/health` 在线版本并触发 `worktree-gc.mjs --apply --allow-linked-node-modules`。
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";

const NON_BLOCKING_CHECKS = new Set([
  "async-e2e",
  "perf telemetry (302 P95 & Lighthouse, non-blocking)",
  "codex config check (non-blocking)",
  "security (gitleaks + npm audit, non-blocking)",
  "webhook-shortcut",
]);

export function isTransientNetError(text) {
  return /Connection was reset|error connecting to api\.github\.com|stream error|ECONNRESET|ETIMEDOUT|Recv failure/i.test(
    String(text ?? ""),
  );
}

export function needsKeyringFallback(text) {
  return /without [`']?workflow[`']? scope|refusing to allow an OAuth App/i.test(String(text ?? ""));
}

export function classifyPrGateState(pr) {
  if (!pr || pr.state === "MERGED") return { status: "MERGED", failed: [], pending: [] };
  if (pr.state === "CLOSED") return { status: "CLOSED", failed: [], pending: [] };
  if (pr.mergeStateStatus === "DIRTY" || pr.mergeable === "CONFLICTING") {
    return { status: "CONFLICT", failed: [], pending: [] };
  }
  const checks = Array.isArray(pr.statusCheckRollup) ? pr.statusCheckRollup : [];
  const failed = [];
  const pending = [];
  for (const ch of checks) {
    const name = String(ch?.name || ch?.context || "");
    if (!name || NON_BLOCKING_CHECKS.has(name)) continue;
    if (ch.status !== "COMPLETED") {
      pending.push(name);
    } else if (ch.conclusion === "FAILURE" || ch.conclusion === "TIMED_OUT" || ch.conclusion === "CANCELLED") {
      failed.push(name);
    }
  }
  if (failed.length > 0) return { status: "FAILED", failed, pending };
  if (pending.length > 0) return { status: "WAITING", failed: [], pending };
  if (pr.mergeStateStatus === "BEHIND") return { status: "BEHIND", failed: [], pending: [] };
  return { status: "READY", failed: [], pending: [] };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runGh(args, { useKeyring = false } = {}) {
  const env = { ...process.env };
  if (useKeyring) {
    delete env.GITHUB_TOKEN;
    delete env.GH_TOKEN;
  }
  const res = spawnSync("gh", args, { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  return { ok: res.status === 0, stdout: res.stdout ?? "", stderr: res.stderr ?? "", status: res.status ?? 1 };
}

async function runGhResilient(args, { maxAttempts = 4 } = {}) {
  let useKeyring = false;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = runGh(args, { useKeyring });
    if (res.ok) return res;
    if (!useKeyring && needsKeyringFallback(res.stderr)) {
      useKeyring = true;
      continue;
    }
    if (isTransientNetError(res.stderr) && attempt < maxAttempts) {
      await sleep(attempt * 2000);
      continue;
    }
    return res;
  }
  return { ok: false, stdout: "", stderr: "exhausted retries", status: 1 };
}

async function waitAndMergePr(prNumber, { timeoutSec, intervalSec }) {
  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    const view = await runGhResilient([
      "pr",
      "view",
      String(prNumber),
      "--json",
      "state,mergeable,mergeStateStatus,statusCheckRollup",
    ]);
    if (!view.ok) throw new Error(`gh pr view #${prNumber} failed: ${view.stderr.trim()}`);
    const pr = JSON.parse(view.stdout);
    const gate = classifyPrGateState(pr);
    console.log(`[auto-land] PR #${prNumber} -> ${gate.status} (pending=${gate.pending.length})`);

    if (gate.status === "MERGED") return "merged";
    if (gate.status === "CLOSED" || gate.status === "CONFLICT" || gate.status === "FAILED") {
      throw new Error(`PR #${prNumber} stopped at ${gate.status}: ${gate.failed.join(", ")}`);
    }
    if (gate.status === "BEHIND") {
      const upd = await runGhResilient(["pr", "update-branch", String(prNumber)]);
      if (!upd.ok) console.warn(`[auto-land] update-branch #${prNumber} warn: ${upd.stderr.trim()}`);
    } else if (gate.status === "READY") {
      const merged = await runGhResilient(["pr", "merge", String(prNumber), "--admin", "--squash"]);
      if (merged.ok) return "merged";
      if (!isTransientNetError(merged.stderr)) {
        throw new Error(`gh pr merge #${prNumber} failed: ${merged.stderr.trim()}`);
      }
    }
    await sleep(intervalSec * 1000);
  }
  throw new Error(`Timed out waiting for PR #${prNumber} after ${timeoutSec}s`);
}

async function deployOriginMain({ bypass }) {
  const deployDir = ".wt-deploy";
  execFileSync("node", ["ops/scripts/dev/gh-git.mjs", "fetch", "origin", "main"], { stdio: "inherit" });
  if (!existsSync(deployDir)) {
    execFileSync(
      "node",
      ["ops/scripts/dev/worktree-new.mjs", "--dir", deployDir, "--branch", "deploy-prod-main", "--base", "origin/main"],
      { stdio: "inherit" },
    );
  }
  execFileSync("git", ["reset", "--hard", "origin/main"], { cwd: deployDir, stdio: "inherit" });
  const mainSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: deployDir, encoding: "utf8" }).trim();
  const deployArgs = ["ops/run.mjs", "deploy", "prod", "--yes", ...(bypass ? ["--bypass"] : [])];
  execFileSync("node", deployArgs, { cwd: deployDir, stdio: "inherit" });

  for (let i = 1; i <= 3; i++) {
    try {
      const resp = await fetch("https://p.isuyee.com/api/health");
      const health = await resp.json();
      if (health?.status === "ok" && health?.cloudflareVersion?.tag === `gh-${mainSha}`) {
        console.log(
          `[auto-land] Verified prod health: ${health.cloudflareVersion.id} (${health.cloudflareVersion.tag})`,
        );
        return;
      }
    } catch {
      /* retry */
    }
    await sleep(2000);
  }
  throw new Error(`Prod health check did not reflect gh-${mainSha}`);
}

async function main() {
  const args = process.argv.slice(2);
  const prsIdx = args.indexOf("--prs");
  const prNums =
    prsIdx >= 0 && args[prsIdx + 1]
      ? args[prsIdx + 1]
          .split(",")
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isInteger(n) && n > 0)
      : [];
  const doDeploy = args.includes("--deploy");
  const bypass = args.includes("--bypass");
  const doGc = args.includes("--gc");
  const timeoutSec = Number(args[args.indexOf("--timeout-sec") + 1]) || 600;
  const intervalSec = Number(args[args.indexOf("--interval-sec") + 1]) || 20;

  for (const n of prNums) {
    await waitAndMergePr(n, { timeoutSec, intervalSec });
  }
  if (doDeploy) await deployOriginMain({ bypass });
  if (doGc) {
    execFileSync("node", ["ops/scripts/dev/worktree-gc.mjs", "--apply", "--allow-linked-node-modules"], {
      stdio: "inherit",
    });
  }
}

const isDirectCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectCli) {
  main().catch((err) => {
    console.error(`[auto-land] FAILED: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
