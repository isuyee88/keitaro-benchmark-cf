/**
 * offer-sync.ts —— 联盟 Offer 同步执行器（HTTP 路由与 Cron 定时调度共用单一实现）。
 */
import type { Env } from "../../../types";
import { executeSql, queryAll } from "../../../infra/db";
import { invalidateConfigForEntity } from "../../../lib/live-config-cache";
import { syncOfferConfig } from "../../../lib/offer-config";
import { validOfferUrl } from "../../../lib/offer-url";
import { readConnectorCredentialSecret, type StoredCredentialPayload } from "../../../lib/credential-vault";
import { CONNECTOR_MAX_ROWS, readConnectorConfig, resolveConnector, writeConnectorConfig } from "./registry";
import { planOfferSync, type ExistingOffer } from "./plan";

const FETCH_TIMEOUT_MS = 10_000;

interface OfferRow {
  name: string;
  url: string;
  status: string;
  payout?: number | null;
  currency?: string | null;
}

interface ExistingOfferWithId extends ExistingOffer {
  id: string;
}

/** 统一 fetch：带超时 + 自动注入 D1 解密后的 Bearer / Basic 认证头（绝不落日志）。 */
export function timedNetworkFetch(
  cred?: StoredCredentialPayload | null,
): (url: string) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }> {
  return async (url) => {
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
      /* 单条缓存刷新失败不阻断其余 */
    }
  }
  return { created, updated, failed };
}

export async function runNetworkOfferSync(
  env: Env,
  networkId: string,
  opts: { apply?: boolean } = {},
): Promise<
  | ({
      ok: true;
      dryRun: boolean;
      fetched: number;
      create: number;
      update: number;
      unchanged: number;
      staleLocalOnly: number;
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
  const existing = await loadExistingOffers(env.DB, networkId);
  const rawPlan = planOfferSync(incoming, existing);
  const plan =
    cfg.updatePolicy === "create_only"
      ? { ...rawPlan, update: [], unchanged: [...rawPlan.unchanged, ...rawPlan.update] }
      : rawPlan;
  if (opts.apply === true && cfg.updatePolicy !== "preview_only") {
    const applied = await applyOfferPlan(env, networkId, plan, existing);
    await writeConnectorConfig(env.DOMAIN_CONFIG_CACHE, networkId, {
      ...cfg,
      lastSyncedAt: new Date().toISOString(),
      lastSyncStatus: "ok",
      lastSyncSummary: `+${applied.created} / ~${applied.updated} offers`,
    });
    return {
      ok: true,
      dryRun: false,
      fetched: incoming.length,
      create: plan.create.length,
      update: plan.update.length,
      unchanged: plan.unchanged.length,
      staleLocalOnly: plan.staleLocalOnly,
      ...applied,
    };
  }
  const rows = [...plan.create, ...plan.update].map((o) => ({
    name: o.name,
    url: o.url,
    status: o.status,
    ...(o.payout !== undefined ? { payout: o.payout } : {}),
    ...(o.currency ? { currency: o.currency } : {}),
    network_id: networkId,
  }));
  return {
    ok: true,
    dryRun: true,
    fetched: incoming.length,
    create: plan.create.length,
    update: plan.update.length,
    unchanged: plan.unchanged.length,
    staleLocalOnly: plan.staleLocalOnly,
    importRows: rows,
    applyHint: "POST /api/admin/networks/:id/sync-offers with { apply: true } or POST /api/admin/offers/import",
  };
}
