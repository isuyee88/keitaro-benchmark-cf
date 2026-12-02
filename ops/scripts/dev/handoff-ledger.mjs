// handoff-ledger.mjs —— #606 T3 三角色交接幂等台账（append-only JSONL）。
//
// 用法：
//   node ops/scripts/dev/handoff-ledger.mjs claim  --ledger <abs.jsonl> --handoff-id <id> --candidate-id <sha256> [--fingerprint <sha256>] [--run-id <id>] [--thread-id <id>]
//   node ops/scripts/dev/handoff-ledger.mjs check  --ledger <abs.jsonl> --handoff-id <id> --candidate-id <sha256> [--fingerprint <sha256>]
//   node ops/scripts/dev/handoff-ledger.mjs close  --ledger <abs.jsonl> --handoff-id <id> --candidate-id <sha256> --status verified|rejected|released [--receipt-run-id <id>]
//   node ops/scripts/dev/handoff-ledger.mjs status --ledger <abs.jsonl> [--handoff-id <id>]
//
// 语义（对应 #606 验收）：
//   - claim/check：同 handoff-id 首次 → new；同 ID 同 candidateId(及 fingerprint) 再交接 → duplicate
//     （exit 0，**不重复执行**）；同 ID 异 candidateId/fingerprint → conflict（exit 1，**拒收**，
//     候选变化必须使用新 handoff-id，旧结论失效）。
//   - close：active→verified/rejected/released 单向终态；重复 close 同状态幂等；换状态/换候选拒收。
//   - 台账只追加不修改；恶意或损坏行立即失败（fail closed），不跳过。
//   - ledger 必须是绝对路径且位于 checkout 与 Git 元数据之外（由协调器提供，与 agent-handoff 同纪律）。
//
// 退出码：0=new/duplicate/verified/already-closed，1=conflict/invalid/损坏台账，2=参数错误。
// 核心逻辑导出纯函数；测试不依赖子进程（沙箱 EPERM 边界见仓库纪律）。

import { appendFile, mkdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const LEDGER_SCHEMA_VERSION = 1;
const hex64 = /^[a-f0-9]{64}$/;
const identifier = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;
const TERMINAL = new Set(["verified", "rejected", "released"]);
export const LEDGER_COMMANDS = Object.freeze({
  claim: { required: ["ledger", "handoff-id", "candidate-id"], optional: ["fingerprint", "run-id", "thread-id"] },
  check: { required: ["ledger", "handoff-id", "candidate-id"], optional: ["fingerprint"] },
  close: { required: ["ledger", "handoff-id", "candidate-id", "status"], optional: ["receipt-run-id"] },
  status: { required: ["ledger"], optional: ["handoff-id"] },
});

export function usage() {
  return (
    "usage: node handoff-ledger.mjs claim|check|close|status --ledger <abs.jsonl> --handoff-id <id> --candidate-id <sha256> ...\n" +
    "       (see file header for full option set)"
  );
}

export function parseArgs(argv) {
  const [command, ...args] = argv;
  if (!Object.hasOwn(LEDGER_COMMANDS, command)) {
    const error = new Error(`Expected command: ${Object.keys(LEDGER_COMMANDS).join(" or ")}`);
    error.exitCode = 2;
    throw error;
  }
  const allowed = new Set([...LEDGER_COMMANDS[command].required, ...LEDGER_COMMANDS[command].optional]);
  const options = new Map();
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i]?.startsWith("--") ? args[i].slice(2) : "";
    const value = args[i + 1];
    if (!allowed.has(name) || options.has(name) || !value?.trim() || value.startsWith("--")) {
      const error = new Error(`Invalid, repeated or missing option: ${args[i] ?? ""}`);
      error.exitCode = 2;
      throw error;
    }
    options.set(name, value);
  }
  for (const name of LEDGER_COMMANDS[command].required) {
    if (!options.has(name)) {
      const error = new Error(`Missing option --${name}`);
      error.exitCode = 2;
      throw error;
    }
  }
  return { command, options };
}

export function validHandoffArgs(handoffId, candidateId, fingerprint) {
  if (typeof handoffId !== "string" || !identifier.test(handoffId)) return "handoff-id 格式无效";
  if (typeof candidateId !== "string" || !hex64.test(candidateId)) return "candidate-id 必须是 sha256 hex";
  if (fingerprint !== undefined && (typeof fingerprint !== "string" || !hex64.test(fingerprint)))
    return "fingerprint 必须是 sha256 hex";
  return null;
}

/** 解析一行台账；损坏/非对象/版本不符 → 抛错（fail closed）。 */
export function parseLine(line, lineNo) {
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    throw new Error(`台账第 ${lineNo} 行不是合法 JSON`);
  }
  if (
    !entry ||
    typeof entry !== "object" ||
    entry.schemaVersion !== LEDGER_SCHEMA_VERSION ||
    typeof entry.handoffId !== "string" ||
    typeof entry.candidateId !== "string" ||
    typeof entry.status !== "string"
  ) {
    throw new Error(`台账第 ${lineNo} 行字段不完整`);
  }
  return entry;
}

/** 读台账（整行追加，只读方法按 read 消费；损坏即报错）。 */
export async function readLedger(ledgerPath) {
  let content;
  try {
    content = await readFile(ledgerPath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const entries = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    entries.push(parseLine(line, i + 1));
  }
  return entries;
}

/** 当前 handoff 的最新生效条目（active 或最近终态）。 */
export function latestEntry(entries, handoffId) {
  const matching = entries.filter((entry) => entry.handoffId === handoffId);
  return matching.length ? matching[matching.length - 1] : null;
}

export function decisionFor(existing, handoffId, candidateId, fingerprint) {
  if (!existing) return { decision: "new", exitCode: 0 };
  if (existing.candidateId !== candidateId) {
    return {
      decision: "conflict",
      reason: "同 handoff-id 候选 ID 不同（候选已变化）；必须使用新 handoff-id，旧结论失效",
      exitCode: 1,
    };
  }
  if (fingerprint !== undefined && existing.fingerprint !== undefined && existing.fingerprint !== fingerprint) {
    return {
      decision: "conflict",
      reason: "同 handoff-id 源码指纹不同；必须使用新 handoff-id",
      exitCode: 1,
    };
  }
  return { decision: "duplicate", reason: "同 ID 同候选：不重复执行", exitCode: 0 };
}

export function entryFor(handoffId, candidateId, fingerprint, runId, threadId, status, decision, observedAt) {
  return {
    schemaVersion: LEDGER_SCHEMA_VERSION,
    handoffId,
    candidateId,
    ...(fingerprint !== undefined ? { fingerprint } : {}),
    ...(runId !== undefined ? { runId } : {}),
    ...(threadId !== undefined ? { threadId } : {}),
    status,
    decision,
    observedAt,
  };
}

export async function requireExternalAbsolute(ledgerPath, cwd) {
  if (typeof ledgerPath !== "string" || !path.isAbsolute(ledgerPath)) {
    throw new Error("--ledger 必须是绝对路径");
  }
  const absolute = path.resolve(ledgerPath);
  const root = await realpath(cwd);
  // 文件可能尚未创建：沿父目录链找到最近已存在祖先，判定真实位置。
  let probe = absolute;
  while (true) {
    try {
      const resolved = await realpath(probe);
      const relativeRoot = path.relative(root, resolved);
      if (relativeRoot === "" || (!relativeRoot.startsWith("..") && !path.isAbsolute(relativeRoot))) {
        throw new Error("--ledger 必须在 checkout 之外");
      }
      break;
    } catch (error) {
      if (error.message === "--ledger 必须在 checkout 之外") throw error;
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      const parent = path.dirname(probe);
      if (parent === probe) throw new Error(`--ledger 祖先目录不可解析: ${ledgerPath}`, { cause: error });
      probe = parent;
    }
  }
  await mkdir(path.dirname(absolute), { recursive: true });
  return absolute;
}

export async function runClaim(entries, options) {
  const existing = latestEntry(entries, options.get("handoff-id"));
  const decision = decisionFor(
    existing,
    options.get("handoff-id"),
    options.get("candidate-id"),
    options.get("fingerprint"),
  );
  if (decision.exitCode !== 0) return decision;
  if (decision.decision === "new") {
    const entry = entryFor(
      options.get("handoff-id"),
      options.get("candidate-id"),
      options.get("fingerprint"),
      options.get("run-id"),
      options.get("thread-id"),
      "active",
      "new",
      new Date().toISOString(),
    );
    await appendFile(options.get("ledger"), `${JSON.stringify(entry)}\n`, "utf8");
    return { ...decision, entry };
  }
  return { ...decision, existing };
}

export async function runClose(entries, options) {
  const existing = latestEntry(entries, options.get("handoff-id"));
  const status = options.get("status");
  if (!TERMINAL.has(status)) {
    const error = new Error(`--status 必须是 ${[...TERMINAL].join("|")}`);
    error.exitCode = 2;
    throw error;
  }
  if (!existing) return { decision: "conflict", reason: "无此 handoff-id 的 active 交接", exitCode: 1 };
  if (existing.candidateId !== options.get("candidate-id"))
    return { decision: "conflict", reason: "close 候选与台账不一致", exitCode: 1 };
  if (existing.status === status) return { decision: "already-closed", reason: "同状态重复 close 幂等", exitCode: 0 };
  if (existing.status !== "active")
    return { decision: "conflict", reason: `终态 ${existing.status} 不可改为 ${status}`, exitCode: 1 };
  const entry = entryFor(
    options.get("handoff-id"),
    options.get("candidate-id"),
    undefined,
    options.get("receipt-run-id"),
    undefined,
    status,
    "close",
    new Date().toISOString(),
  );
  await appendFile(options.get("ledger"), `${JSON.stringify(entry)}\n`, "utf8");
  return { ...entry, decision: "closed" };
}

export async function main(argv, cwd = process.cwd()) {
  const { command, options } = parseArgs(argv);
  if (command !== "status") {
    const validation = validHandoffArgs(
      options.get("handoff-id"),
      options.get("candidate-id"),
      options.get("fingerprint"),
    );
    if (validation) {
      const error = new Error(validation);
      error.exitCode = 1;
      throw error;
    }
  }
  const ledgerPath = await requireExternalAbsolute(options.get("ledger"), cwd);
  const entries = await readLedger(ledgerPath);
  let result;
  if (command === "status") {
    const filtered = options.has("handoff-id")
      ? entries.filter((e) => e.handoffId === options.get("handoff-id"))
      : entries;
    return {
      status: "ok",
      command,
      ledger: ledgerPath,
      handoffId: options.get("handoff-id") ?? null,
      entries: filtered,
    };
  }
  if (command === "claim") {
    options.set("ledger", ledgerPath);
    result = await runClaim(entries, options);
  } else if (command === "check") {
    options.set("ledger", ledgerPath);
    result = decisionFor(
      latestEntry(entries, options.get("handoff-id")),
      options.get("handoff-id"),
      options.get("candidate-id"),
      options.get("fingerprint"),
    );
  } else {
    options.set("ledger", ledgerPath);
    result = await runClose(entries, options);
  }
  return { status: "ok", command, ledger: ledgerPath, handoffId: options.get("handoff-id"), result };
}

const isMain = process.argv[1] && import.meta.url === new URL(pathToFileURL(process.argv[1]).href).href;
if (isMain) {
  try {
    const output = await main(process.argv.slice(2));
    console.log(JSON.stringify(output, null, 2));
    if (output.result?.exitCode !== undefined) process.exitCode = output.result.exitCode;
  } catch (error) {
    console.error(`handoff-ledger: ${error.message}`);
    console.error(usage());
    process.exitCode = error.exitCode === 2 ? 2 : 1;
  }
}
