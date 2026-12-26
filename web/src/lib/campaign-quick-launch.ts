/**
 * @module web/src/lib/campaign-quick-launch
 * Pure payload builder for the 1-page Campaign Quick Launch wizard.
 * Produces an active Campaign (with optional 7-day `slo` A/B visitor binding) and,
 * when 1 or 2 Landings are chosen, an active `independent` (`after_click`) Flow with
 * automatic 100% or 50/50 A/B landing pool weights.
 */
import { buildCampaignAutoName } from "../../../shared/entity-naming";

export interface QuickLaunchInput {
  offerId: string;
  offerName?: string;
  offerCountry?: string;
  sourceId?: string;
  sourceName?: string;
  landingAId?: string;
  landingBId?: string;
  customName?: string;
  bindAbVisitors: boolean;
}

export interface QuickLaunchPayloads {
  campaignName: string;
  campaignBody: Record<string, unknown>;
  buildFlowBody: ((campaignId: string) => Record<string, unknown>) | null;
  mode: "direct" | "single_landing" | "ab_split";
}

const SEVEN_DAYS_SECONDS = 7 * 24 * 60 * 60;

/**
 * Computes the Campaign and optional independent Flow creation payloads for Quick Launch.
 */
export function buildQuickLaunchPayloads(input: QuickLaunchInput): QuickLaunchPayloads {
  const offerId = input.offerId.trim();
  const landingA = (input.landingAId ?? "").trim();
  const landingB = (input.landingBId ?? "").trim();
  const uniqueLandings = [landingA, landingB].filter((id, idx, arr) => Boolean(id) && arr.indexOf(id) === idx);

  const autoName = buildCampaignAutoName({
    offerName: input.offerName?.trim() || `Offer #${offerId}`,
    countries: input.offerCountry,
    sourceName: input.sourceName,
  });
  const campaignName = input.customName?.trim() || autoName || `Campaign · Offer #${offerId}`;

  const campaignBody: Record<string, unknown> = {
    name: campaignName,
    state: "active",
    default_offer_id: offerId,
  };
  if (input.sourceId?.trim()) {
    campaignBody.default_source_id = input.sourceId.trim();
  }
  if (input.bindAbVisitors && uniqueLandings.length > 0) {
    campaignBody.bind_visitors = "slo";
    campaignBody.cookies_ttl = SEVEN_DAYS_SECONDS;
  }

  if (uniqueLandings.length === 0) {
    return { campaignName, campaignBody, buildFlowBody: null, mode: "direct" };
  }

  const weight = uniqueLandings.length === 2 ? 50 : 100;
  const landingPool = uniqueLandings.map((landingId) => ({ landing_id: landingId, weight }));
  const offerPool = [{ offer_id: offerId, weight: 100 }];

  const buildFlowBody = (campaignId: string): Record<string, unknown> => ({
    name: `${campaignName} · ${uniqueLandings.length === 2 ? "50/50 A/B Flow" : "Flow"}`,
    campaign_id: campaignId,
    is_default: 0,
    state: "active",
    weight: 100,
    landing_offer_mode: "independent",
    offer_selection: "after_click",
    landing_pool: landingPool,
    offer_pool: offerPool,
  });

  return {
    campaignName,
    campaignBody,
    buildFlowBody,
    mode: uniqueLandings.length === 2 ? "ab_split" : "single_landing",
  };
}
