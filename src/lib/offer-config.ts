// offer-config.ts —— 点击热路径 KV 配置的写穿/失效（PERF1 缓存一致性）。
// D1 是唯一真源；DOMAIN_CONFIG_CACHE 保存持久运行时快照。offer CRUD 成功后同步 KV：
// - 更新/创建：保留已有 alias/campaignId，覆盖点击侧的 URL、状态与跳转方式。
// - 删除：删 KV 键，避免继续跳到已删除 offer。
// 点击侧只读 KV，不回源 D1。缺失快照由管理保存或有界 Cron 修复重建。
import { normalizeRedirectType, type OfferRedirectType } from "./click-response";
import { queryAll, queryOne } from "../infra/db";
import { parseNetworkOfferParameters, type NetworkOfferParameter } from "./network-offer-parameters";
import { offerLandingMetadata, type OfferLandingMetadata } from "./offer-landing-metadata";
import {
  parseOfferMetadata,
  parseOfferProbeStatus,
  serializeOfferMetadata,
  type OfferMetadata,
  type OfferOutboundMode,
} from "../../shared/offer-metadata-runtime";

export interface OfferConfig extends OfferLandingMetadata {
  offerId: string;
  url: string;
  alias?: string;
  campaignId?: string;
  status?: string; // active | paused | archived；旧缓存缺省视为 active
  redirectType?: OfferRedirectType; // 旧缓存缺省 302；CRUD 保存时同步 D1 redirect_type
  networkOfferParameters?: NetworkOfferParameter[];
  outboundMode?: OfferOutboundMode;
  hideReferer?: boolean;
  probeFirstHopDomain?: string | null;
  probeLastHopDomain?: string | null;
  probeIntermediateDomains?: string[];
  offerMetadata?: OfferMetadata;
}

export function offerConfigKey(offerId: string): string {
  return `offer:${offerId}`;
}

export async function syncOfferConfig(
  kv: KVNamespace | undefined,
  row: Record<string, unknown>,
  db?: D1Database,
): Promise<void> {
  if (!kv || typeof row.id !== "string" || typeof row.url !== "string") return;
  const key = offerConfigKey(row.id);
  const existing = (await kv.get(key, "json")) as Partial<OfferConfig> | null;
  const source = db ? await readOfferPublicationRow(db, row.id) : row;
  if (!source || source.archived_at || source.status === "archived") {
    await kv.delete(key);
    return;
  }
  const value = buildOfferConfig(source, existing);
  if (value) await kv.put(key, JSON.stringify(value));
}

function buildProbeExtras(rawProbe: unknown): Partial<OfferConfig> {
  const probe = parseOfferProbeStatus(rawProbe);
  if (!probe) return {};
  const intermediateDomains = probe.domains.length > 2 ? probe.domains.slice(1, probe.domains.length - 1) : [];
  return {
    probeFirstHopDomain: probe.firstHopDomain,
    probeLastHopDomain: probe.lastHopDomain,
    probeIntermediateDomains: intermediateDomains,
  };
}

/** Shared projection for CRUD publication and bounded D1 reconciliation. */
export function buildOfferConfig(
  row: Record<string, unknown>,
  existing: Partial<OfferConfig> | null = null,
): OfferConfig | null {
  if (typeof row.id !== "string" || typeof row.url !== "string") return null;
  const networkOfferParameters = parseNetworkOfferParameters(row.network_offer_parameters);
  const hasParams = networkOfferParameters.length > 0 || existing?.networkOfferParameters !== undefined;
  return {
    ...existing,
    ...offerLandingMetadata(row),
    offerId: row.id,
    url: row.url,
    redirectType: normalizeRedirectType(row.redirect_type),
    ...(typeof row.status === "string" ? { status: row.status } : {}),
    ...(hasParams ? { networkOfferParameters } : {}),
    ...(row.outbound_mode === "redirect_302" ? { outboundMode: "redirect_302" as const } : {}),
    ...(row.hide_referer === 1 || row.hide_referer === true ? { hideReferer: true } : {}),
    ...buildProbeExtras(row.probe_status_json),
    ...(serializeOfferMetadata(parseOfferMetadata(row.metadata_json))
      ? { offerMetadata: parseOfferMetadata(row.metadata_json) }
      : {}),
  };
}

/** Same relationship projection is used by CRUD and bounded repair; no per-click refill is needed. */
export async function readOfferPublicationRow(db: D1Database, id: string): Promise<Record<string, unknown> | null> {
  const row = await queryOne<Record<string, unknown>>(
    db,
    "SELECT o.*, n.offer_parameters AS network_offer_parameters FROM offers o LEFT JOIN networks n ON n.id=o.network_id AND n.status='active' AND n.archived_at IS NULL WHERE o.id=?",
    [id],
  );
  return row ? { ...row, id: String(row.id) } : null;
}

/** Publish a bounded first page immediately; the existing Offer sweep reconciles the remaining rows. */
export async function syncNetworkOffers(kv: KVNamespace | undefined, db: D1Database, networkId: string): Promise<void> {
  if (!kv) return;
  const rows = await queryAll<{ id: number | string }>(
    db,
    "SELECT id FROM offers WHERE network_id=? AND archived_at IS NULL ORDER BY id LIMIT 10",
    [networkId],
  );
  const results = await Promise.allSettled(rows.map(({ id }) => syncOfferConfig(kv, { id: String(id), url: "" }, db)));
  if (results.some((result) => result.status === "rejected"))
    throw new Error("Related Offer snapshot publication deferred");
}

export async function removeOfferConfig(kv: KVNamespace | undefined, offerId: string): Promise<void> {
  if (!kv) return;
  await kv.delete(offerConfigKey(offerId));
}

// ---------- #290 Offer 结算运行消费（payout_type / payout_auto / payout） ----------

/** D1 offers 表的结算策略投影（postback 入账时按归因 Offer 读取）。 */
export interface OfferPayoutPolicy {
  /** offers.payout（可空；旧数据/未配置为 null）。 */
  payout: number | null;
  /** offers.currency（可空）。 */
  currency: string | null;
  /** offers.payout_type：CPA | CPC | null。 */
  payoutType: "CPA" | "CPC" | null;
  /** offers.payout_auto：1=From param（金额取网络回报）。 */
  payoutAuto: boolean;
}

/**
 * 把回报参数按 Offer 结算策略裁决为入账 payout/currency。
 * Keitaro 口径出处（本仓缓存 docs，keitaro 文档站 offers 创建页）：
 * tmp/benchmark-v2/docs/pages/creating-offer.txt「# Payout type / # Payout」：
 * - Payout type：CPA=收到任意 postback 后入账；CPC=用户被发送到 offer（点击）时入账。
 * - Payout 字段两态：payout_auto=1 → From param（金额取 postback 的 payout 参数）；
 *   payout_auto=0 → 固定金额「applied to any postback, regardless of the conversion type received」
 *   （覆盖回报参数；币种同理——UI 在 auto on 时禁用金额/币种输入，EntityEditor.tsx 已实现该联动）。
 * 兼容规则：offer 缺失/归档/payout 未配置（null）→ 请求参数原样入账（现行为，不造 0、不造币种）。
 *
 * [design-decision-needed] ① CPC 的 Keitaro 语义是「点击时入账」（无需 postback、每击记 payout），
 * 需要点击路径合成转化；本批只实现 postback 路径的 fixed/param 解析，点击时合成转化留后续批次
 * （报告已标注偏差）。② payout_upsell（重复转化 payout 开关）在缓存文档无语义出处；本仓现状=
 * 不同 conversion_id 各自入账（不受限），贸然按 0 收口会丢重复转化收入——维持现状留决策，见报告。
 */
export function resolveConversionPayout(
  policy: OfferPayoutPolicy | null,
  params: { payout: number; currency: string | null },
): { payout: number; currency: string | null } {
  if (!policy || policy.payoutType === null || (!policy.payoutAuto && policy.payout === null)) {
    // 无结算策略（offer 缺失 / payout_type 未配置 / fixed 模式但未配置金额）→ 现行为。
    return { payout: params.payout, currency: params.currency };
  }
  if (policy.payoutAuto) return { payout: params.payout, currency: params.currency };
  // fixed：静态金额/币种应用于任何 postback。
  return { payout: policy.payout ?? params.payout, currency: policy.currency ?? params.currency };
}
