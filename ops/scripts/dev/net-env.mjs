// ops/scripts/dev/net-env.mjs
// 统一的网络传输配置与本机工具规范路径（避免 npx / .cmd shim / HTTP CONNECT 7897 断流问题）。
import { existsSync, mkdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { resolve } from "node:path";

export const DEFAULT_SOCKS_PROXY = "socks5h://127.0.0.1:7897";
export const GITHUB_REPO_SLUG = "isuyee88/keitaro-benchmark-cf";
export const GITHUB_HTTPS_URL = `https://github.com/${GITHUB_REPO_SLUG}.git`;
export const GITHUB_SSH_443_URL = `ssh://git@ssh.github.com:443/${GITHUB_REPO_SLUG}.git`;

/**
 * 规范工具路径：直接调用 node_modules 下的 ESM/JS 入口，绕过 Windows .cmd shim 与 DEP0190。
 */
export function resolveToolPaths(rootDir = process.cwd()) {
  return {
    wranglerBin: resolve(rootDir, "node_modules/wrangler/bin/wrangler.js"),
    vitestBin: resolve(rootDir, "node_modules/vitest/vitest.mjs"),
    playwrightBin: resolve(rootDir, "node_modules/@playwright/test/cli.js"),
    sshKeyPath: resolve(homedir(), ".ssh/github_dsh"),
    tmpGhCacheDir: resolve(tmpdir(), "keitaro-gh-cache"),
    tmpExportDir: resolve(tmpdir(), "keitaro-d1-exports"),
  };
}

/**
 * 解析 GitHub 代理地址：
 * - 显式传 GITHUB_PROXY_URL="" 或 "none" 表示直连；
 * - 否则优先 GITHUB_PROXY_URL，其次将 http://127.0.0.1:7897 规范为 socks5h://127.0.0.1:7897
 *   （实测本机 7897 HTTP CONNECT 对 GitHub 稳定触发 OpenSSL unexpected eof，socks5h+HTTP/1.1 1.3s 稳定）。
 */
export function resolveGitHubProxy(env = process.env) {
  const raw = env.GITHUB_PROXY_URL ?? env.PROXY_URL;
  if (raw !== undefined) {
    const trimmed = String(raw).trim();
    if (!trimmed || trimmed.toLowerCase() === "none") return "";
    if (trimmed === "http://127.0.0.1:7897") return DEFAULT_SOCKS_PROXY;
    return trimmed;
  }
  return DEFAULT_SOCKS_PROXY;
}

/**
 * 生成可靠的 Git HTTPS -c 参数数组：
 * - 强制 HTTP/1.1 + openssl
 * - 显式覆盖 .git/config 中的 http.proxy / https.proxy
 * - 可选注入 GITHUB_classicPCtoken（仅内存传参，不落盘）
 */
export function buildGitHttpsArgs({ proxy = resolveGitHubProxy(), workflowToken = "" } = {}) {
  const args = [
    "-c",
    "http.version=HTTP/1.1",
    "-c",
    "http.sslBackend=openssl",
    "-c",
    `http.proxy=${proxy}`,
    "-c",
    `https.proxy=${proxy}`,
  ];
  if (workflowToken) {
    const basic = Buffer.from(`x-access-token:${workflowToken}`, "utf8").toString("base64");
    args.push("-c", `http.https://github.com/.extraheader=Authorization: Basic ${basic}`);
  }
  return args;
}

/**
 * 生成可靠的 Git SSH (443 端口) 环境变量，用于 HTTPS 不可用时的兜底通道。
 */
export function buildGitSshEnv(env = process.env, rootDir = process.cwd()) {
  const { sshKeyPath } = resolveToolPaths(rootDir);
  if (!existsSync(sshKeyPath)) {
    throw new Error(`未找到 GitHub SSH 私钥: ${sshKeyPath}`);
  }
  const normalizedKey = sshKeyPath.replace(/\\/g, "/");
  return {
    ...env,
    GIT_SSH_COMMAND: `ssh -i "${normalizedKey}" -p 443 -o BatchMode=yes -o ConnectTimeout=10`,
  };
}

/**
 * 生成 gh CLI 可靠环境变量：
 * - 走 socks5h://127.0.0.1:7897（实测比直连快 2x，且避免 blob 日志下载 TLS 超时）
 * - 将 LOCALAPPDATA 指向仓内 tmp/gh-cache，避免 Windows 沙箱下写用户目录报 Access is denied。
 */
export function buildGhEnv(env = process.env, rootDir = process.cwd()) {
  const { tmpGhCacheDir } = resolveToolPaths(rootDir);
  mkdirSync(tmpGhCacheDir, { recursive: true });
  const proxy = resolveGitHubProxy(env);
  const next = {
    ...env,
    LOCALAPPDATA: tmpGhCacheDir,
  };
  if (proxy) {
    next.HTTPS_PROXY = proxy;
    next.HTTP_PROXY = proxy;
  }
  return next;
}
