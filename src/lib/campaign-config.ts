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
  // Task 7：campaign 级 bot 策略（bot_policy/bot_min_verdict/bot_redirect）；
  // 旧 KV 快照缺字段 → 点击侧按 off/confirmed/"" 回退（fail-open，回归不破）。
  botPolicy?: "off" | "tag" | "block" | "redirect" | "404";
  botMinVerdict?: "confirmed" | "suspected";
  botRedirect?: string;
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

export function normalizeSourceId(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 128);
}

export async function syncCampaignConfig(kv: KVNamespace | undefined, row: Record<string, unknown>): Promise<void> {
  if (!kv || typeof row.id !== "string") return;
  const value = buildCampaignConfig(row);
  if (value) await kv.put(campaignConfigKey(row.id), JSON.stringify(value));
}

/** Shared projection prevents reconciliation from drifting from management writes. */
export function buildCampaignConfig(row: Record<string, unknown>): CampaignConfig | null {
  if (typeof row.id !== "string") return null;
  return {
    campaignId: row.id,
    state: typeof row.state === "string" ? row.state : "active",
    defaultSourceId: normalizeSourceId(row.default_source_id),
    listMode: listModeOf(row.list_mode),
    blacklist: parseListRules(typeof row.blacklist === "string" ? row.blacklist : null),
    whitelist: parseListRules(typeof row.whitelist === "string" ? row.whitelist : null),
    blockRedirect: typeof row.block_redirect === "string" ? row.block_redirect.trim().slice(0, 2048) : "",
    // Task 7：zod 层已校验枚举/跳转，此处只做防御性收敛（旧行缺字段 → off/confirmed/""）。
    botPolicy:
      row.bot_policy === "tag" ||
      row.bot_policy === "block" ||
      row.bot_policy === "redirect" ||
      row.bot_policy === "404"
        ? row.bot_policy
        : "off",
    botMinVerdict: row.bot_min_verdict === "suspected" ? "suspected" : "confirmed",
    botRedirect: typeof row.bot_redirect === "string" ? row.bot_redirect.trim().slice(0, 2048) : "",
    // #103：zod 层已校验枚举（entities.ts flow_rotation），此处只做防御性收敛。
    flowRotation: row.flow_rotation === "sequential" || row.flow_rotation === "random" ? row.flow_rotation : "weighted",
    // #135：0029/0016 列防御性读取（同 flowRotation 判据；zod 已校验，双保险）。
    costModel:
      row.cost_model === "cpm" || row.cost_model === "cpa" || row.cost_model === "fixed" ? row.cost_model : "cpc",
    cost: Number.isFinite(Number(row.cost)) && Number(row.cost) >= 0 ? Number(row.cost) : 0,
    costAuto: row.cost_auto === 1 || row.cost_auto === true,
    // cookies_ttl 秒（1–31536000，对齐 entities.ts min/max）；界外/缺省 → null（跟踪默认）。
    cookiesTtl:
      Number.isInteger(Number(row.cookies_ttl)) && Number(row.cookies_ttl) >= 1 && Number(row.cookies_ttl) <= 31_536_000
        ? Number(row.cookies_ttl)
        : null,
    bindVisitors:
      row.bind_visitors === "s" || row.bind_visitors === "sl" || row.bind_visitors === "slo" ? row.bind_visitors : null,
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
    botPolicy: "off",
    botMinVerdict: "confirmed",
    botRedirect: "",
    flowRotation: "weighted",
    costModel: "cpc",
    cost: 0,
    costAuto: false,
    cookiesTtl: null,
    bindVisitors: null,
    bindingGeneration: null,
    sendSeReferrer: false,
    useTitleAsKeyword: false,
    sendQueryParams: false,
    parameters: [],
  };
}
