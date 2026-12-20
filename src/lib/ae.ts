import {
  CLICK_SCHEMA_VERSION,
  CLICK_BLOB_SOFT_LIMIT,
  CLICK_CONTEXT_MAX_BYTES,
  OUTBOUND_ACTION_CODES,
  utf8Length,
} from "../../shared/click-field-registry";
import { boundedJson, serializeClickRequestContext, type ClickRequestContext } from "./click-request-context";
// AE 槽位工厂：把一次「点击事件」映射到 AE 40 列布局契约（append-only）。
// 槽位布局冻结见 docs/90-PLAN.md §4.3 与 docs/m2-plan.md §2。
// - index = campaignId（宇内查询主键）
// - d4 为历史自定义常量 1；不等于 AE 平台生成的 _sample_interval，不控制采样。
// - b13 = subId（M5 启用；此前为预留空槽，只追加不改写既有列）
// - b14–18=Sub1–5, b19=network, b20=context; d8=schema version; d14–d16=分段耗时（schema v8）。
export interface ClickAnalyticsRow {
  subIds?: readonly string[];
  requestContext?: ClickRequestContext;
  context?: Record<string, unknown>;
  performance?: {
    config_loaded_ms?: number;
    ipdb_wait_ms: number;
    ipdb_wait_mode: string;
    /** #IPDB-Flat（方案 C）：扁平快照加载来源（memo/memo_swr/cache/kv/miss）与耗时（ms）。 */
    ipdb_flat_src?: string;
    ipdb_flat_ms?: number;
    ipdb_flat_status?: string;
    carrier_wait_ms: number;
    route_ready_ms?: number;
    isolate_first_click: boolean;
    cache: Record<string, unknown>;
  };
  campaignId: string;
  clickId: string;
  offerId: string;
  flowId: string;
  landingId: string;
  sourceId: string;
  subId: string;
  country: string;
  device: string;
  os: string;
  browser: string;
  isBot: string; // "1"/"0"
  referrer: string;
  ts: string; // ISO8601
  isUnique: number; // 1 = unique / 0 = repeat（DO 判定结果）
  // #347 stream 层（schema v3 起占 d5）：选中 flow 的判重结果；1=该 flow 判新 / 0=repeat 或未判定
  // （候选 flow 未判定的转发链父行、旧 stub 回退路径均写 0，不伪造判定）。
  streamUnique?: number;
  // #347 Phase 2 global 层（schema v4 起占 d6）：全 tracker 判重结果；1=判新 /
  // 0=repeat 或该层不可用/GLOBAL_UNIQUE_DO 缺失（null 不可用不得以 0 冒充「不唯一」以外语义，这里 0=未判定/非判新）。
  globalUnique?: number;
  // #65 TTB（schema v5 起占 d7）：time-to-bridge = 点击到达 → 生成首跳响应（302/HTML）前的 worker 耗时，毫秒。
  // 缺失/不可得时回退 0（聚合按 TTB_ABSENT 口径不计入平均，避免伪造）。
  // 2026-11-26 口径收紧：此前只有 flow-v2 分支写 d7，主 302 路径恒 0 → 真实用户耗时无法回读。
  // 现在四条写 AE 的点击路径（主 302 / direct-url / action / v2-independent）都写同一个值，
  // 等于 Server-Timing `worker;dur`（测试断言二者同源）。show_404 / do_nothing 不写 AE，故无 d7。
  // 注意：与 2026-11-26 之前的行不可直接比均值——旧行只有 v2 分支有值，样本口径不同。
  bridgeTimeMs?: number;
  // B 阶段（schema v6）：IP 信誉分（d9）与被规则拦截标记（d10，1=blocked）。
  // 旧行缺省为 0；报表/rollup 不读 d10，blocked 点击走独立 index，不影响既有口径。
  ipScore?: number;
  blocked?: 0 | 1;
  // v7（方案 A 增量槽位）：d11 = httpStatus，d12 = botScore，d13 = outboundActionCode
  httpStatus?: number;
  botScore?: number;
  outboundAction?: string;
  // #1187 v8（schema v8 起占 d14–d16）：点击热路径**已有** ph-* 检查点的差值，只复用现有
  // performance.now() 采样点，不新增 I/O、不改变 302 时序。目的：Server-Timing 只能逐次看，
  // 无法对历史/真实用户聚合归因；落进 AE 后可用一条 SQL 定位「哪一段变慢」。
  //   d14 = configMs   配置/路由解析段 = ph-config-loaded − ph-start（含 d1-live-config 回源）
  //   d15 = uniqueMs   同步判重段      = ph-post-uniqueness − ph-pre-uniqueness（0=本击没有同步判重）
  //   d16 = capacityMs Offer 容量段    = ph-post-capacity-offer − ph-pre-capacity-offer（0=未走容量回源）
  // **0 = 未采集**（该路径没有对应阶段标记：blocked / parent 行、无需判重、inline uncapped offer），
  // 也可能是真实 <1ms 的段四舍五入为 0——两者不可区分，故 0 不得解释成「一定没有耗时」。
  // 读侧先看「段值为 0 的覆盖率」再看非 0 样本的 P50/P95；schema ≤ v7 的历史行读到 0，不可与 v8 混算。
  // 越界截断到 CLICK_PHASE_MS_CAP，非有限值写 0（绝不写 NaN/Infinity 污染 AE 聚合）。
  configMs?: number;
  uniqueMs?: number;
  capacityMs?: number;
  cost: number; // 点击时解析的投流成本。
  revenue: number; // 点击事件占位；转化收入由 D1 转化记录读取。
}

/** d14–d16 分段耗时的上界（ms）：异常离群值截断而不是丢弃，避免一次卡顿污染整列聚合。 */
export const CLICK_PHASE_MS_CAP = 60_000;

/** 分段耗时只接受 [0, CLICK_PHASE_MS_CAP] 的有限毫秒值；缺失/非法 → 0（= 未采集）。 */
function boundedPhaseMs(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.min(CLICK_PHASE_MS_CAP, Math.max(0, Math.round(value)));
}

function buildClickContextJson(row: ClickAnalyticsRow): {
  indexedSubIds: string[];
  contextJson: string;
} {
  const rawSubIds = Array.from({ length: 10 }, (_, i) => row.subIds?.[i]);
  const subIdStates = rawSubIds.map((value) =>
    value === undefined
      ? "not_collected"
      : utf8Length(JSON.stringify(value)) > 258
        ? "not_projected"
        : value === ""
          ? "empty"
          : "present",
  );
  const subIds = rawSubIds.map((value, i) =>
    subIdStates[i] === "not_projected" || value === undefined ? null : value,
  );
  // b14–b18 已独立存 subId1–5，b20 仅保留 subId6–10（前 5 位置 null 避免重复占用 JSON 字节）。
  const contextSubIds = subIds.map((value, i) => (i < 5 ? null : value));
  const oversizeFields = rawSubIds.flatMap((_, i) => (subIdStates[i] === "not_projected" ? [`subId${i + 1}`] : []));
  const extra = Object.fromEntries(
    Object.entries(row.context ?? {}).filter(
      ([key, value]) =>
        !["subIds", "subIdStates", "oversizeFields", "projectionTruncated", "truncatedFields"].includes(key) &&
        value !== "" &&
        value !== undefined &&
        value !== null,
    ),
  );
  const contextJson = boundedJson(
    {
      subIds: contextSubIds,
      subIdStates,
      ...(oversizeFields.length ? { oversizeFields } : {}),
      ...extra,
    },
    CLICK_CONTEXT_MAX_BYTES,
  );
  return {
    indexedSubIds: subIds.slice(0, 5).map((value) => value ?? ""),
    contextJson,
  };
}

function resolveTelemetryDoubles(row: ClickAnalyticsRow): {
  botScore: number;
  outboundActionCode: number;
} {
  const rawAction = row.outboundAction ?? row.context?.outboundAction;
  const outboundAction = typeof rawAction === "string" ? rawAction : undefined;
  const outboundActionCode = outboundAction ? (OUTBOUND_ACTION_CODES[outboundAction] ?? 0) : 0;
  const rawBotScore = row.botScore ?? row.requestContext?.bot_score;
  const botScore = typeof rawBotScore === "number" && Number.isFinite(rawBotScore) ? rawBotScore : 0;
  return { botScore, outboundActionCode };
}

function blobByteLength(blobs: string[]): number {
  return blobs.reduce((sum, value) => sum + utf8Length(value), 0);
}

/**
 * 按分层预算裁剪非核心 AE blob，确保超长 referrer/subId/JSON 不丢失核心归因槽位（b1–b5、b12）。
 * 返回裁剪后的字节数与被清空字段名列表（绝不包含原始值）。
 */
function applyTieredBlobTruncation(blobs: string[]): { bytes: number; truncatedFields: string[] } {
  let bytes = blobByteLength(blobs);
  if (bytes <= CLICK_BLOB_SOFT_LIMIT) return { bytes, truncatedFields: [] };
  const truncatedFields: string[] = [];
  const tiers: Array<{ index: number; field: string; fallback: string }> = [
    { index: 19, field: "context", fallback: "{}" },
    { index: 18, field: "requestContext", fallback: "{}" },
    { index: 10, field: "referrer", fallback: "" },
    { index: 12, field: "subId", fallback: "" },
    { index: 17, field: "subId5", fallback: "" },
    { index: 16, field: "subId4", fallback: "" },
    { index: 15, field: "subId3", fallback: "" },
    { index: 14, field: "subId2", fallback: "" },
    { index: 13, field: "subId1", fallback: "" },
  ];
  for (const tier of tiers) {
    if (bytes <= CLICK_BLOB_SOFT_LIMIT) break;
    const current = blobs[tier.index];
    if (current === undefined || current === tier.fallback) continue;
    bytes -= utf8Length(current) - utf8Length(tier.fallback);
    blobs[tier.index] = tier.fallback;
    truncatedFields.push(tier.field);
  }
  return { bytes, truncatedFields };
}

function logAeBudgetEvent(
  event: "click_ae_projection_skipped" | "click_ae_projection_truncated",
  reason: "index_budget" | "blob_budget",
  extra: Record<string, unknown>,
): void {
  console.warn({
    event,
    reason,
    blobLimit: CLICK_BLOB_SOFT_LIMIT,
    indexLimit: 96,
    schemaVersion: CLICK_SCHEMA_VERSION,
    ...extra,
  });
}

function resolveClickBlobsWithinBudget(row: ClickAnalyticsRow, blobs: string[], contextJson: string): boolean {
  const indexBytes = utf8Length(row.campaignId);
  if (indexBytes > 96) {
    logAeBudgetEvent("click_ae_projection_skipped", "index_budget", {
      blobBytes: blobByteLength(blobs),
      indexBytes,
    });
    return false;
  }
  const initialBlobBytes = blobByteLength(blobs);
  const { bytes, truncatedFields } = applyTieredBlobTruncation(blobs);
  if (bytes > CLICK_BLOB_SOFT_LIMIT) {
    logAeBudgetEvent("click_ae_projection_skipped", "blob_budget", {
      blobBytes: bytes,
      indexBytes,
    });
    return false;
  }
  if (truncatedFields.length > 0) {
    logAeBudgetEvent("click_ae_projection_truncated", "blob_budget", {
      initialBlobBytes,
      blobBytes: bytes,
      truncatedFields,
    });
  }
  if (row.performance && truncatedFields.length === 0) {
    const field = `,"performance":${JSON.stringify(row.performance)}`;
    const fieldBytes = utf8Length(field);
    // Keep the existing click projection intact when the optional telemetry exceeds either budget.
    if (
      bytes + fieldBytes <= CLICK_BLOB_SOFT_LIMIT &&
      utf8Length(contextJson) + fieldBytes <= CLICK_CONTEXT_MAX_BYTES
    ) {
      blobs[19] = contextJson.slice(0, -1) + field + "}";
    }
  }
  return true;
}

/**
 * 按 AE 契约写入一个 datapoint。writeDataPoint 非阻塞，**不得 await**（避免拖慢热路径）。
 * 返回 void；调用方自行保留 row。
 */
export function writeClickDataPoint(ae: AnalyticsEngineDataset, row: ClickAnalyticsRow): void {
  // A legacy flattened subId has no reliable ordinal; never infer Sub ID 1 from it.
  const { indexedSubIds, contextJson } = buildClickContextJson(row);
  const { botScore, outboundActionCode } = resolveTelemetryDoubles(row);
  const point = {
    indexes: [row.campaignId],
    doubles: [
      row.isUnique, // d1
      row.cost, // d2
      row.revenue, // d3
      1, // d4 historical constant
      row.streamUnique ?? 0, // d5 streamUnique（#347 schema v3）
      row.globalUnique ?? 0, // d6 globalUnique（#347 Phase 2 schema v4）
      row.bridgeTimeMs ?? 0, // d7 bridge-time ms（#65 TTB, schema v5, 此前 reserved）
      CLICK_SCHEMA_VERSION, // d8 schema version
      row.ipScore ?? 0, // d9 IP reputation score（schema v6）
      row.blocked ?? 0, // d10 blocked-by-rule（schema v6；正常点击 0）
      row.httpStatus ?? 0, // d11 最终 HTTP 状态码（schema v7）
      botScore, // d12 Bot 评分（schema v7）
      outboundActionCode, // d13 出站动作枚举码（schema v7）
      boundedPhaseMs(row.configMs), // d14 配置段 ms（#1187 schema v8；0=未采集）
      boundedPhaseMs(row.uniqueMs), // d15 判重段 ms（0=未采集/未同步判重）
      boundedPhaseMs(row.capacityMs), // d16 容量段 ms（0=未采集/未回源）
    ],
    blobs: [
      row.clickId, // b1
      row.offerId, // b2
      row.flowId, // b3
      row.landingId, // b4
      row.sourceId, // b5（渠道；子渠道另落预留 blob，勿扩 b5）
      row.country, // b6
      row.device, // b7
      row.os, // b8
      row.browser, // b9
      row.isBot, // b10
      row.referrer, // b11
      row.ts, // b12
      row.subId, // b13（M5 启用：子渠道 ID）
      ...indexedSubIds,
      serializeClickRequestContext(row.requestContext ?? {}),
      contextJson,
    ],
  };
  // Keep the legacy equality/attribution contract intact. Optional JSON is bounded above;
  // when aggregate bytes exceed the soft budget, truncate non-core slots before ever skipping.
  if (!resolveClickBlobsWithinBudget(row, point.blobs, contextJson)) return;
  ae.writeDataPoint(point);
}
