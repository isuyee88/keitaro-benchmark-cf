// campaign-config.ts —— Campaign 级点击配置的 KV 写穿（F2 默认 source / F3 状态门禁）。
// D1 是唯一真源；DOMAIN_CONFIG_CACHE 只是点击热路径的 L3 读缓存。
// 每次 campaign CRUD 都写键（含 state），点击侧据此拒绝 inactive campaign；
// 键缺失视为历史数据（fail-open，不阻断点击），避免未回填的存量 campaign 全部 404。
import { CACHE_TTL } from "./cache";
import { listModeOf, parseListRules, type ListRule } from "./list-rules";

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
  const value: CampaignConfig = {
    campaignId: row.id,
    state: typeof row.state === "string" ? row.state : "active",
    defaultSourceId: normalizeSourceId(row.default_source_id),
    listMode: listModeOf(row.list_mode),
    blacklist: parseListRules(typeof row.blacklist === "string" ? row.blacklist : null),
    whitelist: parseListRules(typeof row.whitelist === "string" ? row.whitelist : null),
    blockRedirect: typeof row.block_redirect === "string" ? row.block_redirect.trim().slice(0, 2048) : "",
    // #103：zod 层已校验枚举（entities.ts flow_rotation），此处只做防御性收敛。
    flowRotation: row.flow_rotation === "sequential" || row.flow_rotation === "random" ? row.flow_rotation : "weighted",
  };
  await kv.put(campaignConfigKey(row.id), JSON.stringify(value), {
    expirationTtl: CACHE_TTL.campaignConfigKv,
  });
}

/** F7 #7：归档墓碑。点击侧对「键缺失」是 fail-open（兼容存量数据），
 *  因此归档/永久删除不能只删键，否则已签发链接会继续接流量。
 *  墓碑**不设 TTL**；恢复时由 syncCampaignConfig 覆盖为真实配置。 */
export async function tombstoneCampaignConfig(kv: KVNamespace | undefined, campaignId: string): Promise<void> {
  if (!kv) return;
  const value: CampaignConfig = {
    campaignId,
    state: "archived",
    defaultSourceId: "",
    listMode: "blacklist",
    blacklist: [],
    whitelist: [],
    blockRedirect: "",
    flowRotation: "weighted",
  };
  await kv.put(campaignConfigKey(campaignId), JSON.stringify(value));
}
