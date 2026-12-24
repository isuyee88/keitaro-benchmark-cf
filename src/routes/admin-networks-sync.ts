import { Hono } from "hono";
import { z } from "zod";
import type { Env } from "../types";
import { executeSql, queryOne } from "../infra/db";
import { encryptCredential } from "../lib/credential-vault";
import { isAllowedOutboundPostbackDestination } from "../lib/outbound-url";
import { syncNetworkOffersFromAdapter } from "../lib/network-sync/sync-engine";
import { syncNetworkOffers } from "../lib/offer-config";
import { invalidateCompiledLandingsForOffer } from "../lib/landing-offer-inline";

const networkSyncPutSchema = z.object({
  syncAdapter: z.enum(["none", "partnerboost", "impact"]).default("none"),
  apiUrl: z
    .string()
    .trim()
    .max(2048)
    .refine(
      (v) => !v || (/^https:\/\//i.test(v) && isAllowedOutboundPostbackDestination(v)),
      "apiUrl must be a public https:// URL",
    )
    .optional()
    .default(""),
  apiKey: z.string().trim().max(2048).optional().default(""),
  syncEnabled: z.boolean().optional().default(false),
});

function originOfUrl(raw: string | null | undefined): string {
  if (!raw) return "";
  try {
    return new URL(raw).origin.toLowerCase();
  } catch {
    return "";
  }
}

async function resolveUpdatedNetworkApiKey(
  env: Env,
  existing: { api_url?: string | null; api_key_encrypted?: string | null; api_key_hint?: string | null },
  apiUrl: string,
  apiKey: string,
): Promise<{ encrypted: string | null; hint: string | null }> {
  if (apiKey.length > 0) {
    const enc = await encryptCredential(env, { apiToken: apiKey });
    return { encrypted: enc.ciphertext, hint: enc.hint };
  }
  const originChanged = Boolean(apiUrl) && originOfUrl(apiUrl) !== originOfUrl(existing.api_url);
  if (originChanged) return { encrypted: null, hint: null };
  return { encrypted: existing.api_key_encrypted ?? null, hint: existing.api_key_hint ?? null };
}

export const adminNetworksSync = new Hono<{ Bindings: Env }>();

adminNetworksSync.get("/:id/sync", async (c) => {
  if (!c.env.DB) return c.json({ ok: false, status: 503, error: "database unavailable" }, 503);
  const id = c.req.param("id");
  const row = await queryOne<{
    id: string | number;
    sync_adapter?: string | null;
    api_url?: string | null;
    api_key_encrypted?: string | null;
    api_key_hint?: string | null;
    sync_enabled?: number | null;
    last_sync_at?: string | null;
    last_sync_status?: string | null;
    last_sync_log?: string | null;
  }>(
    c.env.DB,
    `SELECT id, sync_adapter, api_url, api_key_encrypted, api_key_hint, sync_enabled, last_sync_at, last_sync_status, last_sync_log
       FROM networks WHERE CAST(id AS TEXT) = ? AND archived_at IS NULL`,
    [id],
  );
  if (!row) return c.json({ ok: false, status: 404, error: "Network not found" }, 404);
  return c.json({
    ok: true,
    syncAdapter: row.sync_adapter ?? "none",
    apiUrl: row.api_url ?? "",
    hasApiKey: Boolean(row.api_key_encrypted),
    apiKeyHint: row.api_key_hint ?? "",
    syncEnabled: Boolean(row.sync_enabled),
    lastSyncAt: row.last_sync_at ?? null,
    lastSyncStatus: row.last_sync_status ?? null,
    lastSyncLog: row.last_sync_log ?? null,
  });
});

adminNetworksSync.put("/:id/sync", async (c) => {
  if (!c.env.DB) return c.json({ ok: false, status: 503, error: "database unavailable" }, 503);
  const id = c.req.param("id");
  const exists = await queryOne<{
    id: string | number;
    api_url?: string | null;
    api_key_encrypted?: string | null;
    api_key_hint?: string | null;
  }>(
    c.env.DB,
    "SELECT id, api_url, api_key_encrypted, api_key_hint FROM networks WHERE CAST(id AS TEXT) = ? AND archived_at IS NULL",
    [id],
  );
  if (!exists) return c.json({ ok: false, status: 404, error: "Network not found" }, 404);
  const rawBody = await c.req.json().catch(() => null);
  if (!rawBody) return c.json({ ok: false, status: 400, error: "JSON body required" }, 400);

  const parsed = networkSyncPutSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ ok: false, status: 400, error: parsed.error.issues[0]?.message ?? "Invalid sync payload" }, 400);
  }
  const { syncAdapter, apiUrl, apiKey, syncEnabled: syncEnabledBool } = parsed.data;
  const syncEnabled = syncEnabledBool ? 1 : 0;

  const { encrypted, hint } = await resolveUpdatedNetworkApiKey(c.env, exists, apiUrl, apiKey);

  await executeSql(
    c.env.DB,
    `UPDATE networks
        SET sync_adapter = ?, api_url = ?, api_key_encrypted = ?, api_key_hint = ?, sync_enabled = ?, updated_at = datetime('now')
      WHERE CAST(id AS TEXT) = ?`,
    [syncAdapter, apiUrl || null, encrypted, hint, syncEnabled, id],
  );
  return c.json({
    ok: true,
    syncAdapter,
    apiUrl,
    hasApiKey: Boolean(encrypted),
    apiKeyHint: hint ?? "",
    syncEnabled: Boolean(syncEnabled),
  });
});

adminNetworksSync.post("/:id/sync/run", async (c) => {
  if (!c.env.DB) return c.json({ ok: false, status: 503, error: "database unavailable" }, 503);
  const id = c.req.param("id");
  const result = await syncNetworkOffersFromAdapter(c.env, c.env.DB, id);
  if (result.ok) {
    await Promise.all([
      c.env.DOMAIN_CONFIG_CACHE
        ? syncNetworkOffers(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, id).catch(() => {})
        : Promise.resolve(),
      ...(c.env.LANDING_PAGE_CACHE && result.affectedOfferIds.length > 0
        ? result.affectedOfferIds.map((offerId) =>
            invalidateCompiledLandingsForOffer(c.env.LANDING_PAGE_CACHE, c.env.DB, offerId).catch(() => {}),
          )
        : []),
    ]);
  }
  return c.json(result, result.ok ? 200 : result.status === "circuit_open" ? 502 : 400);
});
