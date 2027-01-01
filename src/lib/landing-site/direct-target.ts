/**
 * landing-site/direct-target.ts —— 直访 Landing 的 Campaign/Offer 归属解析（#1194 审计 P0-4）。
 *
 * 直访（`/lp/<alias>`、`<域名>/<alias>`、`/lp/site/<id>`）没有点击上下文，唯一可归因的 CTA 目标是
 * LP 所属 Campaign 的公开点击入口 `/c/<campaignId>`；Offer 宏只能取该 Campaign 的默认 Offer
 * （投放真实命中哪个 Offer 由 /c → Flow 决定，直访不得替投放做选择）。
 *
 * D1 访问按仓库契约只经 `src/infra/db/`（queryOne），并把「landing → campaign → default offer」
 * 压成一次 join 查询；任意一步不可用（未关联 / 归档 / 未激活 / DB 不可用）都返回空目标，
 * 由调用方走「明确未配置」分支，而不是拼出破损链接。
 */
import { queryOne, type DbLike } from "../../infra/db";
import { offerLandingMetadata, type OfferLandingMetadata } from "../offer-landing-metadata";
import { normalizeDirectCampaignId } from "./direct-render";

export interface LandingDirectTarget {
  /** 可归因的 Campaign 点击入口 ID；null 表示无法归因（未关联 / 不可用）。 */
  campaignId: string | null;
  /** 该 Campaign 的默认 Offer 元数据（用于 `{offer_name}` / `{offer_value:*}`）；null 表示无。 */
  offer: OfferLandingMetadata | null;
}

export interface LandingDirectTargetWithOfferId extends LandingDirectTarget {
  /** 该 Campaign 激活态默认 Offer ID（已归档或未配置则为 null）；避免调用方二次回查 campaigns。 */
  defaultOfferId: string | null;
}

export interface LandingDirectTargetInput {
  /** 已知归属 Campaign（`landings.campaign_id`）；有值时不再回查 landings。 */
  campaignId?: string | number | null;
  /** 站点路径（`/lp/site/<id>`）没有 landing 行，按 id 回查 `landings.campaign_id`。 */
  landingId?: string | number | null;
}

const NO_TARGET: LandingDirectTarget = { campaignId: null, offer: null };

interface LandingCampaignRow {
  campaign_id?: string | number | null;
}

interface CampaignOfferRow {
  default_offer_id?: string | number | null;
  offer_id?: string | number | null;
  offer_name?: string | null;
  offer_values?: string | null;
}

/** 单次查询同时返回 Campaign 目标、Offer 元数据与激活态 defaultOfferId（供边缘缓存避免二次查库）。 */
export async function resolveLandingDirectTargetWithOfferId(
  db: DbLike | null | undefined,
  input: LandingDirectTargetInput = {},
): Promise<LandingDirectTargetWithOfferId> {
  if (!db) return { ...NO_TARGET, defaultOfferId: null };
  let campaignId = normalizeDirectCampaignId(input.campaignId);
  if (!campaignId && input.landingId !== null && input.landingId !== undefined) {
    const landing = await queryOne<LandingCampaignRow>(db, "SELECT campaign_id FROM landings WHERE id = ?", [
      input.landingId,
    ]);
    campaignId = normalizeDirectCampaignId(landing?.campaign_id);
  }
  if (!campaignId) return { ...NO_TARGET, defaultOfferId: null };
  const campaign = await queryOne<CampaignOfferRow>(
    db,
    `SELECT c.default_offer_id, o.id AS offer_id, o.name AS offer_name, o.values_json AS offer_values
       FROM campaigns c
       LEFT JOIN offers o
         ON CAST(o.id AS TEXT) = CAST(c.default_offer_id AS TEXT)
        AND o.archived_at IS NULL
      WHERE CAST(c.id AS TEXT) = ? AND c.state = 'active' AND c.archived_at IS NULL
      LIMIT 1`,
    [campaignId],
  );
  // /c 入口只服务激活态 Campaign；不存在/归档/未激活时不能给 CTA 目标，否则就是死链。
  if (!campaign) return { ...NO_TARGET, defaultOfferId: null };
  const defaultOfferId =
    campaign.offer_id !== null && campaign.offer_id !== undefined && String(campaign.offer_id).trim().length > 0
      ? String(campaign.offer_id).trim()
      : null;
  const offer =
    typeof campaign.offer_name === "string" && campaign.offer_name.length > 0
      ? offerLandingMetadata({ name: campaign.offer_name, values_json: campaign.offer_values })
      : null;
  return { campaignId, defaultOfferId, offer };
}

/** 解析直访 LP 的 CTA 目标与默认 Offer；任何一步不成立都返回空目标（不抛错、不伪造）。 */
export async function resolveLandingDirectTarget(
  db: DbLike | null | undefined,
  input: LandingDirectTargetInput = {},
): Promise<LandingDirectTarget> {
  const { campaignId, offer } = await resolveLandingDirectTargetWithOfferId(db, input);
  return { campaignId, offer };
}

/** 解析激活态 Campaign 的有效默认 Offer ID（已归档的 Offer 返回 null）。 */
export async function resolveCampaignDefaultOfferId(
  db: DbLike | null | undefined,
  campaignIdInput: string | number | null | undefined,
): Promise<string | null> {
  if (!db) return null;
  const campaignId = normalizeDirectCampaignId(campaignIdInput);
  if (!campaignId) return null;
  const row = await queryOne<{ default_offer_id?: string | number | null }>(
    db,
    `SELECT c.default_offer_id
       FROM campaigns c
       JOIN offers o
         ON CAST(o.id AS TEXT) = CAST(c.default_offer_id AS TEXT)
        AND o.archived_at IS NULL
      WHERE CAST(c.id AS TEXT) = ? AND c.state = 'active' AND c.archived_at IS NULL
      LIMIT 1`,
    [campaignId],
  );
  if (row?.default_offer_id === null || row?.default_offer_id === undefined) return null;
  const id = String(row.default_offer_id).trim();
  return id.length > 0 ? id : null;
}
