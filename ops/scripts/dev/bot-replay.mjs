#!/usr/bin/env node
// ops/scripts/dev/bot-replay.mjs —— #446 验收 2：enforce 档的历史样本回放与误杀率报告。
//
// 样本口径（重要）：取「已产生转化的点击」（conversion_click_context）。这些点击几乎必然是真人，
// 因此 enforce 若把它们判为 Bot，即为**误杀代理指标**。样本量小且偏向已转化流量，报告必须连同
// 样本量一起读，不能当作全站误杀率。
//
// 用法：node ops/scripts/dev/bot-replay.mjs [--limit 500] [--threshold 70] [--out tmp/bot-replay.json]
// 只读：仅 SELECT，不写任何远端数据。
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { pathToFileURL } from "node:url";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const LIMIT = Number(arg("limit", 500));
const THRESHOLD = Number(arg("threshold", 70));
const OUT = arg("out", "tmp/bot-replay.json");

// 1) 把 TS 证据模块打包成可被 Node 直接 import 的 ESM（esbuild 随 vite 已在依赖里）。
mkdirSync("tmp", { recursive: true });
const bundle = "tmp/bot-evidence.bundle.mjs";
execFileSync(
  process.execPath,
  [
    resolve("node_modules/esbuild/bin/esbuild"),
    "src/lib/bot-evidence.ts",
    "--bundle",
    "--format=esm",
    "--platform=node",
    `--outfile=${bundle}`,
  ],
  { stdio: "inherit" },
);
const { evaluateBotEvidence, enforceBotDecision } = await import(pathToFileURL(resolve(bundle)).href);

// 2) 只读取样本与当前 bots 设置。
const wrangler = resolve("node_modules/.bin/" + (process.platform === "win32" ? "wrangler.cmd" : "wrangler"));
const query = (sql) => {
  const out = execFileSync(
    wrangler,
    [
      "d1",
      "execute",
      "keitaro-benchmark-db",
      "--remote",
      "--json",
      "--command",
      process.platform === "win32" ? `"${sql}"` : sql,
    ],
    { encoding: "utf8", shell: process.platform === "win32", timeout: 120000 },
  );
  const s = out.search(/^\s*\[/m);
  if (s < 0) throw new Error("no JSON payload from wrangler");
  return JSON.parse(out.slice(s))[0].results ?? [];
};

const rows = query(
  `SELECT click_id, network_json, client_json FROM conversion_click_context ORDER BY captured_at DESC LIMIT ${LIMIT}`,
);
const settingsRow = query("SELECT value FROM app_settings WHERE key = 'bots'");
const bots = settingsRow[0]?.value ? JSON.parse(settingsRow[0].value) : {};
const evidenceSettings = {
  emptyUaAsBot: bots.emptyUaAsBot ?? false,
  enableUserAgentList: bots.enableUserAgentList ?? true,
  extraSignatures: bots.extraSignatures ?? "",
  enableIpList: bots.enableIpList ?? true,
  extraIpList: bots.extraIpList ?? "",
  enableDatacenterAsnList: bots.enableDatacenterAsnList ?? false,
  customAsnList: bots.customAsnList ?? "",
  enableTrustedBotList: bots.enableTrustedBotList ?? false,
  trustedAsnList: bots.trustedAsnList ?? "",
  trustedIpList: bots.trustedIpList ?? "",
};

// 3) 回放：对每条已转化点击重算证据与 enforce 判定。
const reasons = new Map();
const flagged = [];
let scoreSum = 0;
for (const row of rows) {
  const net = JSON.parse(row.network_json ?? "{}");
  const client = JSON.parse(row.client_json ?? "{}");
  const evidence = evaluateBotEvidence(
    {
      ua: String(client.userAgent ?? ""),
      ip: String(net.ip ?? ""),
      asn: net.asn,
      verifiedBotCategory: net.verifiedBotCategory,
      botScore: net.score,
      botVerified: net.verifiedBot,
      clientTrustScore: net.clientTrustScore,
      tlsVersion: net.tlsVersion,
      clientTcpRtt: net.clientTcpRtt,
      httpProtocol: net.httpProtocol,
      clientAcceptEncoding: net.clientAcceptEncoding,
      acceptLanguageHeader: net.acceptLanguage,
      asOrganization: net.asOrganization,
      secChUa: net.secChUa,
      forwarded: net.ipSource === "click_api_asserted",
    },
    evidenceSettings,
  );
  scoreSum += evidence.score;
  for (const r of evidence.reasons) reasons.set(r, (reasons.get(r) ?? 0) + 1);
  const decision = enforceBotDecision(
    false,
    evidence,
    { evidenceMode: "enforce", evidenceThreshold: THRESHOLD },
    false,
  );
  if (decision.isBot) flagged.push({ clickId: row.click_id, score: evidence.score, reasons: evidence.reasons });
}

const report = {
  generatedAt: new Date().toISOString(),
  sample: "conversion_click_context (clicks that produced a conversion → presumed human)",
  sampleSize: rows.length,
  threshold: THRESHOLD,
  wouldFlag: flagged.length,
  falsePositiveProxyRate: rows.length ? Number((flagged.length / rows.length).toFixed(4)) : null,
  meanScore: rows.length ? Number((scoreSum / rows.length).toFixed(1)) : null,
  reasonHistogram: Object.fromEntries([...reasons.entries()].sort((a, b) => b[1] - a[1])),
  flagged: flagged.slice(0, 50),
  caveat:
    "样本仅覆盖已转化点击且量小，不能外推为全站误杀率；enforce 上线前应在更大的点击样本上复核，并保留 BOT_ENFORCEMENT=off 回退。",
};
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ ...report, flagged: report.flagged.length }, null, 1));
