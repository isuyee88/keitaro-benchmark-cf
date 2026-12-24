/**
 * connector/routes.ts —— 联盟 Connector 的 admin 端点（挂 /api/admin/networks 下）。
 *
 * - GET/PUT /:id/connector           配置 + D1 AES-256-GCM 密文凭证 + sync_jobs 调度同步
 * - GET     /:id/connector/balance   只读余额
 * - POST    /:id/sync-offers         Offer 同步（dryRun 或 apply，复用 offer-sync.ts）
 * - GET     /:id/reconcile           外部转化对账（只读）
 * - POST    /:id/sync-conversions    转化拉取落库（conversion_id 幂等）
 */
import type { Context, Hono } from "hono";

import type { Env } from "../../../types";
import { queryAll } from "../../../infra/db";
import { readJsonBody, preserveLastSyncFields } from "../../connector-shared/io";
import { writeConversion } from "../../../lib/conversions";
import { loadRuntimeSettings } from "../../../lib/runtime-settings";
import {
  deleteConnectorCredential,
  readConnectorCredentialMeta,
  readConnectorCredentialSecret,
  saveConnectorCredential,
} from "../../../lib/credential-vault";
import { isAllowedOutboundPostbackDestination } from "../../../lib/outbound-url";
import { upsertSyncJob } from "../../../lib/sync-jobs";
import type { ConnectorConfig, ConnectorConversion, ConnectorKind, TimeRange } from "./types";
import {
  CONNECTOR_MAX_ROWS,
  isConnectorKind,
  readConnectorConfig,
  resolveConnector,
  writeConnectorConfig,
} from "./registry";
import { dedupeConversions, reconcileConversions } from "./plan";
import { runNetworkOfferSync, timedNetworkFetch } from "./offer-sync";

export { runNetworkOfferSync } from "./offer-sync";

const RECONCILE_MAX_TRACKER_ROWS = 20_000;
const EMPTY_CRED_META = { hasStoredCredential: false, hint: "", updatedAt: null };

type ConnectorCtx = Context<{ Bindings: Env }>;

function str(v: unknown, max = 2048): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined;
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  return readJsonBody(c);
}

async function applyConversions(
  env: Env,
  rows: ConnectorConversion[],
): Promise<{ inserted: number; duplicate: number; failed: { id: string; reason: string }[] }> {
  const runtime = await loadRuntimeSettings(env);
  const failed: { id: string; reason: string }[] = [];
  let inserted = 0;
  let duplicate = 0;
  for (const row of rows) {
    try {
      const res = await writeConversion(
        env.DB,
        {
          conversionId: row.conversionId,
          clickId: row.clickId,
          ...(row.revenue !== undefined ? { revenue: row.revenue } : {}),
          ...(row.payout !== undefined ? { payout: row.payout } : {}),
          ...(row.currency ? { currency: row.currency } : {}),
          ...(row.createdAt ? { createdAt: row.createdAt } : {}),
          status: row.status,
        },
        [],
        runtime.conversionTypes,
      );
      if (res.inserted) inserted += 1;
      else duplicate += 1;
    } catch (e) {
      failed.push({ id: row.conversionId, reason: e instanceof Error ? e.message : "write failed" });
      if (failed.length >= 50) break;
    }
  }
  return { inserted, duplicate, failed };
}

function isoRange(from: unknown, to: unknown): TimeRange {
  const toIso = (v: unknown, fallback: Date) =>
    typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v : fallback.toISOString();
  const now = new Date();
  const dayAgo = new Date(now.getTime() - 24 * 3600 * 1000);
  return { from: toIso(from, dayAgo), to: toIso(to, now) };
}

function networkIdOf(c: ConnectorCtx): string | null {
  const id = c.req.param("id");
  return typeof id === "string" && id.length > 0 ? id : null;
}

async function syncOffers(c: ConnectorCtx) {
  const networkId = networkIdOf(c);
  if (!networkId) return c.json({ ok: false, status: 400, error: "network id required" }, 400);
  const body = await readJson(c);
  const outcome = await runNetworkOfferSync(c.env, networkId, { apply: body.apply === true });
  if (!outcome.ok) return c.json(outcome, outcome.status);
  return c.json(outcome);
}

async function syncConversions(c: ConnectorCtx) {
  const networkId = networkIdOf(c);
  if (!networkId) return c.json({ ok: false, status: 400, error: "network id required" }, 400);
  const cfg = await readConnectorConfig(c.env.DOMAIN_CONFIG_CACHE, networkId);
  if (!cfg?.conversionsUrl) return c.json({ ok: false, status: 400, error: "connector not configured" }, 400);
  const body = await readJson(c);
  const connector = resolveConnector(cfg.kind);
  const cred = c.env.DB ? await readConnectorCredentialSecret(c.env.DB, c.env, "network", networkId) : null;
  let fetched;
  try {
    fetched = await connector.listConversions(
      cfg,
      { fetch: timedNetworkFetch(cred), maxRows: CONNECTOR_MAX_ROWS },
      isoRange(body.from, body.to),
    );
  } catch (e) {
    return c.json({ ok: false, status: 502, error: e instanceof Error ? e.message : "fetch failed" }, 502);
  }
  const { unique, duplicates, invalid } = dedupeConversions(fetched);
  if (body.apply !== true) {
    return c.json({ ok: true, dryRun: true, fetched: fetched.length, unique: unique.length, duplicates, invalid });
  }
  const applied = await applyConversions(c.env, unique);
  return c.json({ ok: true, fetched: fetched.length, unique: unique.length, duplicates, invalid, ...applied });
}

async function reconcile(c: ConnectorCtx) {
  const networkId = networkIdOf(c);
  if (!networkId) return c.json({ ok: false, status: 400, error: "network id required" }, 400);
  const cfg = await readConnectorConfig(c.env.DOMAIN_CONFIG_CACHE, networkId);
  if (!cfg?.conversionsUrl) return c.json({ ok: false, status: 400, error: "connector not configured" }, 400);
  const url = new URL(c.req.url);
  const range = isoRange(url.searchParams.get("from"), url.searchParams.get("to"));
  const connector = resolveConnector(cfg.kind);
  const cred = c.env.DB ? await readConnectorCredentialSecret(c.env.DB, c.env, "network", networkId) : null;
  let fetched;
  try {
    fetched = await connector.listConversions(
      cfg,
      { fetch: timedNetworkFetch(cred), maxRows: CONNECTOR_MAX_ROWS },
      range,
    );
  } catch (e) {
    return c.json({ ok: false, status: 502, error: e instanceof Error ? e.message : "fetch failed" }, 502);
  }
  const { unique, duplicates, invalid } = dedupeConversions(fetched);
  const tracked = await queryAll<{ conversionId: string; revenue: number | null }>(
    c.env.DB,
    `SELECT c.conversion_id AS conversionId, c.revenue AS revenue
       FROM conversions c JOIN offers o ON o.id = c.offer_id
      WHERE o.network_id = ? AND c.created_at >= ? AND c.created_at <= ?
      LIMIT ?`,
    [networkId, range.from, range.to, RECONCILE_MAX_TRACKER_ROWS],
  );
  const result = reconcileConversions(unique, tracked);
  return c.json({ ok: true, from: range.from, to: range.to, duplicates, invalid, ...result });
}

async function readBalance(c: ConnectorCtx) {
  const networkId = networkIdOf(c);
  if (!networkId) return c.json({ ok: false, status: 400, error: "network id required" }, 400);
  const cfg = await readConnectorConfig(c.env.DOMAIN_CONFIG_CACHE, networkId);
  if (!cfg?.balanceUrl) return c.json({ ok: false, status: 400, error: "balanceUrl not configured" }, 400);
  const connector = resolveConnector(cfg.kind);
  if (!connector.capabilities.has("balance") || typeof connector.getBalance !== "function") {
    return c.json({ ok: false, status: 400, error: "connector kind does not support balance" }, 400);
  }
  try {
    const cred = c.env.DB ? await readConnectorCredentialSecret(c.env.DB, c.env, "network", networkId) : null;
    const balance = await connector.getBalance(cfg, { fetch: timedNetworkFetch(cred), maxRows: CONNECTOR_MAX_ROWS });
    if (!balance) return c.json({ ok: false, status: 502, error: "invalid balance payload" }, 502);
    return c.json({ ok: true, ...balance });
  } catch (e) {
    return c.json({ ok: false, status: 502, error: e instanceof Error ? e.message : "fetch failed" }, 502);
  }
}

function originOfUrl(raw?: string | null): string {
  if (!raw) return "";
  try {
    return new URL(raw).origin.toLowerCase();
  } catch {
    return "";
  }
}

function hasNewConnectorOrigin(
  prev: ConnectorConfig | null | undefined,
  next: { baseUrl?: string; offersUrl?: string; conversionsUrl?: string; balanceUrl?: string },
): boolean {
  if (!prev) return false;
  const prevOrigins = new Set(
    [
      originOfUrl(prev.baseUrl),
      originOfUrl(prev.offersUrl),
      originOfUrl(prev.conversionsUrl),
      originOfUrl(prev.balanceUrl),
    ].filter(Boolean),
  );
  const nextOrigins = [
    originOfUrl(next.baseUrl),
    originOfUrl(next.offersUrl),
    originOfUrl(next.conversionsUrl),
    originOfUrl(next.balanceUrl),
  ].filter(Boolean);
  return nextOrigins.some((origin) => !prevOrigins.has(origin));
}

async function applyNetworkCredentialUpdate(
  c: ConnectorCtx,
  id: string,
  kind: ConnectorKind,
  body: Record<string, unknown>,
  originChanged: boolean,
) {
  if (!c.env.DB) return EMPTY_CRED_META;
  const apiToken = typeof body.apiToken === "string" ? body.apiToken.trim() : "";
  const username = typeof body.username === "string" ? body.username.trim() : "";
  const password = typeof body.password === "string" ? body.password.trim() : "";
  const hasInline = Boolean(apiToken || username || password);
  if (body.clearCredential === true || (originChanged && !hasInline)) {
    await deleteConnectorCredential(c.env.DB, "network", id);
    return EMPTY_CRED_META;
  }
  if (hasInline) {
    return saveConnectorCredential(c.env.DB, c.env, "network", id, kind, {
      ...(apiToken ? { apiToken } : {}),
      ...(username ? { username } : {}),
      ...(password ? { password } : {}),
    });
  }
  return readConnectorCredentialMeta(c.env.DB, "network", id);
}

function parseNetworkSyncPolicy(body: Record<string, unknown>) {
  const syncMode = body.syncMode === "scheduled" ? ("scheduled" as const) : ("manual" as const);
  const rawInt = Number(body.syncIntervalMinutes);
  const syncIntervalMinutes = [15, 30, 60, 360, 1440].includes(rawInt) ? rawInt : 60;
  const updatePolicy: "upsert" | "create_only" | "preview_only" =
    body.updatePolicy === "create_only"
      ? "create_only"
      : body.updatePolicy === "preview_only"
        ? "preview_only"
        : "upsert";
  return { syncMode, syncIntervalMinutes, updatePolicy };
}

function preserveLastSync(prev?: ConnectorConfig | null) {
  return preserveLastSyncFields(prev);
}

async function putNetworkConnector(c: ConnectorCtx) {
  const id = c.req.param("id") ?? "";
  const body = await readJson(c);
  if (!isConnectorKind(body.kind)) {
    return c.json({ ok: false, status: 400, error: "unsupported connector kind" }, 400);
  }
  const urls = {
    baseUrl: str(body.baseUrl, 512),
    offersUrl: str(body.offersUrl),
    conversionsUrl: str(body.conversionsUrl),
    balanceUrl: str(body.balanceUrl),
    itemsPath: str(body.itemsPath, 128),
  };
  if (!Object.values(urls).some(Boolean)) {
    return c.json({ ok: false, status: 400, error: "baseUrl, offersUrl, conversionsUrl or balanceUrl required" }, 400);
  }
  const urlCandidates = [urls.baseUrl, urls.offersUrl, urls.conversionsUrl, urls.balanceUrl].filter((v): v is string =>
    Boolean(v),
  );
  if (urlCandidates.some((u) => !isAllowedOutboundPostbackDestination(u))) {
    return c.json({ ok: false, status: 400, error: "connector url must be a public http(s) URL" }, 400);
  }
  const prev = await readConnectorConfig(c.env.DOMAIN_CONFIG_CACHE, id);
  const originChanged = hasNewConnectorOrigin(prev, urls);
  const credMeta = await applyNetworkCredentialUpdate(c, id, body.kind, body, originChanged);
  const nextCfg: ConnectorConfig = {
    kind: body.kind,
    headerRow: body.headerRow !== false,
    ...parseNetworkSyncPolicy(body),
    ...Object.fromEntries(Object.entries(urls).filter(([, v]) => Boolean(v))),
    ...preserveLastSync(prev),
  };
  await writeConnectorConfig(c.env.DOMAIN_CONFIG_CACHE, id, nextCfg);
  if (c.env.DB) {
    await upsertSyncJob(c.env.DB, {
      id: `network_offers:${id}`,
      kind: "network_offers",
      targetId: id,
      schedule: `${nextCfg.syncIntervalMinutes ?? 60}m`,
      enabled: nextCfg.syncMode === "scheduled" && Boolean(nextCfg.offersUrl),
    }).catch(() => {});
  }
  return c.json({ ok: true, connector: nextCfg, credential: credMeta });
}

export function registerConnectorRoutes(r: Hono<{ Bindings: Env }>): void {
  r.get("/:id/connector", async (c) => {
    const id = c.req.param("id");
    const [cfg, credMeta] = await Promise.all([
      readConnectorConfig(c.env.DOMAIN_CONFIG_CACHE, id),
      c.env.DB ? readConnectorCredentialMeta(c.env.DB, "network", id) : Promise.resolve(EMPTY_CRED_META),
    ]);
    return c.json({ ok: true, connector: cfg, credential: credMeta });
  });

  r.put("/:id/connector", (c) => putNetworkConnector(c));
  r.get("/:id/connector/balance", (c) => readBalance(c));
  r.post("/:id/sync-offers", (c) => syncOffers(c));
  r.get("/:id/reconcile", (c) => reconcile(c));
  r.post("/:id/sync-conversions", (c) => syncConversions(c));
}
