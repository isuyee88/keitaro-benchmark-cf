// tracking-links.ts —— 管理侧签发跟踪链接（M6 F1 运营闭环入口）。
// Ordinary Campaign entry = stable `/c/<id>`; explicit target selections keep legacy signed links.
// Every click still generates fresh signed downstream attribution (see src/routes/click.ts).
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { D1Database } from "@cloudflare/workers-types";
import type { Env } from "../types";
import { queryAll, queryOne } from "../infra/db";
import { createCt3 } from "../lib/ct3";
import { resolveFlowTarget } from "../../shared/flow-schema";
import { trackingReadiness } from "../lib/tracking-readiness";
import { flowVisibleForCampaignSql } from "../lib/flow-visibility";
import { normalizeEntityAlias } from "../../shared/entity-alias";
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
  alias?: string | null;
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

type LinkRequest =
  | { ok: true; data: z.infer<typeof createSchema>; macros: string[] }
  | { ok: false; status: 400; body: Record<string, unknown> };

async function parseCreateRequest(c: Context<{ Bindings: Env }>): Promise<LinkRequest> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return { ok: false, status: 400, body: { ok: false, status: 400, error: "JSON object body required" } };
  }
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      body: {
        ok: false,
        status: 400,
        error: "validation failed",
        issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      },
    };
  }
  const macroSelection = validateOutboundMacros(parsed.data.macros);
  if (!macroSelection.ok) {
    return {
      ok: false,
      status: 400,
      body: {
        ok: false,
        status: 400,
        error:
          macroSelection.reason === "duplicate_outbound_macro"
            ? "duplicate outbound macro"
            : "unsupported outbound macro",
      },
    };
  }
  return { ok: true, data: parsed.data, macros: macroSelection.macros };
}

type CampaignOutcome =
  | { ok: true; campaign: CampaignRow; campaignId: string }
  | { ok: false; status: 404; body: { ok: false; error: string } };

async function resolveActiveCampaign(db: D1Database, campaignId: string): Promise<CampaignOutcome> {
  if (!db) return { ok: false, status: 404, body: { ok: false, error: "campaign not found" } };
  const campaign = await queryOne<CampaignRow>(
    db,
    "SELECT id, alias, default_offer_id, domain_id, state FROM campaigns WHERE id = ? AND archived_at IS NULL",
    [campaignId],
  );
  if (!campaign || campaign.state !== "active")
    return { ok: false, status: 404, body: { ok: false, error: "campaign not found or inactive" } };
  const id = String(campaign.id);
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)))
    return { ok: false, status: 404, body: { ok: false, error: "campaign not found" } };
  return { ok: true, campaign, campaignId: id };
}

type BoundFlowOutcome =
  { ok: true; flow: FlowTargetRow | null } | { ok: false; status: 400 | 404; body: { ok: false; error: string } };

async function resolveBoundFlow(db: D1Database, campaignId: string, flowId: string): Promise<BoundFlowOutcome> {
  const boundFlow = flowId
    ? await queryOne<FlowTargetRow>(
        db,
        FLOW_TARGET_SELECT + ` WHERE f.id = ? AND ${flowVisibleForCampaignSql("f")} AND f.archived_at IS NULL`,
        [flowId, campaignId, campaignId],
      )
    : null;
  if (boundFlow && !["paired", "independent"].includes(boundFlow.landing_offer_mode))
    return { ok: false, status: 400, body: { ok: false, error: "unsupported Flow mode" } };
  if (flowId && (!boundFlow || boundFlow.state !== "active"))
    return { ok: false, status: 404, body: { ok: false, error: "flow not found or inactive" } };
  return { ok: true, flow: boundFlow };
}

type OfferOutcome =
  { ok: true; offerId: string } | { ok: false; status: 400 | 404; body: { ok: false; error: string } };

async function resolveOfferId(
  db: D1Database,
  offerIdInput: string | undefined,
  campaign: CampaignRow,
  boundFlow: FlowTargetRow | null,
  baseUrl: string,
): Promise<OfferOutcome> {
  let offerId = offerIdInput || campaign.default_offer_id || "";
  if (offerId) {
    const offer = await queryOne<{ id: string }>(
      db,
      "SELECT id FROM offers WHERE id = ? AND archived_at IS NULL AND status = 'active'",
      [offerId],
    );
    if (!offer && offerIdInput) return { ok: false, status: 404, body: { ok: false, error: "offer not found" } };
    if (!offer) offerId = "";
  }
  if (!offerId) {
    // Direct/Action and Flow-owned Offers need no Campaign default. Preserve click-time selection.
    const candidates = boundFlow
      ? [boundFlow]
      : await queryAll<FlowTargetRow>(
          db,
          FLOW_TARGET_SELECT +
            ` WHERE ${flowVisibleForCampaignSql("f")} AND f.landing_offer_mode IN ('paired','independent') AND f.state = 'active' AND f.archived_at IS NULL`,
          [campaignIdStr(campaign), campaignIdStr(campaign)],
        );
    if (
      !candidates.some(
        (flow) =>
          resolveFlowTarget({ directUrl: flow.direct_url, actionType: flow.action_type }, baseUrl).mode !==
            "landings" || Number(flow.has_offer_target) > 0,
      )
    ) {
      return {
        ok: false,
        status: 400,
        body: { ok: false, error: "offerId required unless an active Flow has a runnable target" },
      };
    }
  }
  return { ok: true, offerId };
}

function campaignIdStr(campaign: CampaignRow): string {
  return String(campaign.id);
}

async function resolveSigningOrigin(db: D1Database, campaign: CampaignRow, requestUrl: string): Promise<string> {
  let origin = new URL(requestUrl).origin;
  if (!campaign.domain_id) return origin;
  const boundDomain = await queryOne<{ hostname: string; https_only: number | null; is_ssl: number | null }>(
    db,
    "SELECT hostname, https_only, is_ssl FROM domains WHERE id = ? AND archived_at IS NULL",
    [campaign.domain_id],
  );
  const host = boundDomain?.hostname?.trim().toLowerCase();
  if (host && /^[a-z0-9.-]+$/.test(host)) {
    const protocol = boundDomain?.https_only === 0 && boundDomain?.is_ssl === 0 ? "http:" : "https:";
    origin = `${protocol}//${host}`;
  }
  return origin;
}

trackingLinks.post("/", async (c) => {
  const req = await parseCreateRequest(c);
  if (!req.ok) return c.json(req.body, req.status);
  const { data, macros } = req;

  const campaignRes = await resolveActiveCampaign(c.env.DB, data.campaignId);
  if (!campaignRes.ok) return c.json(campaignRes.body, campaignRes.status);

  const flowRes = await resolveBoundFlow(c.env.DB, campaignRes.campaignId, data.flowId);
  if (!flowRes.ok) return c.json(flowRes.body, flowRes.status);

  const offerRes = await resolveOfferId(c.env.DB, data.offerId, campaignRes.campaign, flowRes.flow, c.req.url);
  if (!offerRes.ok) return c.json(offerRes.body, offerRes.status);

  const readiness = await trackingReadiness(
    c.env.DB,
    campaignRes.campaignId,
    offerRes.offerId,
    data.flowId,
    c.req.url,
    c.env.TRACKER_ORIGIN,
  );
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
  const explicitSelection = [data.offerId, data.flowId, data.landingId, data.variant, data.sourceId].some(Boolean);
  const token = explicitSelection
    ? await ct3.sign(
        {
          // 链接签发 id（非点击 id）：仅用于让 token 结构合法，点击时会被替换。
          clickId: crypto.randomUUID(),
          campaignId: campaignRes.campaignId,
          offerId: offerRes.offerId,
          flowId: data.flowId,
          landingId: data.landingId,
          variant: data.variant,
          sourceId: data.sourceId,
          issuedAt,
        },
        c.env.CLICK_TOKEN_SECRET,
      )
    : null;
  const origin = await resolveSigningOrigin(c.env.DB, campaignRes.campaign, c.req.url);
  const cleanAlias = normalizeEntityAlias(campaignRes.campaign.alias);
  const publicSegment = token ?? (cleanAlias ? encodeURIComponent(cleanAlias) : campaignRes.campaignId);
  const url = renderOutboundTrackingLink(`${origin}/c/${publicSegment}`, macros);

  return c.json({
    ok: true,
    status: 200,
    url,
    token,
    campaignId: campaignRes.campaignId,
    ...(cleanAlias ? { alias: cleanAlias } : {}),
    offerId: offerRes.offerId,
    campaignState: campaignRes.campaign.state,
    issuedAt,
    ...(macros.length ? { macros } : {}),
  });
});
