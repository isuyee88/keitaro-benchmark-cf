import type { Env } from "../../types";
import { executeSql, queryAll, queryOne, type DbLike } from "../../infra/db";
import { decryptCredential } from "../credential-vault";
import { isAllowedOutboundPostbackDestination } from "../outbound-url";
import { validOfferUrl } from "../offer-url";
import { sendFeishuAlarmCard, type FeishuAlarmCard } from "../feishu-alarm";
import { filterAndSortExternalOffers, type OfferSyncFilters } from "../../../shared/offer-sync-filters";
import { fetchImpactOffers } from "./impact";
import { hasZeroOfferCircuitTrip, parseOfferLockedFields, resolveSyncedOfferFields } from "./offer-lock-policy";
import { fetchPartnerBoostOffers } from "./partnerboost";
import type { ExternalOfferRecord, NetworkSyncAdapter, NetworkSyncResult } from "./types";

interface NetworkSyncRow {
  id: string | number;
  name: string;
  sync_adapter?: string | null;
  api_url?: string | null;
  api_key_encrypted?: string | null;
  sync_enabled?: number | null;
}

interface ExistingOfferRow {
  id: string | number;
  name: string;
  url: string;
  payout: number;
  currency: string;
  status: string;
  status_source?: string | null;
  country?: string | null;
  values_json?: string | null;
  metadata_json?: string | null;
  sync_locked_fields?: string | null;
}

function emptySyncResult(
  networkId: string,
  adapter: NetworkSyncAdapter,
  status: NetworkSyncResult["status"],
  message: string,
  circuitOpened = false,
): NetworkSyncResult {
  return {
    ok: false,
    networkId,
    adapter,
    fetched: 0,
    inserted: 0,
    updated: 0,
    skippedLocked: 0,
    circuitOpened,
    status,
    message,
    affectedOfferIds: [],
  };
}

function parseJsonRecord(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // ignore malformed json
  }
  return {};
}

function mergeOfferValuesJson(
  existingRaw: string | null | undefined,
  rec: ExternalOfferRecord,
  locked: Set<string>,
): string {
  const prev = parseJsonRecord(existingRaw);
  if (locked.has("values_json") || locked.has("metadata_json")) return JSON.stringify(prev);
  const next: Record<string, unknown> = { ...prev };
  const candidateFields: Array<[string, string | null | undefined, boolean]> = [
    ["productTitle", rec.productTitle, !locked.has("title") && !prev.productTitle],
    ["price", rec.price, !locked.has("price")],
    ["oldPrice", rec.oldPrice, !locked.has("oldPrice")],
    ["couponCode", rec.couponCode, !locked.has("couponCode")],
    ["rating", rec.rating, !locked.has("rating")],
    ["imageUrl", rec.imageUrl, !locked.has("imageUrl") && !String(prev.imageUrl ?? "").startsWith("/lp/media/")],
  ];
  for (const [key, val, allowed] of candidateFields) {
    if (allowed && val) next[key] = val;
  }
  if (typeof rec.epc === "number") next.epc = rec.epc;
  if (typeof rec.conversionRate === "number") next.conversionRate = rec.conversionRate;
  if (typeof rec.commissionRate === "number") next.commissionRate = rec.commissionRate;
  if (typeof rec.approvalRate === "number") next.approvalRate = rec.approvalRate;
  return JSON.stringify(next);
}

async function notifyCircuitBreaker(
  env: Partial<Env>,
  networkName: string,
  networkId: string,
  reason: string,
  fetchImpl: typeof fetch,
): Promise<void> {
  const webhook = env.FEISHU_WEBHOOK_URL?.trim();
  if (!webhook) return;
  const card: FeishuAlarmCard = {
    msg_type: "interactive",
    card: {
      config: { wide_screen_mode: true },
      header: { title: { tag: "plain_text", content: `联盟同步熔断告警：${networkName}` }, template: "red" },
      elements: [
        {
          tag: "div",
          text: {
            tag: "lark_md",
            content: `**Network #${networkId} (${networkName})** 同步触发熔断保护，未暂停任何在跑 Offer。\n原因：${reason}`,
          },
        },
      ],
    },
  };
  await sendFeishuAlarmCard(webhook, card, fetchImpl);
}

async function fetchByAdapter(
  adapter: NetworkSyncAdapter,
  apiUrl: string,
  apiKey: string,
  fetchImpl: typeof fetch,
  brandIds?: readonly string[],
): Promise<ExternalOfferRecord[]> {
  if (apiUrl && !isAllowedOutboundPostbackDestination(apiUrl)) {
    throw new Error("blocked outbound sync url");
  }
  if (adapter === "partnerboost") return fetchPartnerBoostOffers({ apiUrl, apiKey, fetchImpl, brandIds });
  if (adapter === "impact") return fetchImpactOffers({ apiUrl, apiKey, fetchImpl });
  return [];
}

async function recordSyncLog(
  db: DbLike,
  networkId: string,
  status: string,
  message: string,
  nowIso: string,
): Promise<void> {
  await executeSql(
    db,
    "UPDATE networks SET last_sync_at = ?, last_sync_status = ?, last_sync_log = ?, updated_at = ? WHERE CAST(id AS TEXT) = ?",
    [nowIso, status, message.slice(0, 1000), nowIso, networkId],
  );
}

async function upsertSyncedOffer(
  db: DbLike,
  networkId: string,
  rec: ExternalOfferRecord,
  nowIso: string,
): Promise<{ outcome: "inserted" | "updated" | "locked_partial" | "skipped_invalid"; offerId: string | null }> {
  if (!validOfferUrl(rec.url)) {
    return { outcome: "skipped_invalid", offerId: null };
  }
  const existing = await queryOne<ExistingOfferRow>(
    db,
    `SELECT id, name, url, payout, currency, status, status_source, country, values_json, metadata_json, sync_locked_fields
       FROM offers
      WHERE CAST(network_id AS TEXT) = ? AND external_offer_id = ? AND archived_at IS NULL
      LIMIT 1`,
    [networkId, rec.externalOfferId],
  );
  if (!existing) {
    const valuesJson = mergeOfferValuesJson(null, rec, new Set());
    const insertRes = await executeSql(
      db,
      `INSERT INTO offers (name, url, payout, currency, status, status_source, country, network_id, offer_type, redirect_type, values_json, external_offer_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'synced', ?, ?, 'affiliate', '302', ?, ?, ?, ?)`,
      [
        rec.name,
        rec.url,
        rec.payout,
        rec.currency,
        rec.status,
        rec.country ?? null,
        networkId,
        valuesJson,
        rec.externalOfferId,
        nowIso,
        nowIso,
      ],
    );
    const offerId = insertRes.lastRowId != null && insertRes.lastRowId > 0 ? String(insertRes.lastRowId) : null;
    return { outcome: "inserted", offerId };
  }

  const locked = parseOfferLockedFields(existing.sync_locked_fields, existing.status_source);
  const resolved = resolveSyncedOfferFields(
    { url: existing.url, status: existing.status, payout: existing.payout, currency: existing.currency },
    { url: rec.url, status: rec.status, payout: rec.payout, currency: rec.currency },
    locked,
  );
  const nextName = locked.has("name") ? existing.name : rec.name;
  const nextCountry = locked.has("country") ? (existing.country ?? null) : (rec.country ?? existing.country ?? null);
  const nextValues = mergeOfferValuesJson(existing.values_json, rec, locked);
  await executeSql(
    db,
    `UPDATE offers
        SET name = ?, url = ?, payout = ?, currency = ?, status = ?, country = ?,
            values_json = ?, updated_at = ?
      WHERE id = ?`,
    [
      nextName,
      resolved.url,
      resolved.payout ?? existing.payout,
      resolved.currency ?? existing.currency,
      resolved.status,
      nextCountry,
      nextValues,
      nowIso,
      existing.id,
    ],
  );
  return { outcome: locked.size > 0 ? "locked_partial" : "updated", offerId: String(existing.id) };
}

async function fetchOffersWithBreaker(
  env: Partial<Env>,
  db: DbLike,
  network: NetworkSyncRow,
  adapter: NetworkSyncAdapter,
  apiKey: string,
  fetchImpl: typeof fetch,
  nowIso: string,
  brandIds?: readonly string[],
): Promise<{ ok: true; records: ExternalOfferRecord[] } | { ok: false; result: NetworkSyncResult }> {
  const networkId = String(network.id);
  let records: ExternalOfferRecord[];
  try {
    records = await fetchByAdapter(adapter, network.api_url ?? "", apiKey, fetchImpl, brandIds);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await recordSyncLog(db, networkId, "circuit_open", `API error: ${msg}`, nowIso);
    await notifyCircuitBreaker(env, network.name, networkId, msg, fetchImpl);
    return { ok: false, result: emptySyncResult(networkId, adapter, "circuit_open", msg, true) };
  }

  const activeRows = await queryAll<{ id: number }>(
    db,
    "SELECT id FROM offers WHERE CAST(network_id AS TEXT) = ? AND status = 'active' AND archived_at IS NULL LIMIT 1",
    [networkId],
  );
  if (hasZeroOfferCircuitTrip(records.length, activeRows.length > 0)) {
    const reason = "Upstream returned 0 offers while active offers exist; circuit breaker aborted sync";
    await recordSyncLog(db, networkId, "circuit_open", reason, nowIso);
    await notifyCircuitBreaker(env, network.name, networkId, reason, fetchImpl);
    return { ok: false, result: emptySyncResult(networkId, adapter, "circuit_open", reason, true) };
  }
  return { ok: true, records };
}

async function applySyncedOffersBatch(
  db: DbLike,
  networkId: string,
  adapter: NetworkSyncAdapter,
  records: ExternalOfferRecord[],
  nowIso: string,
): Promise<NetworkSyncResult> {
  let inserted = 0;
  let updated = 0;
  let skippedLocked = 0;
  const affectedOfferIds = new Set<string>();
  for (const rec of records) {
    const { outcome, offerId } = await upsertSyncedOffer(db, networkId, rec, nowIso);
    if (outcome === "skipped_invalid") continue;
    if (offerId) affectedOfferIds.add(offerId);
    if (outcome === "inserted") inserted++;
    else {
      updated++;
      if (outcome === "locked_partial") skippedLocked++;
    }
  }
  const summary = `Synced ${records.length} offers (${inserted} inserted, ${updated} updated, ${skippedLocked} with locked fields preserved)`;
  await recordSyncLog(db, networkId, "ok", summary, nowIso);
  return {
    ok: true,
    networkId,
    adapter,
    fetched: records.length,
    inserted,
    updated,
    skippedLocked,
    circuitOpened: false,
    status: "ok",
    message: summary,
    affectedOfferIds: [...affectedOfferIds],
  };
}

function selectRecordsForSync(
  records: readonly ExternalOfferRecord[],
  opts: { filters?: Partial<OfferSyncFilters>; selectedExternalIds?: readonly string[] },
): ExternalOfferRecord[] {
  let result = opts.filters ? filterAndSortExternalOffers(records, opts.filters) : [...records];
  if (opts.selectedExternalIds && opts.selectedExternalIds.length > 0) {
    const selectedSet = new Set(opts.selectedExternalIds.map((x) => x.trim()).filter(Boolean));
    result = result.filter((rec) => selectedSet.has(rec.externalOfferId));
  }
  return result;
}

export async function syncNetworkOffersFromAdapter(
  env: Partial<Env>,
  db: DbLike,
  networkId: string,
  opts: {
    fetchImpl?: typeof fetch;
    now?: Date;
    filters?: Partial<OfferSyncFilters>;
    selectedExternalIds?: readonly string[];
  } = {},
): Promise<NetworkSyncResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const nowIso = (opts.now ?? new Date()).toISOString();
  const network = await queryOne<NetworkSyncRow>(
    db,
    "SELECT id, name, sync_adapter, api_url, api_key_encrypted, sync_enabled FROM networks WHERE CAST(id AS TEXT) = ? AND archived_at IS NULL",
    [networkId],
  );
  if (!network) return emptySyncResult(networkId, "none", "error", "Network not found");

  const adapter = (network.sync_adapter ?? "none") as NetworkSyncAdapter;
  if (adapter === "none" || !network.api_url || !network.api_key_encrypted) {
    return emptySyncResult(networkId, adapter, "skipped", "Sync adapter, api_url, or encrypted API key missing");
  }

  const cred = await decryptCredential(env, network.api_key_encrypted).catch(() => null);
  const apiKey = cred?.apiToken?.trim() ?? "";
  if (!apiKey) {
    await recordSyncLog(db, networkId, "error", "Failed to decrypt API key", nowIso);
    return emptySyncResult(networkId, adapter, "error", "Failed to decrypt API key");
  }

  const fetched = await fetchOffersWithBreaker(
    env,
    db,
    network,
    adapter,
    apiKey,
    fetchImpl,
    nowIso,
    opts.selectedExternalIds,
  );
  if (!fetched.ok) return fetched.result;

  const records = selectRecordsForSync(fetched.records, opts);
  return applySyncedOffersBatch(db, networkId, adapter, records, nowIso);
}
