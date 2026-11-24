// analyze.mjs —— Task 14：结果分析与 RTT 判据（只做统计，不下"分离/阈值"结论）。
// 读取 bot-lab-results.jsonl（schema 唯一来源 = run-local.mjs 的 validateRecord / makeRecord），
// 按 (client, network) 分组统计：
//   - count / ok / skipped / error 计数（skipped/error 不计入时序统计，只计数）；
//   - nav.ttfb、ping.min、rttDiffMs、rttRatio 的 p50/p95（仅统计 status==="ok" 且值为有限数的样本）；
//   - colo distinct 计数与稳定性（出现最多的 colo 占比）。
// rttDiffMs/rttRatio 复用 run-local.mjs 的 edgeRttMs/computeRtt：
//   HTTP/3 或 clientTcpRtt 缺失/为 0 时回退 clientQuicRtt；clientTcpRtt=0 从不作为真实 RTT 参与。
// 本脚本无网络请求，不打印代理端点/凭据。
//
// 用法：
//   node ops/scripts/dev/bot-lab/analyze.mjs <jsonl> [out-json] [out-md]
//   （out-json/out-md 缺省 = <jsonl 同目录>/rtt-report.json 与 rtt-report.md）

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { CLIENTS, NETWORKS, computeRtt } from "./run-local.mjs";

const round1 = (n) => Math.round(n * 10) / 10;
const round3 = (n) => Math.round(n * 1000) / 1000;

export function parseArgs(argv) {
  const out = { jsonl: null, outJson: null, outMd: null, help: false, usage: false };
  const positional = [];
  for (const a of argv) {
    if (a === "--help" || a === "-h") out.help = true;
    else if (a.startsWith("-")) throw new Error(`unknown argument "${a}"`);
    else positional.push(a);
  }
  if (positional.length === 0) {
    out.usage = true;
  } else if (positional.length > 3) {
    throw new Error("too many positional arguments (expected <jsonl> [out-json] [out-md])");
  } else {
    [out.jsonl, out.outJson, out.outMd] = positional;
    const dir = path.dirname(out.jsonl);
    if (!out.outJson) out.outJson = path.join(dir, "rtt-report.json");
    if (!out.outMd) out.outMd = path.join(dir, "rtt-report.md");
  }
  return out;
}

export function readRecords(jsonlPath) {
  const text = fs.readFileSync(jsonlPath, "utf8");
  const records = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch (err) {
      throw new Error(`invalid JSON on line ${i + 1} of ${jsonlPath}: ${String(err.message ?? err)}`, { cause: err });
    }
  }
  return records;
}

/** p50/p95 for a list of numeric-ish values; non-finite filtered; null when empty. */
export function p50p95(values) {
  // 只接受真正的有限数；null/undefined/字符串不得被 Number() 伪造成 0 参与统计
  // （否则 null rttDiffMs 会变 0，把"无 RTT 数据"错当成"RTT 异常低"）。
  const nums = (Array.isArray(values) ? values : []).filter((v) => typeof v === "number" && Number.isFinite(v));
  if (nums.length === 0) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const p50 = s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  const p95 = s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)];
  return { n: s.length, p50: round1(p50), p95: round1(p95) };
}

/** Recompute rttDiffMs/rttRatio from raw edge fields + ping.min (honors HTTP/3 QUIC branch). */
export function rttOf(record) {
  const edge = {
    clientTcpRtt: record?.clientTcpRtt ?? null,
    clientQuicRtt: record?.clientQuicRtt ?? null,
    httpProtocol: record?.httpProtocol ?? null,
  };
  return computeRtt(edge, record?.ping?.min ?? null);
}

export function groupStats(records) {
  const groups = new Map();
  const totals = { total: 0, ok: 0, skipped: 0, error: 0 };
  for (const r of records ?? []) {
    totals.total++;
    if (r?.status === "ok") totals.ok++;
    else if (r?.status === "skipped") totals.skipped++;
    else if (r?.status === "error") totals.error++;
    const key = `${r?.client}\u0000${r?.network}`;
    if (!groups.has(key)) groups.set(key, { client: r?.client, network: r?.network, rows: [] });
    groups.get(key).rows.push(r);
  }

  const out = [];
  for (const g of groups.values()) {
    const ok = g.rows.filter((r) => r?.status === "ok");
    const skipped = g.rows.filter((r) => r?.status === "skipped").length;
    const error = g.rows.filter((r) => r?.status === "error").length;
    const rtts = ok.map(rttOf);
    const colos = ok.map((r) => (typeof r?.colo === "string" && r.colo ? r.colo : null)).filter(Boolean);
    const coloCounts = new Map();
    for (const c of colos) coloCounts.set(c, (coloCounts.get(c) ?? 0) + 1);
    let coloTop = null;
    let coloMax = 0;
    for (const [c, n] of coloCounts) {
      if (n > coloMax) {
        coloMax = n;
        coloTop = c;
      }
    }
    out.push({
      client: g.client,
      network: g.network,
      count: g.rows.length,
      statusCounts: { ok: ok.length, skipped, error },
      navTtfb: p50p95(ok.map((r) => r?.nav?.ttfb)),
      pingMin: p50p95(ok.map((r) => r?.ping?.min)),
      rttDiffMs: p50p95(rtts.map((t) => t.rttDiffMs)),
      rttRatio: p50p95(rtts.map((t) => t.rttRatio)),
      coloDistinct: coloCounts.size,
      coloSamples: colos.length,
      coloTop,
      coloStability: colos.length ? round3(coloMax / colos.length) : null,
    });
  }
  out.sort((a, b) => {
    const ci = CLIENTS.indexOf(a.client) - CLIENTS.indexOf(b.client);
    if (ci !== 0) return ci;
    return NETWORKS.indexOf(a.network) - NETWORKS.indexOf(b.network);
  });
  return { totals, groups: out };
}

export function buildReport(records, sourcePath = null, generatedAt = new Date().toISOString()) {
  const { totals, groups } = groupStats(records);
  return { generatedAt, source: sourcePath, totals, groups };
}

export function renderMarkdown(report) {
  const fmt = (metric) => {
    if (!metric) return "– (n=0)";
    return `${metric.p50} / ${metric.p95} (n=${metric.n})`;
  };
  const coloText = (g) => {
    if (!g.coloSamples) return "–";
    const pct = g.coloStability != null ? `${Math.round(g.coloStability * 100)}%` : "–";
    return `${g.coloTop} (${g.coloDistinct} distinct / ${pct})`;
  };
  const lines = [];
  lines.push("# bot-lab RTT report");
  lines.push("");
  lines.push(`- source: \`${report.source ?? ""}\``);
  lines.push(`- generated: ${report.generatedAt}`);
  lines.push(
    `- totals: ${report.totals.total} records — ok ${report.totals.ok} / skipped ${report.totals.skipped} / error ${report.totals.error}`,
  );
  lines.push("");
  lines.push(
    "| client | network | total | ok | skipped | error | nav.ttfb p50/p95 ms | ping.min p50/p95 ms | rttDiffMs p50/p95 ms | rttRatio p50/p95 | colo |",
  );
  lines.push("|---|---|---|---|---|---|---|---|---|---|---|");
  for (const g of report.groups) {
    lines.push(
      `| ${g.client} | ${g.network} | ${g.count} | ${g.statusCounts.ok} | ${g.statusCounts.skipped} | ${g.statusCounts.error} | ${fmt(g.navTtfb)} | ${fmt(g.pingMin)} | ${fmt(g.rttDiffMs)} | ${fmt(g.rttRatio)} | ${coloText(g)} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

function printUsage() {
  console.error(
    [
      "用法:",
      "  node ops/scripts/dev/bot-lab/analyze.mjs <jsonl> [out-json] [out-md]",
      "  缺省 out-json/out-md = <jsonl 同目录>/rtt-report.json 与 rtt-report.md",
    ].join("\n"),
  );
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.usage) {
    printUsage();
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    printUsage();
    return;
  }
  const records = readRecords(args.jsonl);
  const report = buildReport(records, args.jsonl);
  fs.mkdirSync(path.dirname(args.outJson), { recursive: true });
  fs.writeFileSync(args.outJson, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  fs.mkdirSync(path.dirname(args.outMd), { recursive: true });
  fs.writeFileSync(args.outMd, renderMarkdown(report), "utf8");
  console.log(`[analyze] ${report.totals.total} records → ${args.outJson} / ${args.outMd}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    main();
  } catch (err) {
    console.error(`[analyze] fatal: ${String(err.message ?? err)}`);
    process.exit(1);
  }
}
