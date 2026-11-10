import { Hono } from "hono";
import { z } from "zod";

import type { Env } from "../types";
import { noStore } from "../lib/cache";
import { mutateCampaignClickApiToken, readCampaignClickApiToken } from "../lib/click-api-token";

/** Mounted at /api/admin/campaigns behind the shared requireAdmin guard. */
export const campaignClickApi = new Hono<{ Bindings: Env }>();

const actionSchema = z.object({ action: z.enum(["rotate", "disable", "revoke"]) }).strict();
const validId = (id: string) => /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));
const unavailable = { ok: false as const, error: "Click API credential storage unavailable" };

campaignClickApi.get("/:id/click-api-token", async (c) => {
  noStore(c);
  const id = c.req.param("id");
  if (!validId(id)) return c.json({ ok: false, error: "Invalid Campaign id" }, 400);
  try {
    const state = await readCampaignClickApiToken(c.env.DB, id);
    if (!state) return c.json({ ok: false, error: "Campaign not found" }, 404);
    return c.json({ ok: true, ...state });
  } catch {
    return c.json(unavailable, 503);
  }
});

campaignClickApi.post("/:id/click-api-token", async (c) => {
  noStore(c);
  const id = c.req.param("id");
  if (!validId(id)) return c.json({ ok: false, error: "Invalid Campaign id" }, 400);
  const parsed = actionSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ ok: false, error: "Expected only action: rotate, disable or revoke" }, 400);
  try {
    const state = await mutateCampaignClickApiToken(c.env.DB, id, parsed.data.action);
    if (!state) return c.json({ ok: false, error: "Campaign not found" }, 404);
    return c.json({ ok: true, ...state });
  } catch {
    return c.json(unavailable, 503);
  }
});
