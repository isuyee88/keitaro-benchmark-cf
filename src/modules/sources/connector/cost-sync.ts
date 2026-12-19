/**
 * sources/connector/cost-sync.ts —— #1193 流量源成本同步 → 报表 overlay 的投影层。
 *
 * 审计依据 docs/reviews/audit-2026-12-10/D7.md F1：原实现用**平台外部 campaign id** 作 overlay 键
 * （报表只认内部维度值），且账本金额由 avgCpc × 行数推导后又事后覆写 total_corrected，
 * 导致「同步成功、报表零作用、账本自相矛盾」。
 *
 * 本模块把平台花费行投影成成本回写账本行，三条硬约束：
 *  1. 键对齐：overlay 键 = 内部 campaignId（外部 id 经连接器配置 campaignMap 映射；未映射不写）。
 *  2. 金额同源：每条目的修正成本 = 该 campaign 在窗口内的真实平台 spend（billedCost），
 *     total_corrected 与 aggregated_json 由同一算法推导，禁止事后覆写。
 *  3. 未映射可见：unmappedSpend / unmappedRows / unmappedCampaignIds 回传同步结果 + 结构化日志。
 */
import type { Env } from "../../../types";
import { applyCostWriteback, type ClickCostInput, type CostWritebackRequest } from "../../../lib/cost-writeback";
import { insertCostLedgerRow, toCostLedgerRow } from "../../../lib/cost-ledger";
import type { CostSyncRange, SourceCostRecord, TrafficSourceConnectorConfig } from "./types";

/** 平台外部 campaign id → 本系统内部 campaignId 映射的边界（配置体积/内存保护）。 */
const MAX_CAMPAIGN_MAP_ENTRIES = 500;
const MAX_EXTERNAL_CAMPAIGN_ID_LEN = 128;
const MAX_INTERNAL_CAMPAIGN_ID_LEN = 64;
/** 同步结果里回传的未映射外部 id 条数上限（大报表不撑爆响应/日志）。 */
const MAX_UNMAPPED_IDS = 20;

function round6(n: number): number {
  return Number(n.toFixed(6));
}

/**
 * 校验「外部 campaign id → 内部 campaignId」映射，复用连接器配置里既有的 campaignMap 字段
 * （types.ts 早已声明但此前从未被读写）。undefined = 未提供（由调用方保留既有映射）；null = 清空。
 */
export function parseCampaignMap(
  raw: unknown,
): { ok: true; value?: Record<string, string> } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true };
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "campaignMap must be an object" };
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_CAMPAIGN_MAP_ENTRIES) {
    return { ok: false, error: `campaignMap too large (max ${MAX_CAMPAIGN_MAP_ENTRIES} entries)` };
  }
  const out: Record<string, string> = {};
  for (const [rawKey, rawValue] of entries) {
    const externalId = rawKey.trim();
    if (!externalId || externalId.length > MAX_EXTERNAL_CAMPAIGN_ID_LEN) {
      return { ok: false, error: "campaignMap key must be a non-empty external campaign id (max 128)" };
    }
    if (typeof rawValue !== "string") {
      return { ok: false, error: "campaignMap value must be an internal campaign id string" };
    }
    const internalId = rawValue.trim();
    if (!internalId || internalId.length > MAX_INTERNAL_CAMPAIGN_ID_LEN) {
      return { ok: false, error: "campaignMap value must be a non-empty internal campaign id (max 64)" };
    }
    out[externalId] = internalId;
  }
  return { ok: true, value: out };
}

/**
 * 合并「本次提交的 campaignMap」与既有映射：显式值优先；payload 未提供该字段 → 保留既有；
 * null/空对象 → 清空。PUT 其它字段（UI 只提交部分字段）不得悄悄丢掉映射。
 */
export function resolveCampaignMapPatch(
  raw: unknown,
  previous: Record<string, string> | undefined,
): { ok: true; value?: Record<string, string> } | { ok: false; error: string } {
  const parsed = parseCampaignMap(raw);
  if (!parsed.ok) return parsed;
  if (parsed.value && Object.keys(parsed.value).length > 0) return { ok: true, value: parsed.value };
  if (raw === undefined && previous && Object.keys(previous).length > 0) return { ok: true, value: previous };
  return { ok: true };
}

interface MappedPlatformCost {
  campaignId: string;
  spend: number;
  clicks: number;
}

interface AggregatedPlatformSpend {
  mapped: Map<string, MappedPlatformCost>;
  mappedRows: number;
  mappedSpend: number;
  unmappedRows: number;
  unmappedSpend: number;
  unmappedCampaignIds: string[];
}

/**
 * 按「内部 campaignId」聚合平台 spend——报表 overlay 的键必须是报表维度值（campaignId）。
 * 未映射的行只汇总不写 overlay：写入错误维度会污染报表，静默丢弃则丢钱，两者都不可接受。
 */
export function aggregatePlatformSpend(
  rows: SourceCostRecord[],
  campaignMap: Record<string, string> | undefined,
): AggregatedPlatformSpend {
  const mapped = new Map<string, MappedPlatformCost>();
  const unmappedIds = new Set<string>();
  let mappedRows = 0;
  let mappedSpend = 0;
  let unmappedRows = 0;
  let unmappedSpend = 0;
  for (const row of rows) {
    const internalId = campaignMap?.[row.externalCampaignId]?.trim();
    if (!internalId) {
      unmappedRows += 1;
      unmappedSpend += row.spend;
      unmappedIds.add(row.externalCampaignId);
      continue;
    }
    mappedRows += 1;
    mappedSpend += row.spend;
    const entry = mapped.get(internalId) ?? { campaignId: internalId, spend: 0, clicks: 0 };
    entry.spend += row.spend;
    entry.clicks += row.clicks;
    mapped.set(internalId, entry);
  }
  return {
    mapped,
    mappedRows,
    mappedSpend,
    unmappedRows,
    unmappedSpend,
    unmappedCampaignIds: [...unmappedIds].slice(0, MAX_UNMAPPED_IDS),
  };
}

/** 稳定摘要（FNV-1a）：参与账本指纹，平台金额变化时必须换指纹而不是被幂等吞掉。 */
function spendDigest(parts: unknown[]): string {
  const canonical = JSON.stringify(parts);
  let h = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i++) {
    h ^= canonical.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `spend:${(h >>> 0).toString(16)}`;
}

/** 连接器同步写入成本账本的结果：overlay 键（内部 campaignId）+ 未映射汇总。 */
export interface SourceCostSyncLedgerResult {
  /** 是否写入账本：没有任何可映射到内部 campaignId 的行时为 false（绝不污染 overlay）。 */
  applied: boolean;
  /** 账本幂等指纹；applied=false 时 null。 */
  fingerprint: string | null;
  /** 本次是否新增账本行（同指纹同数据重复 → false，幂等不重复累加）。 */
  inserted: boolean;
  /** 已映射平台 spend = 账本 total_corrected = aggregated_json 合计（同一算法推导）。 */
  totalCorrected: number;
  /** 写入 overlay 的内部 campaignId（去重升序），报表 campaign 维度直接命中。 */
  campaignIds: string[];
  mappedCampaigns: number;
  mappedRows: number;
  mappedSpend: number;
  /** 未映射平台行：不写 overlay（报表不变），只回传 + 结构化日志。 */
  unmappedRows: number;
  unmappedSpend: number;
  unmappedCampaignIds: string[];
}

/**
 * 把平台花费行投影成一行幂等成本账本（key = 内部 campaignId，金额 = 该键真实 spend）。
 * 复用成本回写账本（cpv → v2 表，其余模型 → 0054 原表，读路径 UNION 两表）：不重复累加、审计与人工回写同一路径。
 */
export async function persistSyncedCosts(
  env: Env,
  sourceId: string,
  cfg: TrafficSourceConnectorConfig,
  range: CostSyncRange,
  rows: SourceCostRecord[],
): Promise<SourceCostSyncLedgerResult> {
  const aggregated = aggregatePlatformSpend(rows, cfg.campaignMap);
  const entries = [...aggregated.mapped.values()].sort((a, b) =>
    a.campaignId < b.campaignId ? -1 : a.campaignId > b.campaignId ? 1 : 0,
  );
  const result: SourceCostSyncLedgerResult = {
    applied: false,
    fingerprint: null,
    inserted: false,
    totalCorrected: 0,
    campaignIds: entries.map((entry) => entry.campaignId),
    mappedCampaigns: entries.length,
    mappedRows: aggregated.mappedRows,
    mappedSpend: round6(aggregated.mappedSpend),
    unmappedRows: aggregated.unmappedRows,
    unmappedSpend: round6(aggregated.unmappedSpend),
    unmappedCampaignIds: aggregated.unmappedCampaignIds,
  };
  if (result.unmappedRows > 0) {
    // 结构化日志：未映射金额可被日志检索，绝不静默丢（不含任何平台凭据）。
    console.warn(
      JSON.stringify({
        event: "source_cost_sync_unmapped",
        sourceId,
        connector: cfg.kind,
        range: { from: range.from, to: range.to },
        unmappedRows: result.unmappedRows,
        unmappedSpend: result.unmappedSpend,
        unmappedCampaignIds: result.unmappedCampaignIds,
      }),
    );
  }
  if (entries.length === 0 || !env.DB) return result;

  // 一条条目 = 一个内部 campaign 在该窗口的真实平台 spend（billedCost 即权威成本），
  // 因此 aggregated_json 与 total_corrected 由同一算法推导，不需要任何事后覆写。
  const clicks: ClickCostInput[] = entries.map((entry, index) => ({
    clickId: `sync:${cfg.kind}:${sourceId}:${range.from}:${range.to}:${entry.campaignId}:${index}`,
    isBot: false,
    originalCost: 0,
    key: entry.campaignId,
    billedCost: round6(entry.spend),
    clicks: entry.clicks,
  }));
  const request: CostWritebackRequest = {
    fromISO: `${range.from}T00:00:00.000Z`,
    untilISO: `${range.to}T23:59:59.999Z`,
    // overlayDim 参与指纹/审计：同一源的账本行明确标注它服务的报表维度。
    // 只写 campaignId 维度：报表 overlay 的 key 空间不区分维度（report-object.ts 的 keyOf 取
    // String(r[dim])），而 sources/campaigns 主键同为整数字符串——同时写 sourceId 键会让两个维度
    // 互相覆盖。source 维度 overlay 需要 overlay 读取侧按维度过滤（report-object.ts，超本 track 写集）。
    filters: { sourceId, connector: cfg.kind, overlayDim: "campaignId" },
    basis: { model: "cpc", staticCost: 0, costAuto: false },
    source: "explicit",
    skipBotCost: false,
    operator: `source-connector:${cfg.kind}`,
    // 平台金额变化（同窗口重跑）必须换指纹，否则 INSERT OR IGNORE 会让 overlay 停在首跑值。
    fingerprintSalt: spendDigest([
      cfg.kind,
      sourceId,
      range.from,
      range.to,
      entries.map((entry) => [entry.campaignId, round6(entry.spend), entry.clicks]),
    ]),
  };

  const resolution = await applyCostWriteback(env.DB, request, clicks, {
    basis: request.basis,
    skipBotCost: false,
  });
  const ledgerRow = toCostLedgerRow(resolution, { skipBotCost: false });
  const { inserted } = await insertCostLedgerRow(env.DB, ledgerRow);
  return {
    ...result,
    applied: true,
    fingerprint: resolution.fingerprint,
    inserted,
    totalCorrected: round6(ledgerRow.totalCorrected),
  };
}
