// provider-route-probe.mjs —— #605 T3 provider 路由实测：区分「显示名称 / 请求 ID / 实际执行元数据」。
//
// 用法：
//   node ops/scripts/dev/provider-route-probe.mjs validate --probe <probe.json> [--expect <snapshot.json>]
//   node ops/scripts/dev/provider-route-probe.mjs snapshot --out <snapshot.json> --probe <probe.json>
//
// probe.json 必须来自真实 T3 工具调用（delegate_task 返回 taskId；task_status 返回 executedModel
// 与终态），由执行者原样保存，不落密钥。probe 字段：
//   { schemaVersion:1, observedAt, provider, requestedModel, executedModel, runId, taskId,
//     status:"completed"|..., source:"t3.task_status", threadId? }
//
// 校验规则（对应 #605 验收）：
//   - executedModel 为空/缺失 → outcome=unknown，exit 1：不得用于模型质量/成本结论，停止交接。
//   - probe.status !== completed / 缺 runId/taskId → outcome=not-completed，exit 1：停止交接。
//   - 提供 --expect snapshot（{ requestedModel, acceptedExecutedModels[] }）时，executedModel 必须
//     命中快照（精确或 "*:后缀" 匹配）；否则 outcome=mismatch，exit 1：停止交接，不静默降级。
//   - 无 --expect 时 outcome=recorded，exit 0：只记录实测，证明边界=供应商自报元数据。
//   - snapshot 命令把某次实测通过结果写入映射快照，供后续比对；不为旧快照重发达标。
//
// 退出码：0=verified/recorded，1=校验失败（unknown/mismatch/not-completed），2=参数错误。
// 核心逻辑导出为纯函数，测试不依赖子进程（沙箱 EPERM 边界见仓库纪律）。

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const PROBE_SCHEMA_VERSION = 1;
const identifier = /^[A-Za-z0-9][A-Za-z0-9_.:@%/-]{0,299}$/;
export const PROBE_COMMANDS = Object.freeze({
  validate: { required: ["probe"], optional: ["expect"] },
  snapshot: { required: ["probe", "out"], optional: [] },
});

export function usage() {
  return (
    "usage: node provider-route-probe.mjs validate --probe <probe.json> [--expect <snapshot.json>]\n" +
    "       node provider-route-probe.mjs snapshot --out <snapshot.json> --probe <probe.json>"
  );
}

export function parseArgs(argv) {
  const [command, ...args] = argv;
  if (!Object.hasOwn(PROBE_COMMANDS, command)) {
    const error = new Error(`Expected command: ${Object.keys(PROBE_COMMANDS).join(" or ")}`);
    error.exitCode = 2;
    throw error;
  }
  const allowed = new Set([...PROBE_COMMANDS[command].required, ...PROBE_COMMANDS[command].optional]);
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
  for (const name of PROBE_COMMANDS[command].required) {
    if (!options.has(name)) {
      const error = new Error(`Missing option --${name}`);
      error.exitCode = 2;
      throw error;
    }
  }
  return { command, options };
}

export function validProbe(probe) {
  return Boolean(
    probe?.schemaVersion === PROBE_SCHEMA_VERSION &&
    typeof probe.observedAt === "string" &&
    !Number.isNaN(Date.parse(probe.observedAt)) &&
    typeof probe.provider === "string" &&
    identifier.test(probe.provider) &&
    typeof probe.requestedModel === "string" &&
    probe.requestedModel.length > 0 &&
    typeof probe.runId === "string" &&
    identifier.test(probe.runId) &&
    typeof probe.taskId === "string" &&
    identifier.test(probe.taskId) &&
    typeof probe.source === "string" &&
    probe.source.length > 0,
  );
}

/** executedModel 命中快照：快照可给精确值或允许后缀（如 "*:xxx"）；供应商自报元数据不能代替实测。 */
export function executedMatches(executedModel, snapshot) {
  const accepted = Array.isArray(snapshot?.acceptedExecutedModels) ? snapshot.acceptedExecutedModels : [];
  return accepted.some((candidate) => {
    if (typeof candidate !== "string" || !candidate) return false;
    if (candidate.startsWith("*:")) return executedModel.endsWith(candidate.slice(2));
    return executedModel === candidate;
  });
}

/** 核心校验（纯函数）：返回 { outcome, reason, exitCode }。 */
export function evaluateProbe(probe, snapshot) {
  if (!validProbe(probe)) return { outcome: "invalid", reason: "probe 收据字段无效", exitCode: 1 };
  const executed = typeof probe.executedModel === "string" ? probe.executedModel.trim() : "";
  if (probe.status !== "completed") {
    return { outcome: "not-completed", reason: `probe.status=${JSON.stringify(probe.status)}`, exitCode: 1 };
  }
  if (!executed) {
    return { outcome: "unknown", reason: "executedModel 为空/缺失，禁止用于模型质量/成本结论", exitCode: 1 };
  }
  if (snapshot !== undefined) {
    if (snapshot?.requestedModel !== probe.requestedModel) {
      return {
        outcome: "mismatch",
        reason: `snapshot 请求模型 ${JSON.stringify(snapshot?.requestedModel)} ≠ probe ${JSON.stringify(probe.requestedModel)}`,
        exitCode: 1,
      };
    }
    if (!executedMatches(executed, snapshot)) {
      return {
        outcome: "mismatch",
        reason: `executedModel ${JSON.stringify(executed)} 未命中快照 acceptedExecutedModels`,
        exitCode: 1,
      };
    }
    return { outcome: "verified", reason: "executedModel 命中确认快照", exitCode: 0 };
  }
  return { outcome: "recorded", reason: "仅记录实测，证明边界=供应商自报元数据", exitCode: 0 };
}

export function resultPayload(probe, outcome) {
  return {
    schemaVersion: PROBE_SCHEMA_VERSION,
    outcome: outcome.outcome,
    reason: outcome.reason,
    exitCode: outcome.exitCode,
    probe: {
      observedAt: probe.observedAt,
      provider: probe.provider,
      requestedModel: probe.requestedModel,
      executedModel: typeof probe.executedModel === "string" && probe.executedModel.trim() ? probe.executedModel : null,
      runId: probe.runId,
      taskId: probe.taskId,
      threadId: probe.threadId ?? null,
      status: probe.status,
      source: probe.source,
    },
  };
}

export function buildSnapshot(probe) {
  const executed = typeof probe.executedModel === "string" ? probe.executedModel.trim() : "";
  if (!executed) throw new Error("Cannot snapshot a probe without executedModel");
  return {
    schemaVersion: PROBE_SCHEMA_VERSION,
    provider: probe.provider,
    requestedModel: probe.requestedModel,
    displayName: probe.displayName ?? null,
    acceptedExecutedModels: [executed],
    source: probe.source,
    observedAt: probe.observedAt,
    note: "映射快照仅记录已实测一致的结果；新 probe 必须重新校验，不把快照当配置真理。",
  };
}

async function readJson(file, label) {
  try {
    return JSON.parse(await readFile(path.resolve(file), "utf8"));
  } catch {
    throw new Error(`Cannot read or parse ${label}: ${file}`);
  }
}

async function main(argv) {
  const { command, options } = parseArgs(argv);
  const probe = await readJson(options.get("probe"), "probe");
  if (!validProbe(probe)) throw new Error("Invalid probe receipt");
  if (command === "validate") {
    const snapshot = options.has("expect") ? await readJson(options.get("expect"), "snapshot") : undefined;
    const outcome = evaluateProbe(probe, snapshot);
    console.log(JSON.stringify(resultPayload(probe, outcome), null, 2));
    if (outcome.exitCode !== 0) process.exitCode = 1;
  } else {
    const executed = typeof probe.executedModel === "string" ? probe.executedModel.trim() : "";
    if (!executed) throw new Error("Cannot snapshot a probe without executedModel");
    const data = buildSnapshot(probe);
    await writeFile(path.resolve(options.get("out")), `${JSON.stringify(data, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
    });
    console.log(
      JSON.stringify(
        { schemaVersion: PROBE_SCHEMA_VERSION, outcome: "snapshot-written", out: options.get("out") },
        null,
        2,
      ),
    );
  }
}

const isMain = process.argv[1] && import.meta.url === new URL(pathToFileURL(process.argv[1]).href).href;
if (isMain) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(`provider-route-probe: ${error.message}`);
    console.error(usage());
    process.exitCode = error.exitCode ?? 1;
  }
}
