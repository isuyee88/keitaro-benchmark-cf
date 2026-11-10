// tracking-links.ts —— 管理侧签发跟踪链接（M6 F1 运营闭环入口）。
// 链接 = `/c/<ct3 token>`；token 只携引用（campaign/offer/flow/landing），不携目标 URL。
// 入站 token 的 clickId 是「链接签发 id」；点击热路径会为每一击重新生成 clickId 并重签，
// 因此同一链接可安全复用（见 src/routes/click.ts）。
import { Hono } from "hono";
import { z } from "zod";
import type { Env } from "../types";
import { createCt3 } from "../lib/ct3";
import { resolveFlowTarget } from "../../shared/flow-schema";

const ct3 = createCt3();

const createSchema = z.object({
  campaignId: z.string().trim().min(1).max(128),
  offerId: z.string().trim().min(1).max(128).optional(),
  flowId: z.string().trim().max(128).default(""),
  landingId: z.string().trim().max(128).default(""),
  variant: z.string().trim().max(64).default(""),
  sourceId: z.string().trim().max(128).default(""),
});

interface CampaignRow {
  id: number; // #60：INTEGER 自增；出 API/token 前统一 String() 归一。
  default_offer_id: string | null;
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

  const campaign = await c.env.DB.prepare(
    "SELECT id, default_offer_id, state FROM campaigns WHERE id = ? AND archived_at IS NULL",
  )
    .bind(parsed.data.campaignId)
    .first<CampaignRow>();
  if (!campaign) return c.json({ ok: false, status: 404, error: "campaign not found" }, 404);
  const campaignId = String(campaign.id);

  // An explicit Flow must resolve inside this Campaign, rather than silently falling back to its Offer.
  const flowId = parsed.data.flowId;
  const boundFlow = flowId
    ? await c.env.DB.prepare(FLOW_TARGET_SELECT + " WHERE f.id = ? AND f.campaign_id = ? AND f.archived_at IS NULL")
        .bind(flowId, campaignId)
        .first<FlowTargetRow>()
    : null;
  if (boundFlow && !["paired", "independent"].includes(boundFlow.landing_offer_mode))
    return c.json({ ok: false, status: 400, error: "unsupported Flow mode" }, 400);
  if (flowId && (!boundFlow || boundFlow.state !== "active"))
    return c.json({ ok: false, status: 404, error: "flow not found or inactive" }, 404);

  let offerId = parsed.data.offerId ?? campaign.default_offer_id ?? "";
  if (offerId) {
    const offer = await c.env.DB.prepare("SELECT id FROM offers WHERE id = ? AND archived_at IS NULL")
      .bind(offerId)
      .first<{ id: string }>();
    if (!offer && parsed.data.offerId) return c.json({ ok: false, status: 404, error: "offer not found" }, 404);
    if (!offer) offerId = "";
  }
  if (!offerId) {
    // Direct/Action and Flow-owned Offers need no Campaign default. Preserve click-time selection.
    const candidates = boundFlow
      ? [boundFlow]
      : (
          await c.env.DB.prepare(
            FLOW_TARGET_SELECT +
              " WHERE f.campaign_id = ? AND f.landing_offer_mode IN ('paired','independent') AND f.state = 'active' AND f.archived_at IS NULL",
          )
            .bind(campaignId)
            .all<FlowTargetRow>()
        ).results;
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

  const issuedAt = new Date().toISOString();
  const token = await ct3.sign(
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
  );
  const origin = new URL(c.req.url).origin;

  return c.json({
    ok: true,
    status: 200,
    url: `${origin}/c/${token}`,
    token,
    campaignId,
    offerId,
    campaignState: campaign.state,
    issuedAt,
  });
});
