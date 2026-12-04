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
// - b14–18=Sub1–5, b19=network, b20=context; d8=schema version.
export interface ClickAnalyticsRow {
  subIds?: readonly string[];
  requestContext?: ClickRequestContext;
  context?: Record<string, unknown>;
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
  cost: number; // 点击时解析的投流成本。
  revenue: number; // 点击事件占位；转化收入由 D1 转化记录读取。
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
  // an unrepresentable event must never become a different ID or interrupt the redirect.
  const bytes = point.blobs.reduce((sum, value) => sum + utf8Length(value), 0);
  const indexBytes = utf8Length(row.campaignId);
  if (bytes > CLICK_BLOB_SOFT_LIMIT || indexBytes > 96) {
    console.warn({
      event: "click_ae_projection_skipped",
      reason: indexBytes > 96 ? "index_budget" : "blob_budget",
      blobBytes: bytes,
      indexBytes,
      blobLimit: CLICK_BLOB_SOFT_LIMIT,
      indexLimit: 96,
      schemaVersion: CLICK_SCHEMA_VERSION,
    });
    return;
  }
  ae.writeDataPoint(point);
}
