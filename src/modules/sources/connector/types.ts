/**
 * sources/connector/types.ts —— #928 流量源成本自动同步 Connector 抽象（只读优先）。
 *
 * 设计约束（对齐 docs/reviews/2026-12-06-automation-ai-strategy-review.md §3.4）：
 * - 只读：只拉取花费/报表与账户余额，绝不在 Worker 内执行建/停 Campaign 等写操作。
 * - 凭据安全：配置中只存 secret 引用名（如 TRILLION_API_KEY），明文绝不进 D1/KV/日志。
 * - 纯 DTO：适配器把各平台响应归一为 SourceCostRecord（日/小时维度 + campaign/zone/spend/clicks/currency）。
 * - fetch 可注入：单测零外网；生产统一 10s 超时 + 有界行数。
 */

export const TRAFFIC_SOURCE_CONNECTOR_KINDS = [
  "trillion",
  "activerevenue",
  "propellerads",
  "taboola",
  "outbrain",
  "mgid",
  "meta",
  "tiktok",
] as const;
export type TrafficSourceConnectorKind = (typeof TRAFFIC_SOURCE_CONNECTOR_KINDS)[number];

export type TrafficSourceCapability = "cost" | "balance";

export type ConnectorSyncMode = "manual" | "scheduled";
export type ConnectorUpdatePolicy = "upsert" | "preview_only";

/**
 * 平台鉴权模式（按适配器解释）：
 * - token：静态/长期访问令牌；Taboola 为 OAuth access token，Outbrain 为 OB-TOKEN-V1，MGID 为 32 位静态 token，
 *   Meta 为长期 access token，TikTok 为 Access-Token。
 * - client_credentials：Taboola OAuth2 client_id + client_secret；401 时单次重新换取 token。
 * - password：Outbrain 用户名/密码 Basic 登录换取 30 天 token（仅缺 token 或 401 时调用，登录接口限 2 次/小时）。
 * - oauth：Meta 用 fb_exchange_token 换长期 token；TikTok 用 refresh_token 换 access token（401 时单次刷新）。
 */
export type TrafficSourceAuthMode = "token" | "client_credentials" | "password" | "oauth";

/** 存在 KV 的只读连接器配置（API 令牌密文另存 D1 connector_credentials，不含明文凭据）。 */
export interface TrafficSourceConnectorConfig {
  kind: TrafficSourceConnectorKind;
  /** 可选自定义 API Base URL（测试/代理覆盖用，默认各平台官方端点）。 */
  baseUrl?: string;
  /** 对应的 Worker Secret / 环境变量名（例如 "TRILLION_API_KEY"、"SSP_API_TOKEN"），作兜底兼容。 */
  secretRef?: string;
  /** ActiveRevenue 等用户名+密码式平台的用户名 secret 引用名。 */
  usernameRef?: string;
  /** ActiveRevenue 等密码式平台的密码 secret 引用名。 */
  passwordRef?: string;
  /** 平台侧币种（缺省 USD）。 */
  currency?: string;
  /** 平台账户/客户端 ID：Taboola account_id、MGID client id（Outbrain 用 marketerId，Meta/TikTok 用 advertiserId）。 */
  accountId?: string;
  /** Outbrain marketer ID（`/reports/marketers/{id}/...`）。 */
  marketerId?: string;
  /** 广告账户/广告主 ID：TikTok advertiser_id、Meta ad account id（`act_<digits>` 或纯数字）。 */
  advertiserId?: string;
  /** 鉴权模式（缺省按平台默认：Taboola=client_credentials，其余=token）。 */
  authMode?: TrafficSourceAuthMode;
  /** 平台 API 版本（Meta 缺省 v23.0；TikTok 缺省 v1.3）。 */
  apiVersion?: string;
  /** OAuth 刷新令牌 secret 引用名（TikTok oauth 模式使用；缺省 TIKTOK_REFRESH_TOKEN）。 */
  refreshTokenRef?: string;
  /** 同步触发模式：manual（仅手动）| scheduled（Cron 定时自动同步）。 */
  syncMode?: ConnectorSyncMode;
  /** 定时同步间隔（分钟）：15 / 30 / 60 / 360 / 1440。 */
  syncIntervalMinutes?: number;
  /** 更新策略：upsert（自动写入账本）| preview_only（仅预览不落账本）。 */
  updatePolicy?: ConnectorUpdatePolicy;
  /** 最近一次同步时间 / 状态 / 摘要（供 UI 与 Cron 调度判断）。 */
  lastSyncedAt?: string;
  lastSyncStatus?: "ok" | "error";
  lastSyncSummary?: string;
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
  /** 可选响应头访问器（用于读取 Retry-After；测试 mock 可不提供）。 */
  headers?: { get(name: string): string | null };
}

export interface SourceFetchContext {
  fetch: (url: string, init?: SourceFetchInit) => Promise<SourceFetchResponse>;
  /** 根据 secret 引用名从 Worker env 读取密钥值（绝不落盘/回显）。 */
  resolveSecret: (ref: string) => string | undefined;
  /** 单次拉取最大行数上限（防内存/额度爆炸）。 */
  maxRows: number;
  /** 可选：重试退避注入点（单测传 no-op 避免真实等待；生产缺省 setTimeout）。 */
  sleep?: (ms: number) => Promise<void>;
  /** 可选：单次 HTTP 请求超时覆盖（缺省 7s；生产 timedFetch 另有 10s AbortController 兜底）。 */
  requestTimeoutMs?: number;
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
  /** 平台转换数（可选；仅用于报表/对账参考，成本账本以 spend/clicks 为准）。 */
  conversions?: number;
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
