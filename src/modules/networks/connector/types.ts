/**
 * connector/types.ts —— 联盟网络 Connector 抽象（深度拓展：把联盟侧数据自动拉进 tracker）。
 *
 * 设计要点：
 *   - capability 声明式：不同联盟支持度不同（有的只给 offer，有的给转化/余额），调用方按能力降级，
 *     不假装所有联盟都全能力。
 *   - 纯 DTO：适配器只负责「外部格式 → ConnectorDTO」，写库与幂等由 sync 层统一（避免每个适配器
 *     重复实现幂等，也避免适配器直接触 DB）。
 *   - fetch 可注入：便于单测不触网。
 */

/** 支持的连接器类型：generic_csv（CSV 导出源）与 generic_json（REST JSON 接口，支持 offers/conversions/balance）。 */
export const CONNECTOR_KINDS = ["generic_csv", "generic_json"] as const;
export type ConnectorKind = (typeof CONNECTOR_KINDS)[number];

export type ConnectorCapability = "offers" | "conversions" | "balance";

export type NetworkSyncMode = "manual" | "scheduled";
export type NetworkUpdatePolicy = "upsert" | "create_only" | "preview_only";

/** 每个 network 的 connector 配置（存 KV，按 networkId 隔离；API 令牌密文另存 D1 connector_credentials）。 */
export interface ConnectorConfig {
  kind: ConnectorKind;
  /** 可选平台基础 URL（如 https://api.partnerboost.com），未填 offersUrl 时可作为前缀提示。 */
  baseUrl?: string;
  /** offer 列表接口/CSV 的 URL。 */
  offersUrl?: string;
  /** 转化接口/CSV 的 URL；支持 {from}/{to}（ISO 日期）占位，由 time range 填充。 */
  conversionsUrl?: string;
  /** 账户余额 JSON 接口 URL（`generic_json` 支持）。 */
  balanceUrl?: string;
  /** JSON 响应内数组字段路径（如 `data.offers`；留空则自动探测数组或 data/items/offers/conversions/rows/results）。 */
  itemsPath?: string;
  /** 首行是否为表头（默认 true，CSV 适用）。 */
  headerRow?: boolean;
  /** 同步触发模式：manual（手动）| scheduled（定时自动同步）。 */
  syncMode?: NetworkSyncMode;
  /** 定时同步间隔（分钟）：15 / 30 / 60 / 360 / 1440。 */
  syncIntervalMinutes?: number;
  /** Offer 更新策略：upsert（新增+更新）| create_only（仅新增不改已有）| preview_only（只预览）。 */
  updatePolicy?: NetworkUpdatePolicy;
  /** 上次同步时间与摘要。 */
  lastSyncedAt?: string;
  lastSyncStatus?: "ok" | "error";
  lastSyncSummary?: string;
}

/** 联盟侧账户余额归一化结果。 */
export interface ConnectorBalance {
  balance: number;
  currency?: string;
  updatedAt?: string;
}

/** 单次拉取的注入上下文（便于测试与限流/超时统一控制）。 */
export interface FetchContext {
  fetch: (url: string) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;
  /** 单次拉取行数上限（防额度炸）。 */
  maxRows: number;
}

export interface TimeRange {
  from: string;
  to: string;
}

/** 联盟侧 offer 归一化结果。 */
export interface ConnectorOffer {
  name: string;
  url: string;
  status: "active" | "paused" | "archived";
  payout?: number;
  currency?: string;
  /** 联盟侧 offer id（用于对账/回填，可选）。 */
  networkOfferId?: string;
  /** 商家/品牌名（用于智能自动命名，可选）。 */
  merchantName?: string;
  /** 商家域名（用于智能自动命名，可选）。 */
  domain?: string;
  /** 目标国家代码列表（用于智能自动命名，可选）。 */
  countries?: string[];
}

/** 联盟侧转化归一化结果（conversionId 必须稳定，充当幂等键）。 */
export interface ConnectorConversion {
  conversionId: string;
  clickId: string;
  status: string;
  revenue?: number;
  payout?: number;
  currency?: string;
  createdAt?: string;
}

export interface NetworkConnector {
  kind: ConnectorKind;
  capabilities: ReadonlySet<ConnectorCapability>;
  listOffers(cfg: ConnectorConfig, ctx: FetchContext): Promise<ConnectorOffer[]>;
  listConversions(cfg: ConnectorConfig, ctx: FetchContext, range: TimeRange): Promise<ConnectorConversion[]>;
  getBalance?(cfg: ConnectorConfig, ctx: FetchContext): Promise<ConnectorBalance | null>;
}

/** 同步计划动作（纯数据，不含 DB 操作；便于单测覆盖幂等语义）。 */
export type SyncAction<T> = { op: "create"; row: T } | { op: "update"; row: T } | { op: "unchanged"; row: T };

export interface SyncPlan<T> {
  create: T[];
  update: T[];
  unchanged: T[];
}
