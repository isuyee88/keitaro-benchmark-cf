/**
 * connector/routes.ts —— 联盟 Connector 的 admin 端点（挂 /api/admin/networks 下）。
 *
 * P1 能力边界（诚实声明，见 docs/renovation-review-2026-12-04.md §二）：
 *   - sync-offers：**只产出同步计划**（create/update/unchanged + 本地独有数）。真正落库复用既有
 *     `POST /api/admin/offers/import`（单源幂等 + 配置同步/缓存失效），不在本模块重复写 offer。
 *   - sync-conversions：可直接落库，复用 `writeConversion`（conversion_id 幂等 + 容量计数原子提交）。
 *   - 凭据加密存储、真实联盟 API 适配器、余额/外部对账：P2。
 */
import type { Context, Hono } from "hono";

import type { Env } from "../../../types";
import { executeSql, queryAll } from "../../../infra/db";
import { writeConversion } from "../../../lib/conversions";
import { invalidateConfigForEntity } from "../../../lib/live-config-cache";
import { syncOfferConfig } from "../../../lib/offer-config";
import { loadRuntimeSettings } from "../../../lib/runtime-settings";
import { validOfferUrl } from "../../../lib/offer-url";
import {
  CONNECTOR_MAX_ROWS,
  isConnectorKind,
  readConnectorConfig,
  resolveConnector,
  writeConnectorConfig,
} from "./registry";
import { dedupeConversions, planOfferSync, reconcileConversions, type ExistingOffer } from "./plan";
import type { ConnectorConversion, TimeRange } from "./types";

/** 对账时单次读取 tracker 转化行数上限（有界，防大数据量拖死请求）。 */
const RECONCILE_MAX_TRACKER_ROWS = 20_000;

const FETCH_TIMEOUT_MS = 10_000;

interface OfferRow {
  name: string;
  url: string;
  status: string;
  payout?: number | null;
  currency?: string | null;
}

/** 统一 fetch：带超时，避免联盟侧挂起拖死 Worker（额度/可用性红线）。 */
function timedFetch(): (url: string) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }> {
  return async (url) => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, { signal: ac.signal });
      return { ok: res.ok, status: res.status, text: () => res.text() };
    } finally {
      clearTimeout(timer);
    }
  };
}

function str(v: unknown, max = 2048): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined;
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  try {
    const body = await c.req.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

interface ExistingOfferWithId extends ExistingOffer {
  id: string;
}

async function loadExistingOffers(db: D1Database, networkId: string): Promise<ExistingOfferWithId[]> {
  const rows = await queryAll<OfferRow & { id: number | string }>(
    db,
    "SELECT id, name, url, status, payout, currency FROM offers WHERE network_id = ? AND archived_at IS NULL",
    [networkId],
  );
  return rows.map((r) => ({
    id: String(r.id),
    name: r.name,
    url: r.url,
    status: r.status,
    payout: r.payout ?? null,
    currency: r.currency ?? null,
  }));
}

async function upsertSyncedOffer(
  db: D1Database,
  networkId: string,
  offer: { name: string; url: string; status: string; payout?: number; currency?: string },
  match: ExistingOfferWithId | undefined,
): Promise<{ op: "created" | "updated"; id: string }> {
  const payout = offer.payout ?? null;
  const currency = offer.currency ?? null;
  if (match) {
    await executeSql(
      db,
      `UPDATE offers
          SET url = ?, status = ?, payout = COALESCE(?, payout), currency = COALESCE(?, currency),
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ? AND archived_at IS NULL`,
      [offer.url, offer.status, payout, currency, match.id],
    );
    return { op: "updated", id: match.id };
  }
  const res = await executeSql(
    db,
    `INSERT INTO offers (name, url, status, payout, currency, network_id) VALUES (?, ?, ?, ?, ?, ?)`,
    [offer.name, offer.url, offer.status, payout, currency, networkId],
  );
  return { op: "created", id: res.lastRowId != null ? String(res.lastRowId) : "" };
}

/** #926：apply=true 时按 name+network_id 幂等直落 offers 表，并同步 KV 配置与失效缓存。 */
async function applyOfferPlan(
  env: Env,
  networkId: string,
  plan: ReturnType<typeof planOfferSync>,
  existing: ExistingOfferWithId[],
): Promise<{ created: number; updated: number; failed: { name: string; reason: string }[] }> {
  const existingByName = new Map(existing.map((e) => [e.name.toLowerCase(), e]));
  let created = 0;
  let updated = 0;
  const failed: { name: string; reason: string }[] = [];
  const touchedIds: string[] = [];

  for (const offer of [...plan.create, ...plan.update]) {
    if (!validOfferUrl(offer.url)) {
      failed.push({ name: offer.name, reason: "invalid offer url" });
      continue;
    }
    try {
      const done = await upsertSyncedOffer(env.DB, networkId, offer, existingByName.get(offer.name.toLowerCase()));
      if (done.op === "created") created += 1;
      else updated += 1;
      if (done.id) touchedIds.push(done.id);
    } catch (e) {
      failed.push({ name: offer.name, reason: e instanceof Error ? e.message : "write failed" });
      if (failed.length >= 50) break;
    }
  }

  for (const id of touchedIds.slice(0, 50)) {
    try {
      await syncOfferConfig(env.DOMAIN_CONFIG_CACHE, { id }, env.DB);
      await invalidateConfigForEntity(env, "offers", id);
    } catch {
      /* 缓存刷新尽力而为，不阻断同步回执 */
    }
  }
  return { created, updated, failed };
}

/** 把 ConnectorConversion 落库；幂等由 writeConversion 保证（conversion_id）。 */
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
      if (failed.length >= 50) break; // 有界：失败过多即停，避免整批拖死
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

type ConnectorCtx = Context<{ Bindings: Env }>;

/** 取路径 network id；缺失即 400（不把空串当有效 id 去查 KV/D1）。 */
function networkIdOf(c: ConnectorCtx): string | null {
  const id = c.req.param("id");
  return typeof id === "string" && id.length > 0 ? id : null;
}

async function syncOffers(c: ConnectorCtx) {
  const networkId = networkIdOf(c);
  if (!networkId) return c.json({ ok: false, status: 400, error: "network id required" }, 400);
  const cfg = await readConnectorConfig(c.env.DOMAIN_CONFIG_CACHE, networkId);
  if (!cfg?.offersUrl) return c.json({ ok: false, status: 400, error: "connector not configured" }, 400);
  const body = await readJson(c);
  const connector = resolveConnector(cfg.kind);
  let incoming;
  try {
    incoming = await connector.listOffers(cfg, { fetch: timedFetch(), maxRows: CONNECTOR_MAX_ROWS });
  } catch (e) {
    return c.json({ ok: false, status: 502, error: e instanceof Error ? e.message : "fetch failed" }, 502);
  }
  const existing = await loadExistingOffers(c.env.DB, networkId);
  const plan = planOfferSync(incoming, existing);
  if (body.apply === true) {
    const applied = await applyOfferPlan(c.env, networkId, plan, existing);
    return c.json({
      ok: true,
      dryRun: false,
      fetched: incoming.length,
      create: plan.create.length,
      update: plan.update.length,
      unchanged: plan.unchanged.length,
      staleLocalOnly: plan.staleLocalOnly,
      ...applied,
    });
  }
  // dry-run 默认只回计划与可提交行（兼容既有契约 + 前端预览 diff）。
  const rows = [...plan.create, ...plan.update].map((o) => ({
    name: o.name,
    url: o.url,
    status: o.status,
    ...(o.payout !== undefined ? { payout: o.payout } : {}),
    ...(o.currency ? { currency: o.currency } : {}),
    network_id: networkId,
  }));
  return c.json({
    ok: true,
    dryRun: true,
    fetched: incoming.length,
    create: plan.create.length,
    update: plan.update.length,
    unchanged: plan.unchanged.length,
    staleLocalOnly: plan.staleLocalOnly,
    importRows: rows,
    applyHint: "POST /api/admin/networks/:id/sync-offers with { apply: true } or POST /api/admin/offers/import",
  });
}

async function syncConversions(c: ConnectorCtx) {
  const networkId = networkIdOf(c);
  if (!networkId) return c.json({ ok: false, status: 400, error: "network id required" }, 400);
  const cfg = await readConnectorConfig(c.env.DOMAIN_CONFIG_CACHE, networkId);
  if (!cfg?.conversionsUrl) return c.json({ ok: false, status: 400, error: "connector not configured" }, 400);
  const body = await readJson(c);
  const connector = resolveConnector(cfg.kind);
  let fetched;
  try {
    fetched = await connector.listConversions(
      cfg,
      { fetch: timedFetch(), maxRows: CONNECTOR_MAX_ROWS },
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

/**
 * #783 P2：外部对账 —— 联盟上报 vs tracker 实收。
 * 只读：不写库、不投递、不改任何转化状态。
 */
async function reconcile(c: ConnectorCtx) {
  const networkId = networkIdOf(c);
  if (!networkId) return c.json({ ok: false, status: 400, error: "network id required" }, 400);
  const cfg = await readConnectorConfig(c.env.DOMAIN_CONFIG_CACHE, networkId);
  if (!cfg?.conversionsUrl) return c.json({ ok: false, status: 400, error: "connector not configured" }, 400);
  const url = new URL(c.req.url);
  const range = isoRange(url.searchParams.get("from"), url.searchParams.get("to"));
  const connector = resolveConnector(cfg.kind);
  let fetched;
  try {
    fetched = await connector.listConversions(cfg, { fetch: timedFetch(), maxRows: CONNECTOR_MAX_ROWS }, range);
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
async function readBalance(c: Context<{ Bindings: Env }>) {
  const networkId = c.req.param("id");
  if (!networkId) return c.json({ ok: false, status: 400, error: "network id required" }, 400);
  const cfg = await readConnectorConfig(c.env.DOMAIN_CONFIG_CACHE, networkId);
  if (!cfg?.balanceUrl) return c.json({ ok: false, status: 400, error: "balanceUrl not configured" }, 400);
  const connector = resolveConnector(cfg.kind);
  if (!connector.capabilities.has("balance") || typeof connector.getBalance !== "function") {
    return c.json({ ok: false, status: 400, error: "connector kind does not support balance" }, 400);
  }
  try {
    const balance = await connector.getBalance(cfg, { fetch: timedFetch(), maxRows: CONNECTOR_MAX_ROWS });
    if (!balance) return c.json({ ok: false, status: 502, error: "invalid balance payload" }, 502);
    return c.json({ ok: true, ...balance });
  } catch (e) {
    return c.json({ ok: false, status: 502, error: e instanceof Error ? e.message : "fetch failed" }, 502);
  }
}

export function registerConnectorRoutes(r: Hono<{ Bindings: Env }>): void {
  const kv = (env: Env) => env.DOMAIN_CONFIG_CACHE;

  r.get("/:id/connector", async (c) => {
    const cfg = await readConnectorConfig(kv(c.env), c.req.param("id"));
    return c.json({ ok: true, connector: cfg });
  });

  r.put("/:id/connector", async (c) => {
    const body = await readJson(c);
    const kind = body.kind;
    if (!isConnectorKind(kind)) {
      return c.json({ ok: false, status: 400, error: "unsupported connector kind" }, 400);
    }
    const offersUrl = str(body.offersUrl);
    const conversionsUrl = str(body.conversionsUrl);
    const balanceUrl = str(body.balanceUrl);
    const itemsPath = str(body.itemsPath, 128);
    if (!offersUrl && !conversionsUrl && !balanceUrl) {
      return c.json({ ok: false, status: 400, error: "offersUrl, conversionsUrl or balanceUrl required" }, 400);
    }
    await writeConnectorConfig(kv(c.env), c.req.param("id"), {
      kind,
      ...(offersUrl ? { offersUrl } : {}),
      ...(conversionsUrl ? { conversionsUrl } : {}),
      ...(balanceUrl ? { balanceUrl } : {}),
      ...(itemsPath ? { itemsPath } : {}),
      headerRow: body.headerRow !== false,
    });
    return c.json({ ok: true });
  });

  r.get("/:id/connector/balance", (c) => readBalance(c));
  r.post("/:id/sync-offers", (c) => syncOffers(c));
  r.get("/:id/reconcile", (c) => reconcile(c));
  r.post("/:id/sync-conversions", (c) => syncConversions(c));
}
