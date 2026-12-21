import type { MiddlewareRoutingRule } from "../../../shared/middleware-routing";
// Settings API 客户端与共享类型（M6.4）。
// 服务端契约见 src/routes/settings.ts：GET 全量（默认值 + 覆盖），PUT 单页。
import { apiFetch } from "./api";
import { parseSettingsResponse, SettingsResponseError } from "./settings-retry";
import type { IpDbCadence, IpDbSettings, IpDbSource } from "../../../shared/ip-db-sources";
import type { IpReputationSettings } from "../../../shared/ip-reputation";

export interface MainSettings {
  landingPath: string;
  currency: string;
  /** 成本/收入金额显示小数位（0..6，默认 2；低单价如 0.0004 可设 4 或 6）。 */
  moneyDecimals?: number;
  s2sTimeoutSeconds: number;
  /** #444 归因窗口（分钟）；超窗回传 422。 */
  attributionWindowMinutes: number;
  /** #947/#942：报表「今天」日界时区（IANA，服务端 #1002 校验）。 */
  reportTimezone: string;
  redirectionMiddlewareUrl?: string;
  middlewareRoutingRules?: MiddlewareRoutingRule[];
  middlewareAllowedHosts?: string;
  autosave: boolean;
  adminByIp: boolean;
  trackingCookies: boolean;
  phpLandings: boolean;
  ignorePrefetch: boolean;
  aliases: Record<string, string>;
}

export interface BotSettings {
  uaRules?: import("../../../shared/bot-ua").BotUaRule[];
  enableUserAgentList: boolean;
  enableIpList: boolean;
  emptyUaAsBot: boolean;
  skipBotCost: boolean;
  extraIpList: string;
  extraSignatures: string;
  // #304：数据中心 ASN 名单（内置 + 自定义）与信任 ASN/IP 排除名单（影子观察，不改 isBot 行为）。
  enableDatacenterAsnList: boolean;
  customAsnList: string;
  enableTrustedBotList: boolean;
  trustedAsnList: string;
  trustedIpList: string;
  /** #446 多信号证据档位：shadow 只观察，enforce 达阈值即判 Bot。 */
  evidenceMode: "shadow" | "enforce";
  evidenceThreshold: number;
}

export interface SystemSettings {
  auditLogRetentionDays: number;
  lpTokenMinutes: number;
  archiveRetentionDays: number;
  reportDisplay: "tree" | "table";
  reportConversionDate: "click" | "conversion";
  statsEnabled: boolean;
  statsRetentionDays: number;
  postbackQueueDelaySeconds: number;
  s2sRetryBaseSeconds: number;
  reportCacheTtlSeconds: number;
  statsCacheTtlSeconds: number;
  backfillIntervalMinutes: number;
}

export interface PrivacySettings {
  allowCollectingData: boolean;
}

export interface PostbackAliases {
  subid: string[];
  status: string[];
  payout: string[];
  tid: string[];
  date: string[];
}

export interface PostbackSettings {
  aliases: PostbackAliases;
}

export interface CustomMetric {
  id: string;
  name: string;
  formula: string;
  format: "number" | "money" | "percent";
  decimals: number;
  /** #48 Highlighting：条件格式规则（≤2 条，求值 shared/custom-metrics.ts highlightTone）。 */
  highlighting: Array<{ op: "<" | "<=" | ">" | ">="; threshold: number; tone: "neg" | "pos" }>;
}

export interface ConversionType {
  id: string;
  name: string;
  values: string[];
  includeInConversions: boolean;
  includeInRevenue: boolean;
  sendPostback: boolean;
  /** #49：Next statuses——有向合法流转（类型 id 清单）。 */
  nextStatuses: string[];
  offerCapacity?: "increase" | "decrease" | "ignore";
  /** #296：Tracking 代码片段（Postback URL/Pixel/JS Script），JSON 配置持久化，UI 编辑区。 */
  trackingSnippet?: string;
}

export interface GeoProfile {
  id: string;
  name: string;
  countries: string[];
}

export interface TemplateSlot {
  key: string; // cost | src_clid | t1..t20
  parameter: string;
  placeholder: string;
  label: string;
  role: string | null;
  enabled: boolean;
}

export interface SourceTemplate {
  id: string;
  name: string;
  transMode: string | null;
  tokenString: string | null;
  slots: TemplateSlot[];
  basedOn: string[];
}

export interface NetworkPostbackHolder {
  clid: string | null;
  payout: string | null;
  currency: string | null;
  txid: string | null;
  event: string | null;
  status: string | null;
  uri: string | null;
}

export interface NetworkTemplate {
  id: string;
  name: string;
  preferMethod: string | null;
  autoClickId: { enable: boolean; suffix: string; clidParam: string };
  postbackHolder: NetworkPostbackHolder;
  basedOn: string[];
}

export interface SettingsBundle {
  keys: string[];
  settings: {
    main: MainSettings;
    bots: BotSettings;
    system: SystemSettings;
    privacy: PrivacySettings;
    postback: PostbackSettings;
    custom_metrics: { items: CustomMetric[] };
    conversion_types: { items: ConversionType[] };
    geo_profiles: { items: GeoProfile[] };
    templates: { sources: SourceTemplate[]; networks: NetworkTemplate[] };
    ip_dbs: IpDbSettings;
    ip_reputation: IpReputationSettings;
  };
  /** #499 D08：只读 effective 元数据（Archive 打开时实际生效的逐字段值；旧后端可缺省）。 */
  settingsEffective?: {
    system: { archiveRetentionDays: number | null };
  };
  postback: { path: string; key: string; method: string };
}

export type SettingsKey = keyof SettingsBundle["settings"];

export function fetchSettings(): Promise<SettingsBundle & { ok: true }> {
  return apiFetch<unknown>("/api/admin/settings").then((value) =>
    parseSettingsResponse<SettingsBundle & { ok: true }>(value),
  );
}

export function saveSettings(
  key: SettingsKey,
  value: unknown,
): Promise<{ ok: true; key: SettingsKey; value: unknown }> {
  return apiFetch(`/api/admin/settings/${key}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  });
}

// #613：设置审计只读视图（服务端投影：白名单顶层字段名、无值、封顶 25 条）。
export interface SettingsAuditEntry {
  id: number;
  actor: string;
  key: string;
  changedAt: string;
  firstSave: boolean;
  changedFields: string[];
}

export interface SettingsAuditViewResponse {
  ok: true;
  projection: "view";
  limit: number;
  rows: SettingsAuditEntry[];
}

/** 严格解析 view 响应：顺序/类型逐项校验，rows≤25；任何结构不符直接抛错（读失败绝不伪装成空列表）。 */
export function parseAuditViewResponse(value: unknown): SettingsAuditViewResponse {
  const v = value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  if (
    !v ||
    v.ok !== true ||
    v.projection !== "view" ||
    typeof v.limit !== "number" ||
    !Array.isArray(v.rows) ||
    v.rows.length > 25
  ) {
    throw new SettingsResponseError("audit");
  }
  const rows = (v.rows as unknown[]).map((raw) => {
    const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
    if (
      !r ||
      typeof r.id !== "number" ||
      typeof r.actor !== "string" ||
      typeof r.key !== "string" ||
      typeof r.changedAt !== "string" ||
      typeof r.firstSave !== "boolean" ||
      !Array.isArray(r.changedFields) ||
      !(r.changedFields as unknown[]).every((f) => typeof f === "string")
    ) {
      throw new SettingsResponseError("audit");
    }
    return {
      id: r.id,
      actor: r.actor,
      key: r.key,
      changedAt: r.changedAt,
      firstSave: r.firstSave,
      changedFields: r.changedFields as string[],
    } satisfies SettingsAuditEntry;
  });
  return { ok: true, projection: "view", limit: v.limit, rows };
}

export function fetchSettingsAudit(limit = 25, signal?: AbortSignal): Promise<SettingsAuditViewResponse> {
  return apiFetch<unknown>(`/api/admin/settings/audit?projection=view&limit=${limit}`, { signal }).then(
    parseAuditViewResponse,
  );
}

export type IpDbStateStatus = "never" | "ok" | "error";

export interface IpDbState {
  sourceId: string;
  status: IpDbStateStatus;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  etag: string | null;
  lastModified: string | null;
  bytes: number | null;
  records: number | null;
  sha256: string | null;
  httpStatus: number | null;
  error: string | null;
}

/** GET /api/admin/ip-dbs：目录 + 归一化配置 + 每源抓取状态。 */
export interface IpDbIndexStatus {
  generation: string | null;
  builtAt: string | null;
  sources: Record<string, number> | null;
  buckets: { v4: number; v6: number } | null;
}

export interface IpDbStatus {
  ok: true;
  config: IpDbSettings;
  sources: IpDbCatalogEntry[];
  index?: IpDbIndexStatus | null;
}

export interface IpDbCatalogEntry extends IpDbSource {
  enabled: boolean;
  cadence: IpDbCadence;
  state: IpDbState;
}

export interface IpDbUpdateResult {
  id: string;
  status: "ok" | "error" | "skipped";
  httpStatus: number | null;
  bytes: number | null;
  records: number | null;
  sha256: string | null;
  error: string | null;
}

export interface IpDbUpdateResponse {
  ok: true;
  results: IpDbUpdateResult[];
}

export function fetchIpDbs(): Promise<IpDbStatus> {
  return apiFetch<IpDbStatus>("/api/admin/ip-dbs");
}

/** 缺省 ids=undefined → POST {}（服务端按配置里启用的 source 更新）。 */
export function updateIpDbs(ids?: string[]): Promise<IpDbUpdateResponse> {
  return apiFetch<IpDbUpdateResponse>("/api/admin/ip-dbs/update", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(ids && ids.length > 0 ? { ids } : {}),
  });
}

export function rebuildIpDbIndex(): Promise<{ ok: true; index: { generation: string; keysWritten: number } }> {
  return apiFetch("/api/admin/ip-dbs/index/rebuild", { method: "POST" });
}

/** 别名键顺序与参考 Main → Global aliases 一致（7 通用 + 10 sub_id）。 */
export const ALIAS_KEYS = [
  "keyword",
  "cost",
  "currency",
  "external_id",
  "creative_id",
  "ad_campaign_id",
  "source",
  ...Array.from({ length: 10 }, (_, i) => `sub_id_${i + 1}`),
];

export function newId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}
