import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import { parseD1ExportArgs } from "./d1-export.mjs";
import {
  DEFAULT_SOCKS_PROXY,
  buildGhEnv,
  buildGitHttpsArgs,
  resolveGitHubProxy,
  resolveToolPaths,
} from "./net-env.mjs";

test("resolveGitHubProxy normalizes http://127.0.0.1:7897 to socks5h://127.0.0.1:7897", () => {
  assert.equal(resolveGitHubProxy({}), DEFAULT_SOCKS_PROXY);
  assert.equal(resolveGitHubProxy({ PROXY_URL: "http://127.0.0.1:7897" }), DEFAULT_SOCKS_PROXY);
  assert.equal(resolveGitHubProxy({ GITHUB_PROXY_URL: "none" }), "");
  assert.equal(resolveGitHubProxy({ GITHUB_PROXY_URL: "" }), "");
  assert.equal(resolveGitHubProxy({ GITHUB_PROXY_URL: "socks5h://127.0.0.1:1080" }), "socks5h://127.0.0.1:1080");
});

test("buildGitHttpsArgs enforces HTTP/1.1, openssl, proxy, and optional workflow extraheader", () => {
  const args = buildGitHttpsArgs({ proxy: DEFAULT_SOCKS_PROXY, workflowToken: "tok123" });
  assert.ok(args.includes("http.version=HTTP/1.1"));
  assert.ok(args.includes("http.sslBackend=openssl"));
  assert.ok(args.includes(`http.proxy=${DEFAULT_SOCKS_PROXY}`));
  assert.ok(args.includes(`https.proxy=${DEFAULT_SOCKS_PROXY}`));
  const expectedB64 = Buffer.from("x-access-token:tok123", "utf8").toString("base64");
  assert.ok(args.includes(`http.https://github.com/.extraheader=Authorization: Basic ${expectedB64}`));
});

test("resolveToolPaths returns canonical JS entrypoints under rootDir", () => {
  const paths = resolveToolPaths("/repo");
  assert.equal(paths.wranglerBin, resolve("/repo", "node_modules/wrangler/bin/wrangler.js"));
  assert.equal(paths.vitestBin, resolve("/repo", "node_modules/vitest/vitest.mjs"));
  assert.equal(paths.playwrightBin, resolve("/repo", "node_modules/@playwright/test/cli.js"));
  assert.equal(paths.tmpGhCacheDir, resolve(tmpdir(), "keitaro-gh-cache"));
  assert.equal(paths.tmpExportDir, resolve(tmpdir(), "keitaro-d1-exports"));
});

test("buildGhEnv sets tmpdir LOCALAPPDATA and socks5h HTTPS_PROXY", () => {
  const env = buildGhEnv({}, process.cwd());
  assert.equal(env.HTTPS_PROXY, DEFAULT_SOCKS_PROXY);
  assert.equal(env.LOCALAPPDATA, resolve(tmpdir(), "keitaro-gh-cache"));
});

test("parseD1ExportArgs builds canonical wrangler d1 export args", () => {
  const fixedDate = new Date(2026, 11, 3, 16, 5, 9);
  const parsed = parseD1ExportArgs(["--local", "--no-data"], "/repo", fixedDate);
  assert.equal(parsed.help, false);
  assert.equal(parsed.mode, "local");
  assert.equal(
    parsed.output,
    resolve(tmpdir(), "keitaro-d1-exports", "d1-keitaro-benchmark-db-local-20261203-160509.sql"),
  );
  assert.deepEqual(parsed.wranglerArgs, [
    resolve("/repo", "node_modules/wrangler/bin/wrangler.js"),
    "d1",
    "export",
    "keitaro-benchmark-db",
    "--local",
    "--output",
    parsed.output,
    "--no-data",
  ]);
});
