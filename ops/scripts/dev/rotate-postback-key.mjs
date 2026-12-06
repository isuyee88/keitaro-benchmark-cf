#!/usr/bin/env node
// rotate-postback-key.mjs —— 全局 POSTBACK_KEY 可用性工具（用户 2026-12-06）：
// 生成 10–24 位纯 [A-Za-z0-9] 密钥（无破折号/下划线），可选经 `wrangler secret put` 写入生产 secret。
// 用法：
//   node rotate-postback-key.mjs            仅生成并打印（dry-run，不写任何东西）
//   node rotate-postback-key.mjs --set      生成 + 写入（需本机已配置 Cloudflare 凭据）
//   node rotate-postback-key.mjs --len 16   指定长度(10-24，默认 20)
// 注意：明文只打印一次；本脚本不改非 POSTBACK_KEY 的任何 secret，也不触碰每 Network 密钥。
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const args = process.argv.slice(2);
const doSet = args.includes("--set");
const lenIdx = args.indexOf("--len");
const requested = lenIdx >= 0 ? Number(args[lenIdx + 1]) : 20;
const LEN = Number.isFinite(requested) ? Math.max(10, Math.min(24, Math.floor(requested))) : 20;

const bytes = randomBytes(LEN);
let key = "";
for (let i = 0; i < LEN; i++) key += ALPHABET[bytes[i] % ALPHABET.length];

console.log(`POSTBACK_KEY (${LEN} chars, [A-Za-z0-9]):`);
console.log(key);
console.log("\nSave it now — it will not be shown again.");

if (!doSet) {
  console.log("\nDry-run: nothing written. Re-run with --set to write via `wrangler secret put POSTBACK_KEY`.");
  process.exit(0);
}

console.log("\nRunning: npx wrangler secret put POSTBACK_KEY (value via stdin) …");
const r = spawnSync(process.platform === "win32" ? "npx.cmd" : "npx", ["wrangler", "secret", "put", "POSTBACK_KEY"], {
  input: key + "\n",
  stdio: ["pipe", "inherit", "inherit"],
  encoding: "utf8",
});
if (r.status !== 0) {
  console.error(`\nwrangler secret put failed (exit ${r.status ?? "?"}). Secret not changed.`);
  process.exit(r.status ?? 1);
}
console.log(`\nOK: POSTBACK_KEY rotated to a ${LEN}-char alnum key. Old value replaced once deployed.`);
