import type { Env } from "../types";
import { deleteKvKey, listKvKeys, readKvText, readKvTextStrict, writeKvTextStrict } from "../infra/cache";
import { prepareStmt, queryAll, queryOne } from "../infra/db";
import { buildOfferConfig, readOfferPublicationRow, type OfferConfig } from "./offer-config";
import { buildCampaignConfig, buildCampaignTombstone } from "./campaign-config";
import { buildSourceConfig } from "./source-config";
import { buildLandingHtml } from "./landing-config";
import { syncCampaignFlows } from "./flow-config";
import { buildRuntimeSettings, compactRuntimeSettingsForKv, runtimeSettingsKey } from "./runtime-settings";

const KINDS = [
  "offers",
  "campaigns",
  "sources",
  "landings",
  "flows",
  "settings",
  "campaign_tombstones",
  "published_offers",
  "published_sources",
  "published_landings",
  "pending",
] as const;
const PENDING_PREFIX = "runtime:repair:pending:";
type Kind = (typeof KINDS)[number];
type EntityKind = "offers" | "campaigns" | "sources" | "landings";
type Row = Record<string, unknown>;
interface RepairResult {
  kind: Kind;
  inspected: number;
  repaired: number;
  failed: number;
  cursor: string;
  errors: { id: string; code: "snapshot_repair_failed" }[];
}
interface RepairState {
  kind: Kind;
  cursor: string;
  cursors?: Partial<Record<Kind, string>>;
  lastResult?: RepairResult;
}

export function runtimeSnapshotRepairStatusKey(env: Env): string {
  return `runtime:repair:v1:${env.ENVIRONMENT || "production"}`;
}

async function readState(env: Env): Promise<RepairState> {
  const raw = await readKvText(env.DOMAIN_CONFIG_CACHE, runtimeSnapshotRepairStatusKey(env));
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (KINDS.includes(parsed.kind) && typeof parsed.cursor === "string") return parsed;
    } catch {
      /* A damaged cursor restarts a bounded sweep, never an unbounded scan. */
    }
  }
  return { kind: KINDS[0], cursor: "" };
}

function entityKey(kind: EntityKind, id: string): string {
  return `${{ offers: "offer", campaigns: "campaign", sources: "source", landings: "landing" }[kind]}:${id}`;
}

async function readEntity(env: Env, kind: EntityKind, id: string): Promise<Row | null> {
  if (kind === "offers") return readOfferPublicationRow(env.DB, id);
  // Table names are exclusively the fixed internal enum; identifiers remain bound parameters.
  return queryOne<Row>(env.DB, `SELECT * FROM ${kind} WHERE id = ?`, [id]);
}

/** #623：Offer 正向目录页（严格 success 守护）——失败必须抛（页面失败、游标不推进），
 *  绝不把 success:false/畸形目录伪装成「空成功」推进游标。 */
async function readOfferCatalogPage(env: Env, cursor: string, limit: number): Promise<Array<{ id: string }>> {
  const res = await prepareStmt(env.DB, "SELECT id FROM offers WHERE id > ? ORDER BY id LIMIT ?", [
    Number(cursor || 0),
    limit,
  ]).all<{ id: string }>();
  if (!res || res.success !== true || !Array.isArray(res.results)) throw new Error("Runtime offer catalog read failed");
  return res.results;
}

/** #623：Offer 正向巡检页按「一页批读」做初始投影——目录查询外只发 1 条 IN 联表读，
 *  替代逐行 readOfferPublicationRow（10 条完全健康页初始 D1 由 11 → 2，空页仍 1；KV 业务写删仍 0）。
 *  行形状与 readOfferPublicationRow 一致（o.* + network_offer_parameters + id 归一为 string）。
 *  批读失败由调用方降级逐行 repairEntity（正确性不变，仅预算不达标）。 */
async function readOfferRows(env: Env, ids: string[]): Promise<Map<string, Row>> {
  const out = new Map<string, Row>();
  if (ids.length === 0) return out;
  const placeholders = ids.map(() => "?").join(",");
  const res = await prepareStmt(
    env.DB,
    `SELECT o.*, n.offer_parameters AS network_offer_parameters
     FROM offers o LEFT JOIN networks n ON n.id = o.network_id AND n.status = 'active' AND n.archived_at IS NULL
     WHERE o.id IN (${placeholders})`,
    ids,
  ).all<Record<string, unknown>>();
  if (!res || res.success !== true || !Array.isArray(res.results)) throw new Error("Runtime offer batch read failed");
  for (const row of res.results) {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("Runtime offer batch row malformed");
    const rawId = (row as Row).id;
    if (typeof rawId !== "string" && typeof rawId !== "number") throw new Error("Runtime offer batch row malformed");
    const rid = String(rawId);
    if (rid) out.set(rid, { ...row, id: rid });
  }
  return out;
}

function projectEntity(kind: EntityKind, id: string, row: Row | null, existing: string | null): string | null {
  const archived = !row || !!row.archived_at || row.state === "archived" || row.status === "archived";
  if (archived) {
    if (kind === "campaigns") return JSON.stringify(buildCampaignTombstone(id));
    if (kind === "sources") return JSON.stringify(buildSourceConfig({ id, status: "archived" }));
    return null;
  }
  const value = { ...row, id };
  if (kind === "landings") return buildLandingHtml(value);
  if (kind === "campaigns") return JSON.stringify(buildCampaignConfig(value));
  if (kind === "sources") return JSON.stringify(buildSourceConfig(value));
  let previous: Partial<OfferConfig> | null = null;
  try {
    const parsed = existing === null ? null : JSON.parse(existing);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) previous = parsed;
  } catch {
    /* A malformed runtime projection is repaired from D1. */
  }
  return JSON.stringify(buildOfferConfig(value, previous));
}

function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonicalJson(item)]),
    );
  return value;
}

function matchesSnapshot(current: string | null, expected: string | null, html = false): boolean {
  if (current === expected) return true;
  if (html || current === null || expected === null) return false;
  try {
    return JSON.stringify(canonicalJson(JSON.parse(current))) === JSON.stringify(canonicalJson(JSON.parse(expected)));
  } catch {
    return false;
  }
}

/** KV has no CAS. Re-read after publication and compensate observed management changes.
 * This is eventual repair, not a replacement for the Flow publication lease or atomic CRUD.
 * Failed compensation stays visible and is explicitly retried even if our old write now exists. */
async function readKvStrict(env: Env, key: string): Promise<string | null> {
  return readKvTextStrict(env.DOMAIN_CONFIG_CACHE, key);
}

async function writeKvStrict(env: Env, key: string, value: string): Promise<void> {
  await writeKvTextStrict(env.DOMAIN_CONFIG_CACHE, key, value);
}

async function deleteKvStrict(env: Env, key: string): Promise<void> {
  const ok = await deleteKvKey(env.DOMAIN_CONFIG_CACHE, key);
  if (!ok) throw new Error(`KV delete failed: ${key}`);
}

async function repairEntity(env: Env, kind: EntityKind, id: string): Promise<boolean> {
  const key = entityKey(kind, id);
  const pendingKey = `${PENDING_PREFIX}${key}`;
  let pending = (await readKvStrict(env, pendingKey)) !== null;
  let row = await readEntity(env, kind, id);
  let repaired = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await readKvStrict(env, key);
    const expected = projectEntity(kind, id, row, current);
    if (matchesSnapshot(current, expected, kind === "landings")) {
      if (pending) await deleteKvStrict(env, pendingKey);
      return repaired;
    }
    // Intent protects interrupted repair; the D1 sweep independently recovers failed CRUD writes.
    if (!pending) {
      await writeKvStrict(env, pendingKey, "1");
      pending = true;
    }
    if (expected === null) await deleteKvStrict(env, key);
    else await writeKvStrict(env, key, expected);
    repaired = true;
    const latest = await readEntity(env, kind, id);
    if (JSON.stringify(latest) === JSON.stringify(row)) {
      await deleteKvStrict(env, pendingKey);
      return true;
    }
    row = latest;
  }
  throw new Error("Runtime snapshot changed throughout repair");
}

async function repairSettings(env: Env): Promise<boolean> {
  const key = runtimeSettingsKey(env);
  const pendingKey = `${PENDING_PREFIX}${key}`;
  let pending = (await readKvStrict(env, pendingKey)) !== null;
  const load = async () =>
    buildRuntimeSettings(
      await queryAll<{ key: string; value: string }>(env.DB, "SELECT key, value FROM app_settings ORDER BY key"),
    );
  let settings = await load();
  let repaired = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const expected = JSON.stringify(compactRuntimeSettingsForKv(settings));
    if (matchesSnapshot(await readKvStrict(env, key), expected)) {
      if (pending) await deleteKvStrict(env, pendingKey);
      return repaired;
    }
    if (!pending) {
      await writeKvStrict(env, pendingKey, "1");
      pending = true;
    }
    // Deliberately bypass the interactive writer's swallowed-error policy: repair must report failure.
    await writeKvStrict(env, key, expected);
    repaired = true;
    const latest = await load();
    if (JSON.stringify(settings) === JSON.stringify(latest)) {
      await deleteKvStrict(env, pendingKey);
      return true;
    }
    settings = latest;
  }
  throw new Error("Runtime settings changed throughout repair");
}

const PUBLISHED_KIND_MAP: Partial<Record<Kind, EntityKind>> = {
  published_offers: "offers",
  published_sources: "sources",
  published_landings: "landings",
};

const PENDING_TARGET_MAP: Record<"offer" | "campaign" | "source" | "landing", EntityKind> = {
  offer: "offers",
  campaign: "campaigns",
  source: "sources",
  landing: "landings",
};

async function readRepairPageRows(
  env: Env,
  kind: Kind,
  publishedKind: EntityKind | null,
  cursor: string,
  limit: number,
) {
  const scanPrefix = kind === "pending" ? PENDING_PREFIX : publishedKind ? entityKey(publishedKind, "") : null;
  const keyPage = scanPrefix
    ? await listKvKeys(env.DOMAIN_CONFIG_CACHE, { prefix: scanPrefix, limit, ...(cursor ? { cursor } : {}) })
    : null;
  if (keyPage) {
    return { keyPage, rows: keyPage.keys.map(({ name }) => ({ id: name.slice(scanPrefix!.length) })) };
  }
  if (kind === "settings") return { keyPage: null, rows: [{ id: "settings" }] };
  if (kind === "campaign_tombstones") {
    const rows = await queryAll<{ id: string }>(
      env.DB,
      "SELECT campaign_id AS id FROM flow_campaign_publications WHERE suppressed = 1 AND campaign_id > ? ORDER BY campaign_id LIMIT ?",
      [cursor, limit],
    );
    return { keyPage: null, rows };
  }
  if (kind === "offers") return { keyPage: null, rows: await readOfferCatalogPage(env, cursor, limit) };
  const rows = await queryAll<{ id: string }>(
    env.DB,
    `SELECT id FROM ${kind === "flows" ? "campaigns" : kind} WHERE id > ? ORDER BY id LIMIT ?`,
    [Number(cursor || 0), limit],
  );
  return { keyPage: null, rows };
}

const OFFER_REPAIR_KV_CONCURRENCY = 5;

async function collectOfferRepairIds(env: Env, rows: Array<{ id: string | number }>): Promise<Set<string>> {
  const offerIds = rows.map(({ id }) => String(id)).filter((id) => /^\d{1,16}$/.test(id));
  const offerKvs = new Map<string, string | null>();
  const offerPending = new Set<string>();
  const offerKvFailed = new Set<string>();
  const offerBatchPromise = readOfferRows(env, offerIds)
    .then((batch) => ({ batch, failed: false }))
    .catch(() => ({ batch: null as Map<string, Row> | null, failed: true }));
  for (let i = 0; i < offerIds.length; i += OFFER_REPAIR_KV_CONCURRENCY) {
    const chunk = offerIds.slice(i, i + OFFER_REPAIR_KV_CONCURRENCY);
    await Promise.all(
      chunk.map(async (oid) => {
        const key = entityKey("offers", oid);
        try {
          const [current, pendingRaw] = await Promise.all([
            readKvTextStrict(env.DOMAIN_CONFIG_CACHE, key),
            readKvTextStrict(env.DOMAIN_CONFIG_CACHE, `${PENDING_PREFIX}${key}`),
          ]);
          offerKvs.set(oid, current);
          if (pendingRaw !== null) offerPending.add(oid);
        } catch {
          offerKvFailed.add(oid);
        }
      }),
    );
  }
  const { batch: offerBatch, failed: batchFailed } = await offerBatchPromise;
  const needsRepair = new Set<string>();
  for (const oid of offerIds) {
    if (batchFailed || offerPending.has(oid) || offerKvFailed.has(oid)) {
      needsRepair.add(oid);
      continue;
    }
    const current = offerKvs.get(oid) ?? null;
    const row = offerBatch?.get(oid);
    if (row === undefined || !matchesSnapshot(current, projectEntity("offers", oid, row, current))) {
      needsRepair.add(oid);
    }
  }
  return needsRepair;
}

async function repairSingleItem(
  env: Env,
  kind: Kind,
  publishedKind: EntityKind | null,
  id: string,
  offerNeedsRepair: Set<string>,
): Promise<boolean> {
  if (kind === "offers") {
    return /^\d{1,16}$/.test(id) && offerNeedsRepair.has(id) ? repairEntity(env, "offers", id) : false;
  }
  if (publishedKind) return /^\d{1,16}$/.test(id) ? repairEntity(env, publishedKind, id) : false;
  if (kind === "pending") {
    if (id === runtimeSettingsKey(env)) return repairSettings(env);
    const match = /^(offer|campaign|source|landing):(\d+)$/.exec(id);
    return match ? repairEntity(env, PENDING_TARGET_MAP[match[1] as keyof typeof PENDING_TARGET_MAP], match[2]) : false;
  }
  if (kind === "settings") return repairSettings(env);
  if (kind === "flows") {
    return (await readKvText(env.DOMAIN_CONFIG_CACHE, `flows:${id}`)) === null
      ? syncCampaignFlows(env.DOMAIN_CONFIG_CACHE, env.DB, id)
      : false;
  }
  if (kind === "campaign_tombstones") {
    const latest = await queryOne<{ suppressed: number }>(
      env.DB,
      "SELECT suppressed FROM flow_campaign_publications WHERE campaign_id = ?",
      [id],
    );
    return latest?.suppressed === 1 ? repairEntity(env, "campaigns", id) : false;
  }
  return repairEntity(env, kind as EntityKind, id);
}

function resolveRepairCursor(
  kind: Kind,
  publishedKind: EntityKind | null,
  state: Awaited<ReturnType<typeof readState>>,
  rawCursor?: string,
): string {
  const cursor = rawCursor ?? state.cursors?.[kind] ?? (state.kind === kind ? state.cursor : "");
  if (
    typeof cursor !== "string" ||
    cursor.length > 2048 ||
    (kind !== "pending" && !publishedKind && cursor !== "" && !/^\d{1,16}$/.test(cursor))
  ) {
    throw new Error("Invalid runtime repair cursor");
  }
  return cursor;
}

function nextPageCursor(
  kind: Kind,
  keyPage: Awaited<ReturnType<typeof listKvKeys>> | null,
  rowsCount: number,
  limit: number,
  previous: string,
): string {
  if (keyPage) return !keyPage.list_complete ? (keyPage.cursor ?? "") : "";
  return kind !== "settings" && rowsCount === limit ? previous : "";
}

/** One bounded page per invocation. Call from the existing Cron, never from click handling. */
export async function repairRuntimeSnapshots(
  env: Env,
  options: {
    kind?: Kind;
    cursor?: string;
    limit?: number;
  } = {},
): Promise<RepairResult> {
  const state = await readState(env);
  const kind = options.kind ?? state.kind;
  if (!KINDS.includes(kind)) throw new Error("Invalid runtime repair kind");
  const publishedKind = PUBLISHED_KIND_MAP[kind] ?? null;
  const cursor = resolveRepairCursor(kind, publishedKind, state, options.cursor);
  const limit = Number.isFinite(options.limit ?? 10) ? Math.min(10, Math.max(1, Math.trunc(options.limit ?? 10))) : 10;
  const { keyPage, rows } = await readRepairPageRows(env, kind, publishedKind, cursor, limit);
  const result: RepairResult = { kind, inspected: rows.length, repaired: 0, failed: 0, cursor: "", errors: [] };
  const offerNeedsRepair = kind === "offers" ? await collectOfferRepairIds(env, rows) : new Set<string>();
  let previous = cursor;
  for (const item of rows) {
    const id = String(item.id);
    try {
      if (await repairSingleItem(env, kind, publishedKind, id, offerNeedsRepair)) result.repaired += 1;
    } catch {
      result.failed += 1;
      result.errors.push({ id, code: "snapshot_repair_failed" });
    }
    previous = id;
  }
  result.cursor = nextPageCursor(kind, keyPage, rows.length, limit, previous);
  const nextKind = KINDS[(KINDS.indexOf(kind) + 1) % KINDS.length];
  const cursors = { ...state.cursors, [kind]: result.cursor };
  await writeKvStrict(
    env,
    runtimeSnapshotRepairStatusKey(env),
    JSON.stringify({
      version: 1,
      kind: nextKind,
      cursor: cursors[nextKind] ?? "",
      cursors,
      checkedAt: new Date().toISOString(),
      lastResult: result,
    }),
  );
  return result;
}
