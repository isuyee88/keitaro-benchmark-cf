import { Hono } from "hono";
import { z } from "zod";
import type { Env } from "../types";
import { queryOne } from "../infra/db";
import { setFlowFavourite } from "../lib/flow-favourites";
import { favouriteFlowCatalog, insertFavouriteFlow } from "../lib/flow-favourite-insert";
import { attachFlows, detachFlow, listFlowCampaigns, updateCampaignFlow } from "../lib/campaign-flows";
import { syncCampaignFlows } from "../lib/flow-config";
import { invalidateLiveClickConfig } from "../lib/live-config-cache";
import { prepareCampaignFlowAssociation } from "../lib/campaign-lifecycle";
import { campaignTransferTargetId } from "../../shared/flow-schema";

const payload = z.object({ is_favourite: z.boolean() }).strict();
const objectId = z.string().regex(/^[1-9]\d{0,18}$/);
const insertPayload = z.object({ source_flow_id: objectId, target_campaign_id: objectId }).strict();
const pageNumber = (maximum: number, fallback: number) =>
  z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .refine((value) => value <= maximum)
    .default(fallback);
const attachPayload = z.object({ campaign_ids: z.array(objectId).min(1).max(100) }).strict();
const associationPayload = z
  .object({
    weight: z.number().int().min(0).max(10_000).optional(),
    position: z.number().int().min(0).max(10_000).optional(),
    is_default: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
    state: z.enum(["active", "inactive"]).optional(),
    collect_clicks: z.union([z.literal(0), z.literal(1)]).optional(),
  })
  .strict();
const catalogQuery = z
  .object({
    q: z.string().trim().max(200).default(""),
    page: pageNumber(1_000_000, 1),
    page_size: pageNumber(100, 20),
  })
  .strict();

/** Mounted beneath the existing admin guard. Star metadata does not publish traffic KV. */
export const flowFavourites = new Hono<{ Bindings: Env }>();
flowFavourites.get("/favourites/catalog", async (c) => {
  if (Object.values(c.req.queries()).some((values) => (values?.length ?? 0) !== 1))
    return c.json({ ok: false, status: 400, error: "Favourite catalog query parameters must not be repeated" }, 400);
  const parsed = catalogQuery.safeParse(c.req.query());
  if (!parsed.success) return c.json({ ok: false, status: 400, error: "Invalid favourite catalog query" }, 400);
  try {
    const { q, page, page_size } = parsed.data;
    return c.json(await favouriteFlowCatalog(c.env.DB, q, page, page_size));
  } catch {
    return c.json({ ok: false, status: 500, error: "Unable to load favourite Flows" }, 500);
  }
});
flowFavourites.post("/favourites/insert", async (c) => {
  const parsed = insertPayload.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    return c.json({ ok: false, status: 400, error: "Choose valid source Flow and target Campaign ids" }, 400);
  try {
    const result = await insertFavouriteFlow(
      c.env.DB,
      c.env.DOMAIN_CONFIG_CACHE,
      parsed.data.source_flow_id,
      parsed.data.target_campaign_id,
      c.req.url,
    );
    return result.ok ? c.json(result, 201) : c.json(result, result.status);
  } catch {
    return c.json(
      { ok: false, status: 500, code: "insert_outcome_unknown", error: "Unable to insert favourite Flow" },
      500,
    );
  }
});
async function syncCampaign(env: Env, campaignId: string): Promise<void> {
  try {
    await syncCampaignFlows(env.DOMAIN_CONFIG_CACHE, env.DB, campaignId, env);
  } catch {
    /* The publication queue retries; association writes still succeed. */
  }
  await invalidateLiveClickConfig(env, campaignId, "flow_favourites");
}

flowFavourites.get("/:id/attach", async (c) => {
  const id = c.req.param("id");
  if (!/^[1-9]\d{0,18}$/.test(id)) return c.json({ ok: false, status: 400, error: "invalid Flow id" }, 400);
  try {
    return c.json({ ok: true, campaigns: await listFlowCampaigns(c.env.DB, id) });
  } catch {
    return c.json({ ok: false, status: 500, error: "Unable to read Flow associations" }, 500);
  }
});

flowFavourites.post("/:id/attach", async (c) => {
  const id = c.req.param("id");
  if (!/^[1-9]\d{0,18}$/.test(id)) return c.json({ ok: false, status: 400, error: "invalid Flow id" }, 400);
  const parsed = attachPayload.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    return c.json({ ok: false, status: 400, error: "campaign_ids must contain 1..100 valid ids" }, 400);
  try {
    const flow = await queryOne<{ action_type: string; action_payload: string }>(
      c.env.DB,
      "SELECT action_type,action_payload FROM flows WHERE id=? AND archived_at IS NULL",
      [id],
    );
    if (
      flow?.action_type === "send_to_campaign" &&
      parsed.data.campaign_ids.includes(campaignTransferTargetId(flow.action_payload) ?? "")
    )
      return c.json({ ok: false, status: 409, error: "Cannot attach a self-referencing Transfer Flow" }, 409);
    const result = await attachFlows(c.env.DB, id, parsed.data.campaign_ids);
    if (result.conflict)
      return c.json(
        { ok: false, status: 409, error: "The original Campaign already holds this Flow's routing slot" },
        409,
      );
    for (const campaignId of parsed.data.campaign_ids) await syncCampaign(c.env, campaignId);
    return c.json({ ok: true, ...result }, 201);
  } catch {
    return c.json({ ok: false, status: 500, error: "Unable to attach Flow" }, 500);
  }
});

flowFavourites.patch("/:id/attach/:campaignId", async (c) => {
  const id = c.req.param("id");
  const campaignId = c.req.param("campaignId");
  if (!/^[1-9]\d{0,18}$/.test(id) || !/^[1-9]\d{0,18}$/.test(campaignId))
    return c.json({ ok: false, status: 400, error: "invalid Flow or Campaign id" }, 400);
  const parsed = associationPayload.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ ok: false, status: 400, error: "invalid association fields" }, 400);
  try {
    const prepared = await prepareCampaignFlowAssociation(
      c.env.DB,
      id,
      campaignId,
      c.req.url,
      parsed.data,
      c.env.TRACKER_ORIGIN,
      c.env,
    );
    if (!prepared.ok) return c.json(prepared, prepared.status);
    const result = await updateCampaignFlow(c.env.DB, id, campaignId, parsed.data, prepared.guard);
    if (!result.ok)
      return result.reason === "conflict"
        ? c.json({ ok: false, status: 409, error: `another Flow is already ${result.field}` }, 409)
        : c.json(
            { ok: false, status: 409, error: `Campaign ${campaignId} routing changed; reload before saving` },
            409,
          );
    await syncCampaign(c.env, campaignId);
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false, status: 500, error: "Unable to update Flow association" }, 500);
  }
});

flowFavourites.delete("/:id/attach/:campaignId", async (c) => {
  const id = c.req.param("id");
  const campaignId = c.req.param("campaignId");
  if (!/^[1-9]\d{0,18}$/.test(id) || !/^[1-9]\d{0,18}$/.test(campaignId))
    return c.json({ ok: false, status: 400, error: "invalid Flow or Campaign id" }, 400);
  try {
    const prepared = await prepareCampaignFlowAssociation(
      c.env.DB,
      id,
      campaignId,
      c.req.url,
      undefined,
      c.env.TRACKER_ORIGIN,
      c.env,
    );
    if (!prepared.ok) return c.json(prepared, prepared.status);
    if (!(await detachFlow(c.env.DB, id, campaignId, prepared.guard)))
      return c.json(
        { ok: false, status: 409, error: `Campaign ${campaignId} routing changed; reload before detaching` },
        409,
      );
    await syncCampaign(c.env, campaignId);
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false, status: 500, error: "Unable to detach Flow" }, 500);
  }
});

flowFavourites.put("/:id/favourite", async (c) => {
  const id = c.req.param("id");
  if (!/^[1-9]\d{0,18}$/.test(id)) return c.json({ ok: false, status: 400, error: "invalid Flow id" }, 400);
  const parsed = payload.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ ok: false, status: 400, error: "is_favourite must be a boolean" }, 400);
  try {
    const row = await setFlowFavourite(c.env.DB, id, parsed.data.is_favourite);
    if (!row) return c.json({ ok: false, status: 404, error: "Flow not found" }, 404);
    return c.json({ ok: true, row });
  } catch {
    return c.json({ ok: false, status: 500, error: "Unable to save Flow favourite" }, 500);
  }
});
