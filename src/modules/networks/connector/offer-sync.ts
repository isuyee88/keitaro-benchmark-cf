/**
 * offer-sync.ts —— 联盟 Offer 同步执行器（HTTP 路由与 Cron 定时调度共用单一实现）。
 */
import type { Env } from "../../../types";
import { executeBatch, prepareStmt, queryAll, queryOne } from "../../../infra/db";
import { buildOfferAutoName } from "../../../../shared/entity-naming";
import {
  hasZeroOfferCircuitTrip,
  parseOfferLockedFields,
  resolveSyncedOfferFields,
} from "../../../lib/network-sync/offer-lock-policy";
import { invalidateNetworkOfferSyncCaches } from "../../../lib/network-sync/post-sync-invalidate";
import { isAllowedOutboundPostbackDestination } from "../../../lib/outbound-url";
import { validOfferUrl } from "../../../lib/offer-url";
import { readConnectorCredentialSecret, type StoredCredentialPayload } from "../../../lib/credential-vault";
import { CONNECTOR_MAX_ROWS, readConnectorConfig, resolveConnector, writeConnectorConfig } from "./registry";
import { planOfferSync, type ExistingOffer } from "./plan";

const FETCH_TIMEOUT_MS = 10_000;
const OFFER_BATCH_SIZE = 20;

interface OfferRow {
  name: string;
  url: string;
  status: string;
  status_source?: string | null;
  sync_locked_fields?: string | null;
  payout?: number | null;
  currency?: string | null;
}

interface ExistingOfferWithId extends ExistingOffer {
  id: string;
  statusSource: "synced" | "manual";
  lockedFields: Set<string>;
}

/** 统一 fetch：带超时 + 自动注入 D1 解密后的 Bearer / Basic 认证头（绝不落日志）。 */
export function timedNetworkFetch(
  cred?: StoredCredentialPayload | null,
): (url: string) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }> {
  return async (url) => {
    if (!isAllowedOutboundPostbackDestination(url)) {
      throw new Error("blocked outbound connector url");
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
    try {
      const headers: Record<string, string> = {};
      if (cred?.apiToken?.trim()) {
        headers.authorization = `Bearer ${cred.apiToken.trim()}`;
      } else if (cred?.username?.trim() && cred?.password?.trim()) {
        headers.authorization = `Basic ${btoa(`${cred.username.trim()}:${cred.password.trim()}`)}`;
      }
      const res = await fetch(url, { signal: ac.signal, headers });
      return { ok: res.ok, status: res.status, text: () => res.text() };
    } finally {
      clearTimeout(timer);
    }
  };
}

async function loadExistingOffers(db: D1Database, networkId: string): Promise<ExistingOfferWithId[]> {
  const rows = await queryAll<OfferRow & { id: number | string }>(
    db,
    "SELECT id, name, url, status, status_source, sync_locked_fields, payout, currency FROM offers WHERE network_id = ? AND archived_at IS NULL",
    [networkId],
  );
  return rows.map((r) => ({
    id: String(r.id),
    name: r.name,
    url: r.url,
    status: r.status,
    statusSource: r.status_source === "manual" ? "manual" : "synced",
    lockedFields: parseOfferLockedFields(r.sync_locked_fields, r.status_source),
    payout: r.payout ?? null,
    currency: r.currency ?? null,
  }));
}

function buildUpsertOfferStmt(
  db: D1Database,
  networkId: string,
  offer: { name: string; url: string; status: string; payout?: number; currency?: string },
  match: ExistingOfferWithId | undefined,
): { op: "created" | "updated"; id: string; statusSkippedLocal: boolean; stmt: ReturnType<typeof prepareStmt> } | null {
  const payout = offer.payout ?? null;
  const currency = offer.currency ?? null;
  if (match) {
    const resolved = resolveSyncedOfferFields(
      { url: match.url, status: match.status, payout: match.payout ?? null, currency: match.currency ?? null },
      offer,
      match.lockedFields,
    );
    // #1871 SSOT: 若解锁字段全无变化（含 status_source='manual' 与 sync_locked_fields 锁字段），跳过无效空写。
    if (!resolved.hasWriteChanges) {
      return null;
    }
    const stmt = prepareStmt(
      db,
      `UPDATE offers
          SET url = ?,
              status = CASE WHEN status_source = 'manual' THEN status ELSE ? END,
              payout = COALESCE(?, payout),
              currency = COALESCE(?, currency),
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ? AND archived_at IS NULL`,
      [resolved.url, resolved.status, resolved.payout, resolved.currency, match.id],
    );
    return { op: "updated", id: match.id, statusSkippedLocal: resolved.statusLocked, stmt };
  }
  const stmt = prepareStmt(
    db,
    `INSERT INTO offers (name, url, status, status_source, payout, currency, network_id)
     VALUES (?, ?, ?, 'synced', COALESCE(?, 0), COALESCE(?, 'USD'), ?)`,
    [offer.name, offer.url, offer.status, payout, currency, networkId],
  );
  return { op: "created", id: "", statusSkippedLocal: false, stmt };
}

type PendingOfferWrite = {
  offer: { name: string; url: string; status: string; payout?: number; currency?: string };
  op: "created" | "updated";
  id: string;
  statusSkippedLocal: boolean;
  stmt: ReturnType<typeof prepareStmt>;
};

function recordBatchResults(
  chunk: PendingOfferWrite[],
  results: Array<{ meta?: { last_row_id?: number } }>,
  state: { created: number; updated: number; statusSkippedLocal: number; touchedIds: string[] },
): void {
  chunk.forEach((item, idx) => {
    if (item.op === "created") {
      state.created += 1;
      const rowId = results[idx]?.meta?.last_row_id;
      if (rowId != null) state.touchedIds.push(String(rowId));
    } else {
      state.updated += 1;
      if (item.statusSkippedLocal) state.statusSkippedLocal += 1;
      if (item.id) state.touchedIds.push(item.id);
    }
  });
}

async function flushOfferChunk(
  env: Env,
  chunk: PendingOfferWrite[],
  state: {
    created: number;
    updated: number;
    statusSkippedLocal: number;
    touchedIds: string[];
    failed: { name: string; reason: string }[];
  },
): Promise<void> {
  try {
    const results = await executeBatch(
      env.DB,
      chunk.map((item) => item.stmt),
    );
    recordBatchResults(chunk, results, state);
    return;
  } catch {
    // 批写失败时回退逐条执行以精确记录单条失败原因
  }
  for (const item of chunk) {
    try {
      const single = await executeBatch(env.DB, [item.stmt]);
      recordBatchResults([item], single, state);
    } catch (err) {
      state.failed.push({
        name: item.offer.name,
        reason: err instanceof Error ? err.message.slice(0, 120) : "write failed",
      });
      if (state.failed.length >= 50) break;
    }
  }
}

/** #926：apply=true 时按 name+network_id 幂等直落 offers 表（D1 batch 批写），并同步 KV 配置与失效缓存。 */
async function applyOfferPlan(
  env: Env,
  networkId: string,
  plan: ReturnType<typeof planOfferSync>,
  existing: ExistingOfferWithId[],
): Promise<{
  created: number;
  updated: number;
  statusSkippedLocal: number;
  failed: { name: string; reason: string }[];
}> {
  const existingByName = new Map(existing.map((e) => [e.name.toLowerCase(), e]));
  const state = {
    created: 0,
    updated: 0,
    statusSkippedLocal: 0,
    touchedIds: [] as string[],
    failed: [] as { name: string; reason: string }[],
  };
  const pending: PendingOfferWrite[] = [];

  for (const offer of [...plan.create, ...plan.update]) {
    if (!validOfferUrl(offer.url)) {
      state.failed.push({ name: offer.name, reason: "invalid offer url" });
      continue;
    }
    const existingMatch = existingByName.get(offer.name.toLowerCase());
    const prepared = buildUpsertOfferStmt(env.DB, networkId, offer, existingMatch);
    if (!prepared) {
      if (existingMatch?.lockedFields.has("status")) state.statusSkippedLocal += 1;
      continue;
    }
    pending.push({ offer, ...prepared });
  }

  for (let i = 0; i < pending.length; i += OFFER_BATCH_SIZE) {
    await flushOfferChunk(env, pending.slice(i, i + OFFER_BATCH_SIZE), state);
    if (state.failed.length >= 50) break;
  }

  await invalidateNetworkOfferSyncCaches(env, networkId, state.touchedIds, { kvSyncMode: "offers" });
  return {
    created: state.created,
    updated: state.updated,
    statusSkippedLocal: state.statusSkippedLocal,
    failed: state.failed,
  };
}

function parseOfferCursor(cursor?: string | null): number {
  if (!cursor) return 0;
  const n = Number.parseInt(cursor, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function sliceOffersPage<T>(
  incoming: T[],
  cursor?: string | null,
  pageSizeOpt?: number,
): { page: T[]; nextCursor: string | null } {
  const offset = parseOfferCursor(cursor);
  const pageSize =
    typeof pageSizeOpt === "number" && Number.isFinite(pageSizeOpt) && pageSizeOpt > 0
      ? Math.min(CONNECTOR_MAX_ROWS, Math.floor(pageSizeOpt))
      : incoming.length;
  const page = offset > 0 || pageSize < incoming.length ? incoming.slice(offset, offset + pageSize) : incoming;
  const nextOffset = offset + page.length;
  return { page, nextCursor: nextOffset < incoming.length ? String(nextOffset) : null };
}

function toDryRunRow(
  networkId: string,
  o: { name: string; url: string; status: string; payout?: number; currency?: string },
) {
  return {
    name: o.name,
    url: o.url,
    status: o.status,
    ...(o.payout !== undefined ? { payout: o.payout } : {}),
    ...(o.currency ? { currency: o.currency } : {}),
    network_id: networkId,
  };
}

async function tripZeroOfferCircuitIfNeeded(
  env: Env,
  networkId: string,
  cfg: NonNullable<Awaited<ReturnType<typeof readConnectorConfig>>>,
  incomingCount: number,
  existing: ExistingOfferWithId[],
  shouldApply: boolean,
): Promise<{ ok: false; status: 502; error: string } | null> {
  if (
    !shouldApply ||
    !hasZeroOfferCircuitTrip(
      incomingCount,
      existing.some((e) => e.status === "active"),
    )
  ) {
    return null;
  }
  const reason = "Upstream returned 0 offers while active offers exist; circuit breaker aborted sync";
  await writeConnectorConfig(env.DOMAIN_CONFIG_CACHE, networkId, {
    ...cfg,
    lastSyncedAt: new Date().toISOString(),
    lastSyncStatus: "error",
    lastSyncSummary: reason.slice(0, 120),
  }).catch(() => {});
  return { ok: false, status: 502, error: reason };
}

function buildEffectiveOfferPlan(
  incoming: Parameters<typeof planOfferSync>[0],
  pageIncoming: Parameters<typeof planOfferSync>[0],
  existing: ExistingOfferWithId[],
  updatePolicy?: string,
) {
  const rawPlan = planOfferSync(pageIncoming, existing);
  // P1-p: 分页模式下 pageIncoming 只是切片，staleLocalOnly 必须基于全量 incoming 计算。
  const isPaginated = pageIncoming.length !== incoming.length;
  const incomingNames = isPaginated ? new Set(incoming.map((o) => o.name)) : null;
  const staleLocalOnly = incomingNames
    ? existing.filter((e) => !incomingNames.has(e.name)).length
    : rawPlan.staleLocalOnly;
  return updatePolicy === "create_only"
    ? { ...rawPlan, staleLocalOnly, update: [], unchanged: [...rawPlan.unchanged, ...rawPlan.update] }
    : { ...rawPlan, staleLocalOnly };
}

async function enrichSyncedOfferNames(
  env: Env,
  networkId: string,
  incoming: Parameters<typeof planOfferSync>[0],
): Promise<Parameters<typeof planOfferSync>[0]> {
  const hasRichNamingMeta = incoming.some((o) => Boolean(o.merchantName || o.domain || o.networkOfferId));
  if (!hasRichNamingMeta) return incoming;
  const netRow = env.DB
    ? await queryOne<{ name: string }>(env.DB, "SELECT name FROM networks WHERE id = ? AND archived_at IS NULL", [
        networkId,
      ]).catch(() => null)
    : null;
  return incoming.map((o) =>
    o.merchantName || o.domain || o.networkOfferId
      ? {
          ...o,
          name: buildOfferAutoName({
            networkName: netRow?.name,
            merchantName: o.merchantName,
            offerTitle: o.name,
            domain: o.domain,
            url: o.url,
            externalId: o.networkOfferId,
            countries: o.countries,
          }),
        }
      : o,
  );
}

export async function runNetworkOfferSync(
  env: Env,
  networkId: string,
  opts: { apply?: boolean; cursor?: string | null; pageSize?: number } = {},
): Promise<
  | ({
      ok: true;
      dryRun: boolean;
      fetched: number;
      create: number;
      update: number;
      unchanged: number;
      staleLocalOnly: number;
      statusSkippedLocal?: number;
      nextCursor?: string | null;
    } & Record<string, unknown>)
  | { ok: false; status: 400 | 502; error: string }
> {
  const cfg = await readConnectorConfig(env.DOMAIN_CONFIG_CACHE, networkId);
  if (!cfg?.offersUrl) return { ok: false, status: 400, error: "connector not configured" };
  const connector = resolveConnector(cfg.kind);
  const cred = env.DB ? await readConnectorCredentialSecret(env.DB, env, "network", networkId) : null;
  let incoming;
  try {
    incoming = await connector.listOffers(cfg, { fetch: timedNetworkFetch(cred), maxRows: CONNECTOR_MAX_ROWS });
  } catch (e) {
    const error = e instanceof Error ? e.message : "fetch failed";
    await writeConnectorConfig(env.DOMAIN_CONFIG_CACHE, networkId, {
      ...cfg,
      lastSyncedAt: new Date().toISOString(),
      lastSyncStatus: "error",
      lastSyncSummary: error.slice(0, 120),
    }).catch(() => {});
    return { ok: false, status: 502, error };
  }
  incoming = await enrichSyncedOfferNames(env, networkId, incoming);
  const { page: pageIncoming, nextCursor } = sliceOffersPage(incoming, opts.cursor, opts.pageSize);
  const existing = await loadExistingOffers(env.DB, networkId);
  const shouldApply = opts.apply === true && cfg.updatePolicy !== "preview_only";
  const circuitErr = await tripZeroOfferCircuitIfNeeded(env, networkId, cfg, incoming.length, existing, shouldApply);
  if (circuitErr) return circuitErr;

  const plan = buildEffectiveOfferPlan(incoming, pageIncoming, existing, cfg.updatePolicy);
  if (shouldApply) {
    const applied = await applyOfferPlan(env, networkId, plan, existing);
    const skippedNote = applied.statusSkippedLocal > 0 ? ` (${applied.statusSkippedLocal} local status kept)` : "";
    await writeConnectorConfig(env.DOMAIN_CONFIG_CACHE, networkId, {
      ...cfg,
      lastSyncedAt: new Date().toISOString(),
      lastSyncStatus: "ok",
      lastSyncSummary: `+${applied.created} / ~${applied.updated} offers${skippedNote}`,
    });
    return {
      ok: true,
      dryRun: false,
      fetched: incoming.length,
      create: plan.create.length,
      update: plan.update.length,
      unchanged: plan.unchanged.length,
      staleLocalOnly: plan.staleLocalOnly,
      nextCursor,
      ...applied,
    };
  }
  return {
    ok: true,
    dryRun: true,
    fetched: incoming.length,
    create: plan.create.length,
    update: plan.update.length,
    unchanged: plan.unchanged.length,
    staleLocalOnly: plan.staleLocalOnly,
    importRows: [...plan.create, ...plan.update].map((o) => toDryRunRow(networkId, o)),
    applyHint: "POST /api/admin/networks/:id/sync-offers with { apply: true } or POST /api/admin/offers/import",
  };
}
