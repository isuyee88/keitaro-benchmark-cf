/**
 * sources/connector/types.ts —— #928 流量源成本自动同步 Connector 抽象（只读优先）。
 *
 * 设计约束（对齐 docs/reviews/2026-12-06-automation-ai-strategy-review.md §3.4）：
 * - 只读：只拉取花费/报表与账户余额，绝不在 Worker 内执行建/停 Campaign 等写操作。
 * - 凭据安全：配置中只存 secret 引用名（如 TRILLION_API_KEY），明文绝不进 D1/KV/日志。
 * - 纯 DTO：适配器把各平台响应归一为 SourceCostRecord（日/小时维度 + campaign/zone/spend/clicks/currency）。
 * - fetch 可注入：单测零外网；生产统一 10s 超时 + 有界行数。
 */

export const TRAFFIC_SOURCE_CONNECTOR_KINDS = ["trillion", "activerevenue", "propellerads"] as const;
export type TrafficSourceConnectorKind = (typeof TRAFFIC_SOURCE_CONNECTOR_KINDS)[number];

export type TrafficSourceCapability = "cost" | "balance";

/** 存在 KV 的只读连接器配置（只存 secret 引用名与端点配置，不含明文凭据）。 */
export interface TrafficSourceConnectorConfig {
  kind: TrafficSourceConnectorKind;
  /** 可选自定义 API Base URL（测试/代理覆盖用，默认各平台官方端点）。 */
  baseUrl?: string;
  /** 对应的 Worker Secret / 环境变量名（例如 "TRILLION_API_KEY"、"SSP_API_TOKEN"）。 */
  secretRef?: string;
  /** ActiveRevenue 等用户名+密码式平台的用户名 secret 引用名。 */
  usernameRef?: string;
  /** ActiveRevenue 等密码式平台的密码 secret 引用名。 */
  passwordRef?: string;
  /** 平台侧币种（缺省 USD）。 */
  currency?: string;
  /** 外部 Campaign ID → 本系统 Campaign ID 映射（可选）。 */
  campaignMap?: Record<string, string>;
}

export interface SourceFetchInit {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
}

export interface SourceFetchResponse {
  ok: boolean;
  status: number;
  text: () => Promise<string>;
}

export interface SourceFetchContext {
  fetch: (url: string, init?: SourceFetchInit) => Promise<SourceFetchResponse>;
  /** 根据 secret 引用名从 Worker env 读取密钥值（绝不落盘/回显）。 */
  resolveSecret: (ref: string) => string | undefined;
  /** 单次拉取最大行数上限（防内存/额度爆炸）。 */
  maxRows: number;
}

export interface CostSyncRange {
  /** YYYY-MM-DD（UTC 或平台日界） */
  from: string;
  /** YYYY-MM-DD */
  to: string;
}

/** 归一后的平台花费行（可按 date × externalCampaignId × zoneId 精确落到成本账本）。 */
export interface SourceCostRecord {
  date: string;
  externalCampaignId: string;
  externalCampaignName?: string;
  zoneId?: string;
  clicks: number;
  impressions?: number;
  spend: number;
  currency: string;
  /** 计算出的每点击成本（spend / clicks；clicks=0 时为 0）。 */
  cpc: number;
}

export interface SourceBalance {
  balance: number;
  currency: string;
  asOf: string;
}

export interface TrafficSourceConnector {
  kind: TrafficSourceConnectorKind;
  capabilities: ReadonlySet<TrafficSourceCapability>;
  fetchCosts(
    cfg: TrafficSourceConnectorConfig,
    ctx: SourceFetchContext,
    range: CostSyncRange,
  ): Promise<SourceCostRecord[]>;
  fetchBalance?(cfg: TrafficSourceConnectorConfig, ctx: SourceFetchContext): Promise<SourceBalance | null>;
}
