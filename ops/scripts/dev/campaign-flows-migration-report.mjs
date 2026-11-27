#!/usr/bin/env node
// ops/scripts/dev/campaign-flows-migration-report.mjs —— 0063 共享 Flow 迁移对账。
// 判据（ops/runbook/campaign-flows-migration.md §3）：
//   unlinked=0 且 dupDefault=0 且 dupForced=0 → exit 0（迁移完成，打印明细）
//   unlinked>0（legacy 拥有者存在但无任何关联）或重复 Default/Forced → exit 1（需人工处置）
//   wrangler 调用/解析失败 → exit 2（基础设施错误，不误判为绿）
// 运行前提：CLOUDFLARE_API_TOKEN（最小权限 D1 Read 即可）；大陆出口另需 HTTPS_PROXY。
// 测试注入：CFR_MOCK_ROWS=<json 文件> 时不调 wrangler（CI 永不设置）。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

const DB = "keitaro-benchmark-db";
const MOCK = process.env.CFR_MOCK_ROWS;

// 三条互不依赖的取证合成一次往返：
//   unlinked    = legacy 拥有者非空、却没有任何 campaign_flows 关联的 Flow（回填漏行/关联被删）
//   dupDefault  = 同一 Campaign 内 >1 个 Default（部分唯一索引理应已阻止）
//   dupForced   = 同一 Campaign 内 >1 个 Forced（同上）
//   total       = 关联总数，用于区分「迁移未跑」与「本来就没有 legacy Flow」
const SQL = `SELECT
  (SELECT COUNT(*) FROM flows f
     WHERE f.campaign_id IS NOT NULL AND f.campaign_id <> ''
       AND NOT EXISTS (SELECT 1 FROM campaign_flows cf WHERE cf.flow_id = f.id)) AS unlinked,
  (SELECT COUNT(*) FROM (
     SELECT campaign_id FROM campaign_flows WHERE is_default = 1
     GROUP BY campaign_id HAVING COUNT(*) > 1)) AS dupDefault,
  (SELECT COUNT(*) FROM (
     SELECT campaign_id FROM campaign_flows WHERE is_default = 2
     GROUP BY campaign_id HAVING COUNT(*) > 1)) AS dupForced,
  (SELECT COUNT(*) FROM campaign_flows) AS total,
  (SELECT COUNT(*) FROM flows WHERE campaign_id IS NOT NULL AND campaign_id <> '') AS legacyTotal`;

function remoteRow() {
  if (MOCK) {
    const raw = JSON.parse(readFileSync(MOCK, "utf8"));
    const entry = Array.isArray(raw) ? raw[0] : raw;
    return entry;
  }
  // Windows 走 .cmd shim + shell（SQL 含空格须加引号拼接）；POSIX 直连 bin、参数数组免 shell。
  const bin = resolve("node_modules/.bin/" + (process.platform === "win32" ? "wrangler.cmd" : "wrangler"));
  const query = SQL.replaceAll("\n", " ");
  const args = [
    "d1",
    "execute",
    DB,
    "--remote",
    "--json",
    "--command",
    process.platform === "win32" ? `"${query}"` : query,
  ];
  const r =
    process.platform === "win32"
      ? spawnSync(bin, args, { encoding: "utf8", shell: true })
      : spawnSync(bin, args, { encoding: "utf8" });
  if (r.status !== 0) {
    console.error(
      `[cf-report] wrangler d1 execute 失败（exit ${r.status}，远程不可达或 token 无权限）:\n${r.stdout || ""}${r.stderr || ""}`,
    );
    process.exit(2);
  }
  const out = r.stdout || "";
  const matched = out.match(/\[[\s\S]*\]/);
  if (!matched) {
    console.error("[cf-report] 无法从 wrangler 输出解析 JSON payload（输出前 500 字符）：\n" + out.slice(0, 500));
    process.exit(2);
  }
  try {
    const payload = JSON.parse(matched[0]);
    return Array.isArray(payload) ? payload[0] : payload;
  } catch (error) {
    console.error("[cf-report] JSON 解析失败：" + error.message);
    process.exit(2);
  }
}

const payload = remoteRow();
if (!payload || payload.success === false) {
  console.error("[cf-report] 查询未成功：" + JSON.stringify(payload?.errors ?? payload).slice(0, 500));
  process.exit(2);
}
const row = (payload.results ?? [])[0];
if (!row) {
  console.error("[cf-report] 查询无结果行，无法判定");
  process.exit(2);
}

const unlinked = Number(row.unlinked);
const dupDefault = Number(row.dupDefault);
const dupForced = Number(row.dupForced);
const total = Number(row.total);
const legacyTotal = Number(row.legacyTotal);

console.log(
  `[cf-report] legacy Flows ${legacyTotal} 条，campaign_flows 关联 ${total} 条，` +
    `未关联 ${unlinked}，重复 Default ${dupDefault}，重复 Forced ${dupForced}`,
);

const problems = [];
if (unlinked > 0) problems.push(`${unlinked} 条 legacy Flow 没有任何 campaign_flows 关联（回填漏行或被删）`);
if (dupDefault > 0) problems.push(`${dupDefault} 个 Campaign 存在重复 Default`);
if (dupForced > 0) problems.push(`${dupForced} 个 Campaign 存在重复 Forced`);
if (problems.length) {
  console.error(
    "[cf-report] FAIL：\n  - " + problems.join("\n  - ") + "\n处置见 ops/runbook/campaign-flows-migration.md §4。",
  );
  process.exit(1);
}
console.log("[cf-report] OK：每条 legacy Flow 均有关联，Default/Forced 唯一性成立。");
process.exit(0);
