/**
 * @module routes/admin/campaigns
 * @description Campaign-specific admin routes for MAB weights, blacklist rules, and campaign offer pools.
 */
import type { Context, Hono } from "hono";
import type { Env } from "../../types";
import { queryOne } from "../../infra/db";
import { adminClaimsOf } from "../../lib/auth";
import { serializeEntityRow } from "../../lib/entities";
import { invalidateConfigForEntity } from "../../lib/live-config-cache";
import { applyCampaignMabPlan, loadCampaignMabStats, revertCampaignMabPlan } from "../../lib/campaign-mab";
import { listCampaignOffers, replaceCampaignOffers } from "../../lib/campaign-offer-pool";
import { updateEntityObject } from "./entity-update";
import { readObject, syncOfferCache } from "./shared";

async function handleGetMabWeights(c: Context<{ Bindings: Env }>) {
  if (!c.env.DB || !c.env.ANALYTICS_SQL)
    return c.json({ ok: false, status: 503, error: "database or analytics binding unavailable" }, 503);
  try {
    const stats = await loadCampaignMabStats(c.env.DB, c.env.ANALYTICS_SQL, c.req.param("id") ?? "");
    return c.json({ ok: true, ...stats });
  } catch (e: unknown) {
    return c.json({ ok: false, status: 502, error: e instanceof Error ? e.message : "mab preview failed" }, 502);
  }
}

async function handleApplyMabWeights(c: Context<{ Bindings: Env }>) {
  if (!c.env.DB || !c.env.ANALYTICS_SQL)
    return c.json({ ok: false, status: 503, error: "database or analytics binding unavailable" }, 503);
  const id = c.req.param("id") ?? "";
  const actor = adminClaimsOf(c)?.sub?.trim() || "unknown";
  try {
    const stats = await loadCampaignMabStats(c.env.DB, c.env.ANALYTICS_SQL, id);
    const result = await applyCampaignMabPlan(c.env.DB, stats, { campaignId: id, actor });
    return c.json({ ok: true, ...result });
  } catch (e: unknown) {
    return c.json({ ok: false, status: 502, error: e instanceof Error ? e.message : "mab apply failed" }, 502);
  }
}

async function handleRevertMabWeights(c: Context<{ Bindings: Env }>) {
  if (!c.env.DB) return c.json({ ok: false, status: 503, error: "database unavailable" }, 503);
  const id = c.req.param("id") ?? "";
  const actor = adminClaimsOf(c)?.sub?.trim() || "unknown";
  try {
    const result = await revertCampaignMabPlan(c.env.DB, id, actor);
    if (!result.ok) return c.json({ ok: false, status: 404, error: result.error ?? "snapshot not found" }, 404);
    return c.json({ ok: true, ...result });
  } catch (e: unknown) {
    return c.json({ ok: false, status: 502, error: e instanceof Error ? e.message : "mab revert failed" }, 502);
  }
}

function parseIncomingBlacklistRules(body: Record<string, unknown>): Array<{ type: string; value: string }> {
  const rawRules = Array.isArray(body.rules)
    ? body.rules
    : typeof body.type === "string" && typeof body.value === "string"
      ? [{ type: body.type, value: body.value }]
      : [];
  return rawRules
    .filter(
      (item): item is { type: string; value: string } =>
        Boolean(item) && typeof item === "object" && typeof item.type === "string" && typeof item.value === "string",
    )
    .map((item) => ({ type: item.type.trim(), value: item.value.trim() }))
    .filter((item) => item.type && item.value);
}

async function handleAddBlacklistRule(c: Context<{ Bindings: Env }>) {
  if (!c.env.DB) return c.json({ ok: false, status: 503, error: "database unavailable" }, 503);
  const id = c.req.param("id") ?? "";
  const body = await readObject(c);
  if (!body) return c.json({ ok: false, status: 400, error: "JSON body required" }, 400);
  const incoming = parseIncomingBlacklistRules(body);
  if (!incoming.length || incoming.length > 200) {
    return c.json({ ok: false, status: 400, error: "1..200 valid {type, value} rules required" }, 400);
  }
  const row = await queryOne<Record<string, unknown>>(
    c.env.DB,
    "SELECT * FROM campaigns WHERE id = ? AND archived_at IS NULL",
    [id],
  );
  if (!row) return c.json({ ok: false, status: 404, error: "Campaign not found" }, 404);
  let existing: Array<{ type: string; value: string }> = [];
  try {
    const parsed = row.blacklist ? JSON.parse(String(row.blacklist)) : [];
    if (Array.isArray(parsed)) existing = parsed;
  } catch {
    existing = [];
  }
  const seen = new Set(existing.map((item) => `${item.type}\u0000${item.value}`));
  const toAdd = incoming.filter((item) => {
    const key = `${item.type}\u0000${item.value}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const next = [...existing, ...toAdd];
  const { id: _id, created_at: _createdAt, updated_at: _updatedAt, archived_at: _archivedAt, ...writable } = row;
  const res = await updateEntityObject(c, "campaigns", id, { ...writable, blacklist: JSON.stringify(next) });
  if (res.status >= 400) return res;
  return c.json({ ok: true, added: toAdd.length, rulesCount: next.length });
}

async function handleListCampaignOffers(c: Context<{ Bindings: Env }>) {
  if (!c.env.DB) return c.json({ ok: false, status: 503, error: "database unavailable" }, 503);
  const id = c.req.param("id") ?? "";
  const exists = await queryOne(c.env.DB, "SELECT id FROM campaigns WHERE id = ? AND archived_at IS NULL", [id]);
  if (!exists) return c.json({ ok: false, status: 404, error: "Campaign not found" }, 404);
  const items = await listCampaignOffers(c.env.DB, id);
  return c.json({ ok: true, items });
}

async function handleReplaceCampaignOffers(c: Context<{ Bindings: Env }>) {
  if (!c.env.DB) return c.json({ ok: false, status: 503, error: "database unavailable" }, 503);
  const id = c.req.param("id") ?? "";
  const exists = await queryOne(c.env.DB, "SELECT id FROM campaigns WHERE id = ? AND archived_at IS NULL", [id]);
  if (!exists) return c.json({ ok: false, status: 404, error: "Campaign not found" }, 404);
  const body = await readObject(c);
  if (!body || !Array.isArray(body.items)) {
    return c.json({ ok: false, status: 400, error: "items array required" }, 400);
  }
  const rawItems = body.items
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map((item, idx) => ({
      offerId: String(item.offerId ?? item.offer_id ?? "").trim(),
      isPrimary: Boolean(item.isPrimary ?? item.is_primary),
      sortOrder: typeof item.sortOrder === "number" ? item.sortOrder : idx,
    }))
    .filter((item) => item.offerId.length > 0);
  const result = await replaceCampaignOffers(c.env.DB, id, rawItems);
  if (!result.ok) return c.json({ ok: false, status: 400, error: result.error }, 400);
  const campRow = await queryOne<Record<string, unknown>>(
    c.env.DB,
    "SELECT * FROM campaigns WHERE id = ? AND archived_at IS NULL",
    [id],
  );
  if (campRow) await syncOfferCache(c, "campaigns", serializeEntityRow(campRow));
  await invalidateConfigForEntity(c.env, "campaigns", id, "admin");
  return c.json({ ok: true, items: result.items, primaryOfferId: result.primaryOfferId });
}

/**
 * Registers campaign-specific routes (`/:id/mab-weights`, `/:id/blacklist-rule`, `/:id/offers`).
 *
 * @param r - Campaigns sub-router.
 */
export function registerCampaignRoutes(r: Hono<{ Bindings: Env }>): void {
  r.get("/:id/mab-weights", handleGetMabWeights);
  r.post("/:id/mab-weights", handleApplyMabWeights);
  r.post("/:id/mab-weights/revert", handleRevertMabWeights);
  r.post("/:id/blacklist-rule", handleAddBlacklistRule);
  r.get("/:id/offers", handleListCampaignOffers);
  r.put("/:id/offers", handleReplaceCampaignOffers);
}
