// tracking-links.ts —— 管理侧签发跟踪链接（M6 F1 运营闭环入口）。
// Ordinary Campaign entry = stable `/c/<id>`; explicit target selections keep legacy signed links.
// Every click still generates fresh signed downstream attribution (see src/routes/click.ts).
import { Hono } from "hono";
import { z } from "zod";
import type { Env } from "../types";
import { queryAll, queryOne } from "../infra/db";
import { createCt3 } from "../lib/ct3";
import { resolveFlowTarget } from "../../shared/flow-schema";
import { trackingReadiness } from "../lib/tracking-readiness";
import { flowVisibleForCampaignSql } from "../lib/flow-visibility";
import { renderOutboundTrackingLink, validateOutboundMacros } from "../../shared/outbound-macros";

const ct3 = createCt3();

const createSchema = z.object({
  campaignId: z.string().trim().min(1).max(128),
  offerId: z.string().trim().max(128).optional(),
  flowId: z.string().trim().max(128).default(""),
  landingId: z.string().trim().max(128).default(""),
  variant: z.string().trim().max(64).default(""),
  sourceId: z.string().trim().max(128).default(""),
  // #438: Outbound macro selection appended to the returned Tracking Link.
  macros: z.array(z.string()).max(37).optional(),
});

interface CampaignRow {
  id: number; // #60：INTEGER 自增；出 API/token 前统一 String() 归一。
  default_offer_id: string | null;
  domain_id: string | null;
  state: string;
}

interface FlowTargetRow {
  landing_offer_mode: string;
  state: string;
  direct_url: string | null;
  action_type: string | null;
  has_offer_target: number;
}

// Discover runnable targets without picking a weighted Flow or schema row at signing time.
const FLOW_TARGET_SELECT = `SELECT f.landing_offer_mode, f.state, f.direct_url, f.action_type,
  (EXISTS (SELECT 1 FROM offers o WHERE o.id = f.offer_id AND o.archived_at IS NULL AND o.status = 'active')
   OR EXISTS (SELECT 1 FROM flow_schema_rows r JOIN offers o ON o.id = r.offer_id
     WHERE r.flow_id = f.id AND r.weight > 0 AND o.archived_at IS NULL AND o.status = 'active')
   OR EXISTS (SELECT 1 FROM flow_offer_pool p JOIN offers o ON o.id = p.offer_id
     WHERE p.flow_id = f.id AND p.weight > 0 AND o.archived_at IS NULL AND o.status = 'active')) AS has_offer_target
  FROM flows f`;

export const trackingLinks = new Hono<{ Bindings: Env }>();

trackingLinks.post("/", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, status: 400, error: "JSON object body required" }, 400);
  }
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        ok: false,
        status: 400,
        error: "validation failed",
        issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      },
      400,
    );
  }

  const macroSelection = validateOutboundMacros(parsed.data.macros);
  if (!macroSelection.ok) {
    return c.json(
      {
        ok: false,
        status: 400,
        error:
          macroSelection.reason === "duplicate_outbound_macro"
            ? "duplicate outbound macro"
            : "unsupported outbound macro",
      },
      400,
    );
  }

  if (!c.env.DB) return c.json({ ok: false, status: 404, error: "campaign not found" }, 404);
  const campaign = await queryOne<CampaignRow>(
    c.env.DB,
    "SELECT id, default_offer_id, domain_id, state FROM campaigns WHERE id = ? AND archived_at IS NULL",
    [parsed.data.campaignId],
  );
  if (!campaign || campaign.state !== "active")
    return c.json({ ok: false, status: 404, error: "campaign not found or inactive" }, 404);
  const campaignId = String(campaign.id);
  if (!/^[1-9]\d*$/.test(campaignId) || !Number.isSafeInteger(Number(campaignId)))
    return c.json({ ok: false, status: 404, error: "campaign not found" }, 404);

  // An explicit Flow must resolve inside this Campaign, rather than silently falling back to its Offer.
  // Membership is the shared association rule, not `f.campaign_id` (a derived mirror naming one
  // arbitrary link): a Flow attached to Campaign 1 and 2 must be signable from both.
  const flowId = parsed.data.flowId;
  const boundFlow = flowId
    ? await queryOne<FlowTargetRow>(
        c.env.DB,
        FLOW_TARGET_SELECT + ` WHERE f.id = ? AND ${flowVisibleForCampaignSql("f")} AND f.archived_at IS NULL`,
        [flowId, campaignId, campaignId],
      )
    : null;
  if (boundFlow && !["paired", "independent"].includes(boundFlow.landing_offer_mode))
    return c.json({ ok: false, status: 400, error: "unsupported Flow mode" }, 400);
  if (flowId && (!boundFlow || boundFlow.state !== "active"))
    return c.json({ ok: false, status: 404, error: "flow not found or inactive" }, 404);

  let offerId = parsed.data.offerId || campaign.default_offer_id || "";
  if (offerId) {
    const offer = await queryOne<{ id: string }>(
      c.env.DB,
      "SELECT id FROM offers WHERE id = ? AND archived_at IS NULL AND status = 'active'",
      [offerId],
    );
    if (!offer && parsed.data.offerId) return c.json({ ok: false, status: 404, error: "offer not found" }, 404);
    if (!offer) offerId = "";
  }
  if (!offerId) {
    // Direct/Action and Flow-owned Offers need no Campaign default. Preserve click-time selection.
    const candidates = boundFlow
      ? [boundFlow]
      : await queryAll<FlowTargetRow>(
          c.env.DB,
          FLOW_TARGET_SELECT +
            ` WHERE ${flowVisibleForCampaignSql("f")} AND f.landing_offer_mode IN ('paired','independent') AND f.state = 'active' AND f.archived_at IS NULL`,
          [campaignId, campaignId],
        );
    if (
      !candidates.some(
        (flow) =>
          resolveFlowTarget({ directUrl: flow.direct_url, actionType: flow.action_type }, c.req.url).mode !==
            "landings" || Number(flow.has_offer_target) > 0,
      )
    ) {
      return c.json(
        { ok: false, status: 400, error: "offerId required unless an active Flow has a runnable target" },
        400,
      );
    }
  }

  const readiness = await trackingReadiness(c.env.DB, campaignId, offerId, flowId, c.req.url, c.env.TRACKER_ORIGIN);
  if (readiness)
    return c.json(
      {
        ok: false,
        status: 409,
        error: `Flow ${readiness.flowId}: ${readiness.targetType} ${readiness.targetId || "(not configured)"} ${readiness.reason}`,
        readiness,
      },
      409,
    );
  const issuedAt = new Date().toISOString();
  const explicitSelection = [
    parsed.data.offerId,
    flowId,
    parsed.data.landingId,
    parsed.data.variant,
    parsed.data.sourceId,
  ].some(Boolean);
  const token = explicitSelection
    ? await ct3.sign(
        {
          // 链接签发 id（非点击 id）：仅用于让 token 结构合法，点击时会被替换。
          clickId: crypto.randomUUID(),
          campaignId,
          offerId,
          flowId,
          landingId: parsed.data.landingId,
          variant: parsed.data.variant,
          sourceId: parsed.data.sourceId,
          issuedAt,
        },
        c.env.CLICK_TOKEN_SECRET,
      )
    : null;
  let origin = new URL(c.req.url).origin;
  if (campaign.domain_id) {
    const boundDomain = await queryOne<{ hostname: string; https_only: number | null; is_ssl: number | null }>(
      c.env.DB,
      "SELECT hostname, https_only, is_ssl FROM domains WHERE id = ? AND archived_at IS NULL",
      [campaign.domain_id],
    );
    const host = boundDomain?.hostname?.trim().toLowerCase();
    if (host && /^[a-z0-9.-]+$/.test(host)) {
      const protocol = boundDomain?.https_only === 0 && boundDomain?.is_ssl === 0 ? "http:" : "https:";
      origin = `${protocol}//${host}`;
    }
  }
  const url = renderOutboundTrackingLink(`${origin}/c/${token ?? campaignId}`, macroSelection.macros);

  return c.json({
    ok: true,
    status: 200,
    url,
    token,
    campaignId,
    offerId,
    campaignState: campaign.state,
    issuedAt,
    ...(macroSelection.macros.length ? { macros: macroSelection.macros } : {}),
  });
});
