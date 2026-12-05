// bulk-group.ts —— #538 C06/C07 批量分组与选择代次的共享逻辑（Mantine/ObjectList 两列表共用）。
//
// 契约边界只覆盖「选择/分组既有业务」：200 分片、选择代次失效、中断三分（确认成功/结果未知/尚未尝试）、
// 失败原因脱敏、未知项的只读对账分类。不引入通用任务框架、不新增删除语义、不改变 bulk-group API 协议。
import type { BulkGroupResult } from "./entities";

export const BULK_PAGE_SIZE = 200;

/**
 * 选择代次：同一有效筛选/排序集合绑定一个代次；改筛选、显式清空、覆盖选择、离开页面都递增，
 * 使旧请求的 success/error/finally 不得再回填/覆盖新代次的界面。普通同范围翻页不递增（保留选择）。
 */
export interface SelectionEpoch {
  current(): number;
  bump(): void;
  isCurrent(epoch: number): boolean;
}

export function makeSelectionEpoch(): SelectionEpoch {
  let value = 0;
  return {
    current: () => value,
    bump: () => {
      value += 1;
    },
    isCurrent: (epoch) => epoch === value,
  };
}

export interface BulkAssignmentOutcome {
  /** 已确认成功落库的对象数（success/failure 分片累加，不含未知分片）。 */
  updated: number;
  /** 服务端已确认失败的 ID、原因与（若被活跃投放引用）占用的 Flow/Campaign —— 可只重试这些对象。 */
  confirmedFailed: Array<BulkGroupResult["failed"][number]>;
  /** 请求中断分片内、结果未知的对象 —— 先只读对账（实际归属回读），禁止自动重发。 */
  unknown: string[];
  /** 中断之后尚未尝试的对象。 */
  untried: string[];
  /** 已确认成功的 ID —— 写入完成仍可用于受影响缓存刷新（即使界面代次已过期）。 */
  confirmedSuccess: string[];
  /** 分片传输/请求错误信息；无中断时为 undefined。 */
  error?: string;
  /** 运行期间选择代次（作用域）是否未变；false 时调用方**不得**触碰界面状态（选择/结果/按钮）。 */
  scopeIntact: boolean;
}

export interface RunBulkGroupParams {
  /** 当前选中 ID（运行开始时快照）。 */
  ids: readonly string[];
  /** 发起时选择代次。 */
  epoch: number;
  isCurrent: (epoch: number) => boolean;
  /** 执行一个分片；实现方绑定实体与目标组。 */
  assign: (chunk: string[]) => Promise<BulkGroupResult>;
  pageSize?: number;
}

/**
 * 按 ≤500（客户端 200）分片顺序执行 bulk-group；只累加**已确认**分片的结果。
 * - 分片请求抛错：该分片 ID 标 unknown（可能在服务端已落库），其后未发送的标 untried，立即停止。
 * - 发送任一分片前若代次已过期：不再发送，未发送部分标 untried，scopeIntact=false。
 * - 已确认成功的 ID 始终返回（供写入完成后的缓存刷新），不因界面代次过期而丢弃。
 */
export async function runBulkGroupAssignment(params: RunBulkGroupParams): Promise<BulkAssignmentOutcome> {
  const pageSize = params.pageSize ?? BULK_PAGE_SIZE;
  const confirmedFailed: Array<BulkGroupResult["failed"][number]> = [];
  const confirmedSuccess: string[] = [];
  let updated = 0;
  let processed = 0;
  try {
    for (let index = 0; index < params.ids.length; index += pageSize) {
      if (!params.isCurrent(params.epoch)) {
        return {
          updated,
          confirmedFailed,
          unknown: [],
          untried: params.ids.slice(index),
          confirmedSuccess,
          scopeIntact: false,
        };
      }
      const chunk = params.ids.slice(index, index + pageSize);
      const result = await params.assign(chunk);
      const failedIds = new Set(result.failed.map((failure) => failure.id));
      for (const id of chunk) {
        if (!failedIds.has(id)) confirmedSuccess.push(id);
      }
      confirmedFailed.push(...result.failed);
      updated += result.updated;
      processed += chunk.length;
    }
    return {
      updated,
      confirmedFailed,
      unknown: [],
      untried: [],
      confirmedSuccess,
      scopeIntact: params.isCurrent(params.epoch),
    };
  } catch (error) {
    // 抛出的分片结果未知：传输中断/超时时它可能已在服务端落库，禁止自动重发。
    return {
      updated,
      confirmedFailed,
      unknown: params.ids.slice(processed, processed + pageSize),
      untried: params.ids.slice(processed + pageSize),
      confirmedSuccess,
      error: error instanceof Error ? error.message : String(error),
      scopeIntact: params.isCurrent(params.epoch),
    };
  }
}

/** 失败原因脱敏：服务端受控原因原样透传，自由文本压平空白并截断，非法输入回落 "unknown"。 */
export function maskBulkReason(reason: unknown): string {
  if (typeof reason !== "string") return "unknown";
  // C0/C1 控制字符剥离是脱敏目的本身（防注入日志/界面）。
  /* eslint-disable no-control-regex */
  const stripped = reason
    .replace(/\s+/g, " ")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, "")
    .trim();
  /* eslint-enable no-control-regex */
  const cleaned = Array.from(stripped).slice(0, 120).join("");
  return cleaned || "unknown";
}

export interface ReconciledCampaignRow {
  id: string;
  /** 服务端行字段 group_name（未分组为 null/undefined）。 */
  groupName: string | null;
}

export interface ReconcileClassification {
  /** 对账后确认已在目标组的 ID（中断分片实际已落库）。 */
  alreadyApplied: string[];
  /** 对账后仍不在目标组的 ID（可经人工明确操作重试，禁止自动重发）。 */
  pending: string[];
  /** 对账时已不存在（归档/删除）的 ID。 */
  missing: string[];
}

/**
 * 未知项的**只读**对账：拿当前实际归属与目标组比较，区分「实际已应用 / 仍需处理 / 已消失」。
 * 不在这层发起任何写请求；调用方仅按分类允许人工重试 pending。
 */
export function classifyReconciled(
  unknownIds: readonly string[],
  targetGroup: string | null,
  rows: ReadonlyArray<ReconciledCampaignRow>,
): ReconcileClassification {
  const byId = new Map(rows.map((row) => [String(row.id), row]));
  const alreadyApplied: string[] = [];
  const pending: string[] = [];
  const missing: string[] = [];
  const target = targetGroup ?? "";
  for (const raw of unknownIds) {
    const id = String(raw);
    const row = byId.get(id);
    if (!row) {
      missing.push(id);
      continue;
    }
    if ((row.groupName ?? "") === target) alreadyApplied.push(id);
    else pending.push(id);
  }
  return { alreadyApplied, pending, missing };
}
