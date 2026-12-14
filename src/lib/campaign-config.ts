// campaign-config.ts —— Campaign 级点击配置的 KV 写穿（F2 默认 source / F3 状态门禁）。
// D1 是唯一真源；DOMAIN_CONFIG_CACHE 只是点击热路径的 L3 读缓存。
// 每次 campaign CRUD 都写键（含 state），点击侧据此拒绝 inactive campaign；
// 键缺失视为历史数据（fail-open，不阻断点击），避免未回填的存量 campaign 全部 404。
import { listModeOf, parseListRules, type ListRule } from "./list-rules";
import { storedInboundAliases } from "./source-config";
import type { InboundAliases } from "../../shared/flow-filters";
// #135 成本类型单一真源（算法见 cost-model.ts，此段只投影保存字段）。
import type { CostModel } from "./cost-model";

export type { CostModel } from "./cost-model";

export interface CampaignConfig {
  campaignId: string;
  state: string; // active | inactive | archived（墓碑）
  defaultSourceId: string;
  // F7 #9 黑白名单（点击热路径快照；缺失/旧缓存 → 空规则，不过滤）
  listMode: "blacklist" | "whitelist";
  blacklist: ListRule[];
  whitelist: ListRule[];
  blockRedirect: string;
  // #103：Flow 轮换档位（点击侧 Regular 组抽签策略）。旧缓存/墓碑无该字段 → undefined，
  // 点击侧按 "weighted" 回退（回归不破）。
  flowRotation?: "weighted" | "sequential" | "random";
  // #135 运行时消费（0029 存储列已上 main）。旧缓存/墓碑无新字段 → undefined，
  // 点击侧按默认回退（cost 0 / 判重 TTL 30min / 无真实 visitor 绑定）。
  costModel?: CostModel;
  cost?: number; // 静态成本原值；per-click 折算在点击侧（cpm /1000）
  costAuto?: boolean; // true = 出站 cost 别名参数命中时优先于静态 cost
  cookiesTtl?: number | null; // 秒（1–31536000）；null = 判重 30min / 独立 visitor 绑定 24h
  bindVisitors?: "s" | "sl" | "slo" | null; // s = Regular Flow 绑定；sl/slo 暂只保留旧判重维度
  /** #1033 点击状态分档策略：auto | edge | tracked | exact（null/undefined 视为 auto）。 */
  statePolicy?: "auto" | "edge" | "tracked" | "exact" | null;
  bindingGeneration?: string | null; // Persisted binding-policy epoch; display metadata does not reset visitors.
  sendSeReferrer?: boolean;
  useTitleAsKeyword?: boolean;
  sendQueryParams?: boolean;
  parameters?: Array<{ name: string; value: string }>;
  inboundAliases?: InboundAliases;
}

export function campaignConfigKey(campaignId: string): string {
  return `campaign:${campaignId}`;
}

/** 从行值中取白名单枚举之一；不在集内/类型不符 → fallback。 */
function pickOneOf<T extends string>(raw: unknown, allowed: readonly T[], fallback: T): T {
  return typeof raw === "string" && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
}

/** 白名单枚举或 null（可空配置项）。 */
function pickOneOfOrNull<T extends string>(raw: unknown, allowed: readonly T[]): T | null {
  return typeof raw === "string" && (allowed as readonly string[]).includes(raw) ? (raw as T) : null;
}

/** 整数且落在 [min,max] → 数字；否则 null。 */
function intInRange(raw: unknown, min: number, max: number): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

/** 有限非负数，否则 0。 */
function finiteNonNegative(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/** 去控制字符（\u0000-\u001f、\u007f）、trim、截断到 max。 */
function cleanControlChars(raw: string): string {
  let out = "";
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    if (code > 0x1f && code !== 0x7f) out += ch;
  }
  return out;
}

export function normalizeSourceId(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return cleanControlChars(raw).trim().slice(0, 128);
}

export async function syncCampaignConfig(kv: KVNamespace | undefined, row: Record<string, unknown>): Promise<void> {
  if (!kv || typeof row.id !== "string") return;
  const value = buildCampaignConfig(row);
  if (value) await kv.put(campaignConfigKey(row.id), JSON.stringify(value));
}

/** Shared projection prevents reconciliation from drifting from management writes. */
export function buildCampaignConfig(row: Record<string, unknown>): CampaignConfig | null {
  if (typeof row.id !== "string") return null;
  const blacklistRaw = typeof row.blacklist === "string" ? row.blacklist : null;
  const whitelistRaw = typeof row.whitelist === "string" ? row.whitelist : null;
  return {
    campaignId: row.id,
    state: typeof row.state === "string" ? row.state : "active",
    defaultSourceId: normalizeSourceId(row.default_source_id),
    listMode: listModeOf(row.list_mode),
    blacklist: parseListRules(blacklistRaw),
    whitelist: parseListRules(whitelistRaw),
    blockRedirect: typeof row.block_redirect === "string" ? row.block_redirect.trim().slice(0, 2048) : "",
    // #103：zod 层已校验枚举（entities.ts flow_rotation），此处只做防御性收敛。
    flowRotation: pickOneOf(row.flow_rotation, ["sequential", "random"] as const, "weighted"),
    // #135/#936：0029/0016 列防御性读取（同 flowRotation 判据；zod 已校验，双保险）。
    costModel: pickOneOf(row.cost_model, ["cpm", "cpv", "cpa", "fixed"] as const, "cpc"),
    cost: finiteNonNegative(row.cost),
    costAuto: row.cost_auto === 1 || row.cost_auto === true,
    // cookies_ttl 秒（1–31536000，对齐 entities.ts min/max）；界外/缺省 → null（跟踪默认）。
    cookiesTtl: intInRange(row.cookies_ttl, 1, 31_536_000),
    bindVisitors: pickOneOfOrNull(row.bind_visitors, ["s", "sl", "slo"] as const),
    statePolicy: pickOneOfOrNull(row.state_policy, ["auto", "edge", "tracked", "exact"] as const),
    bindingGeneration:
      typeof row.binding_generation === "string" &&
      row.binding_generation.length > 0 &&
      row.binding_generation.length <= 128
        ? row.binding_generation
        : null,
    sendSeReferrer: row.send_se_referrer === 1 || row.send_se_referrer === true,
    useTitleAsKeyword: row.use_title_as_keyword === 1 || row.use_title_as_keyword === true,
    sendQueryParams: row.send_query_params === 1 || row.send_query_params === true,
    parameters: parseCampaignParameters(row.parameters),
    inboundAliases: storedInboundAliases(row.inbound_parameters),
  };
}

function parseCampaignParameters(raw: unknown): Array<{ name: string; value: string }> {
  if (typeof raw !== "string" || raw.length > 20_000) return [];
  try {
    const rows: unknown = JSON.parse(raw);
    if (!Array.isArray(rows)) return [];
    return rows
      .filter(
        (row): row is { name: string; value: string } =>
          !!row &&
          typeof row === "object" &&
          typeof row.name === "string" &&
          typeof row.value === "string" &&
          row.name.trim().length > 0 &&
          row.name.length <= 100 &&
          row.value.length <= 2048,
      )
      .slice(0, 50)
      .map(({ name, value }) => ({ name: name.trim(), value }));
  } catch {
    return [];
  }
}

/** F7 #7：归档墓碑。点击侧对「键缺失」是 fail-open（兼容存量数据），
 *  因此归档/永久删除不能只删键，否则已签发链接会继续接流量。
 *  墓碑**不设 TTL**；恢复时由 syncCampaignConfig 覆盖为真实配置。 */
export async function tombstoneCampaignConfig(kv: KVNamespace | undefined, campaignId: string): Promise<void> {
  if (!kv) return;
  await kv.put(campaignConfigKey(campaignId), JSON.stringify(buildCampaignTombstone(campaignId)));
}

export function buildCampaignTombstone(campaignId: string): CampaignConfig {
  return {
    campaignId,
    state: "archived",
    defaultSourceId: "",
    listMode: "blacklist",
    blacklist: [],
    whitelist: [],
    blockRedirect: "",
    flowRotation: "weighted",
    costModel: "cpc",
    cost: 0,
    costAuto: false,
    cookiesTtl: null,
    bindVisitors: null,
    statePolicy: null,
    bindingGeneration: null,
    sendSeReferrer: false,
    useTitleAsKeyword: false,
    sendQueryParams: false,
    parameters: [],
  };
}
