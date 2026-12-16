import { Hono } from "hono";
import type { Env } from "../types";
import { executeSql, queryOne } from "../infra/db";
import { encryptCredential } from "../lib/credential-vault";
import { syncNetworkOffersFromAdapter } from "../lib/network-sync/sync-engine";
import { syncNetworkOffers } from "../lib/offer-config";

const VALID_ADAPTERS = new Set(["none", "partnerboost", "impact"]);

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
    api_key_encrypted?: string | null;
    api_key_hint?: string | null;
  }>(
    c.env.DB,
    "SELECT id, api_key_encrypted, api_key_hint FROM networks WHERE CAST(id AS TEXT) = ? AND archived_at IS NULL",
    [id],
  );
  if (!exists) return c.json({ ok: false, status: 404, error: "Network not found" }, 404);
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return c.json({ ok: false, status: 400, error: "JSON body required" }, 400);

  const syncAdapter = String(body.syncAdapter ?? "none").trim();
  if (!VALID_ADAPTERS.has(syncAdapter)) return c.json({ ok: false, status: 400, error: "Invalid syncAdapter" }, 400);
  const apiUrl = typeof body.apiUrl === "string" ? body.apiUrl.trim() : null;
  const syncEnabled = body.syncEnabled ? 1 : 0;

  let encrypted = exists.api_key_encrypted ?? null;
  let hint = exists.api_key_hint ?? null;
  const rawKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  if (rawKey.length > 0) {
    const enc = await encryptCredential(c.env, { apiToken: rawKey });
    encrypted = enc.ciphertext;
    hint = enc.hint;
  }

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
    apiUrl: apiUrl ?? "",
    hasApiKey: Boolean(encrypted),
    apiKeyHint: hint ?? "",
    syncEnabled: Boolean(syncEnabled),
  });
});

adminNetworksSync.post("/:id/sync/run", async (c) => {
  if (!c.env.DB) return c.json({ ok: false, status: 503, error: "database unavailable" }, 503);
  const id = c.req.param("id");
  const result = await syncNetworkOffersFromAdapter(c.env, c.env.DB, id);
  if (result.ok && c.env.DOMAIN_CONFIG_CACHE) {
    await syncNetworkOffers(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, id).catch(() => {});
  }
  return c.json(result, result.ok ? 200 : result.status === "circuit_open" ? 502 : 400);
});
