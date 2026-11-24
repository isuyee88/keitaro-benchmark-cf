// run-modal.mjs —— Task 13：Modal 批量运行 wrapper（把 run-local.mjs 矩阵搬到云端）。
// schema 唯一来源 = run-local.mjs 的 validateRecord（本文件 import 复用，不重复实现）。
// 每格调用一次 `python -m modal run modal_app.py`，返回记录按同一 validateRecord 校验后
// 追加到 tmp/bot-lab-results.jsonl。代理端点从 matrix.json 的 proxies.*.fromEnv 环境变量读取，
// 经 BOT_LAB_PROXY_URL 环境变量传给云端（不进 argv、不打印凭据）。
//
// 用法：
//   node ops/scripts/dev/bot-lab/run-modal.mjs --client playwright --network direct --runs 1
//   node ops/scripts/dev/bot-lab/run-modal.mjs --all [--runs N] [--target URL]

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  CLIENTS,
  NETWORKS,
  loadMatrix,
  resolveTarget,
  resolveProxyServer,
  makeRecord,
  validateRecord,
} from "./run-local.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const MATRIX_PATH = path.join(SCRIPT_DIR, "matrix.json");
const MODAL_APP = path.join(SCRIPT_DIR, "modal_app.py");
const MARKER = "BOT_LAB_JSON";

function redact(value) {
  return String(value ?? "").replace(/\/\/[^/@\s]+@/g, "//***@");
}

export function parseArgs(argv) {
  const out = { client: null, network: null, runs: null, target: null, all: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--all") out.all = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--client") out.client = argv[++i];
    else if (a === "--network") out.network = argv[++i];
    else if (a === "--runs") out.runs = argv[++i];
    else if (a === "--target") out.target = argv[++i];
    else throw new Error(`unknown argument "${a}"`);
  }
  if (out.help) return out;
  if (out.all) {
    if (out.client || out.network) throw new Error("--all cannot be combined with --client/--network");
  } else {
    if (!out.client) throw new Error("missing --client (or use --all)");
    if (!CLIENTS.includes(out.client)) {
      throw new Error(`unknown client "${out.client}" (expected ${CLIENTS.join(", ")})`);
    }
    if (!out.network) throw new Error("missing --network (or use --all)");
    if (!NETWORKS.includes(out.network)) {
      throw new Error(`unknown network "${out.network}" (expected ${NETWORKS.join(", ")})`);
    }
  }
  if (out.target != null && !/^https?:\/\//.test(out.target)) {
    throw new Error(`invalid --target "${out.target}" (must start with http:// or https://)`);
  }
  if (out.runs != null) {
    const runs = Number(out.runs);
    if (!Number.isInteger(runs) || runs < 1) throw new Error(`invalid --runs "${out.runs}"`);
    out.runs = runs;
  }
  return out;
}

function runModalCell({ client, network, target, runs, proxyServer }) {
  const childEnv = { ...process.env };
  if (proxyServer) childEnv.BOT_LAB_PROXY_URL = proxyServer;
  else delete childEnv.BOT_LAB_PROXY_URL;

  const args = [
    "-m",
    "modal",
    "run",
    MODAL_APP,
    "--client",
    client,
    "--network",
    network,
    "--target",
    target,
    "--runs",
    String(runs),
  ];
  const res = spawnSync("python", args, { env: childEnv, encoding: "utf8", timeout: 20 * 60 * 1000 });
  const stdout = String(res.stdout ?? "");
  const records = [];
  for (const line of stdout.split(/\r?\n/)) {
    const idx = line.indexOf(MARKER);
    if (idx < 0) continue;
    const raw = line.slice(idx + MARKER.length).trim();
    try {
      records.push(JSON.parse(raw));
    } catch {
      throw new Error(`invalid JSON in Modal record line: ${redact(raw)}`);
    }
  }
  if (res.status !== 0) {
    throw new Error(
      `modal run exited ${res.status} for ${client}/${network}:\n${redact(res.stderr ?? "")}\n-- stdout --\n${redact(stdout)}`,
    );
  }
  if (records.length === 0) {
    throw new Error(`modal run for ${client}/${network} produced no records\n-- stdout --\n${redact(stdout)}`);
  }
  return records;
}

function printUsage() {
  console.error(
    [
      "用法:",
      "  node ops/scripts/dev/bot-lab/run-modal.mjs --client <real-chrome|playwright|node-fetch|curl> --network <direct|dc-same-city|dc-cross-region|residential> [--runs N] [--target URL]",
      "  node ops/scripts/dev/bot-lab/run-modal.mjs --all [--runs N]",
      "环境变量:",
      "  BOT_LAB_TARGET                      目标 URL（默认 https://p.isuyee.com/，可被 --target 覆盖）",
      "  BOT_LAB_PROXY_DC_SAME / _DC_CROSS / _RESIDENTIAL   对应网络代理端点（缺省=-skip）",
      "输出: tmp/bot-lab-results.jsonl（每 run 一行 JSON）",
    ].join("\n"),
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printUsage();
    return;
  }
  const matrix = loadMatrix(MATRIX_PATH);
  const target = args.target ?? resolveTarget(process.env, matrix);
  const runs = args.runs ?? (typeof matrix.runs === "number" && matrix.runs > 0 ? matrix.runs : 1);
  const cells = args.all
    ? CLIENTS.flatMap((client) => NETWORKS.map((network) => [client, network]))
    : [[args.client, args.network]];

  const outPath = path.join(REPO_ROOT, "tmp", "bot-lab-results.jsonl");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const out = fs.openSync(outPath, "a");
  const startTs = Date.now();
  let seq = 0;
  const writeRecord = (record) => fs.writeSync(out, `${JSON.stringify(record)}\n`);

  try {
    for (const [client, network] of cells) {
      const proxyServer = resolveProxyServer(network, process.env, matrix);
      if (network !== "direct" && !proxyServer) {
        writeRecord(
          makeRecord({ runId: `botlab-modal-${startTs}-${++seq}`, client, network, target, status: "skipped" }),
        );
        console.log(
          `[run-modal] skip ${client}/${network}: proxy endpoint not configured (${matrix.proxies?.[network]?.fromEnv})`,
        );
        continue;
      }
      const records = runModalCell({ client, network, target, runs, proxyServer });
      for (const rec of records) {
        rec.runId = `botlab-modal-${startTs}-${++seq}`;
        const errors = validateRecord(rec);
        if (errors.length) {
          throw new Error(
            `invalid record from Modal ${client}/${network}: ${errors.join("; ")} — ${JSON.stringify(rec)}`,
          );
        }
        writeRecord(rec);
        console.log(`[run-modal] ${client}/${network} ${rec.status}${rec.ping ? ` ping.min=${rec.ping.min}ms` : ""}`);
      }
    }
  } finally {
    fs.closeSync(out);
  }
  console.log(`[run-modal] done → ${outPath}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(`[run-modal] fatal: ${redact(err.message ?? err)}`);
    process.exit(1);
  });
}
