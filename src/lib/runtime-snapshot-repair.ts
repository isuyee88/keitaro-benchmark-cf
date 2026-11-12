import type { Env } from "../types";
import { buildOfferConfig, readOfferPublicationRow, type OfferConfig } from "./offer-config";
import { buildCampaignConfig, buildCampaignTombstone } from "./campaign-config";
import { buildSourceConfig } from "./source-config";
import { buildLandingHtml } from "./landing-config";
import { syncCampaignFlows } from "./flow-config";
import { buildRuntimeSettings, runtimeSettingsKey } from "./runtime-settings";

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
  const raw = await env.DOMAIN_CONFIG_CACHE.get(runtimeSnapshotRepairStatusKey(env));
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
  return env.DB.prepare(`SELECT * FROM ${kind} WHERE id = ?`).bind(id).first<Row>();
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
async function repairEntity(env: Env, kind: EntityKind, id: string): Promise<boolean> {
  const key = entityKey(kind, id);
  const pendingKey = `${PENDING_PREFIX}${key}`;
  let pending = (await env.DOMAIN_CONFIG_CACHE.get(pendingKey)) !== null;
  let row = await readEntity(env, kind, id);
  let repaired = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await env.DOMAIN_CONFIG_CACHE.get(key);
    const expected = projectEntity(kind, id, row, current);
    if (matchesSnapshot(current, expected, kind === "landings")) {
      if (pending) await env.DOMAIN_CONFIG_CACHE.delete(pendingKey);
      return repaired;
    }
    // Intent protects interrupted repair; the D1 sweep independently recovers failed CRUD writes.
    if (!pending) {
      await env.DOMAIN_CONFIG_CACHE.put(pendingKey, "1");
      pending = true;
    }
    if (expected === null) await env.DOMAIN_CONFIG_CACHE.delete(key);
    else await env.DOMAIN_CONFIG_CACHE.put(key, expected);
    repaired = true;
    const latest = await readEntity(env, kind, id);
    if (JSON.stringify(latest) === JSON.stringify(row)) {
      await env.DOMAIN_CONFIG_CACHE.delete(pendingKey);
      return true;
    }
    row = latest;
  }
  throw new Error("Runtime snapshot changed throughout repair");
}

async function repairSettings(env: Env): Promise<boolean> {
  const key = runtimeSettingsKey(env);
  const pendingKey = `${PENDING_PREFIX}${key}`;
  let pending = (await env.DOMAIN_CONFIG_CACHE.get(pendingKey)) !== null;
  const load = async () =>
    buildRuntimeSettings(
      (await env.DB.prepare("SELECT key, value FROM app_settings ORDER BY key").all<{ key: string; value: string }>())
        .results,
    );
  let settings = await load();
  let repaired = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const expected = JSON.stringify(settings);
    if (matchesSnapshot(await env.DOMAIN_CONFIG_CACHE.get(key), expected)) {
      if (pending) await env.DOMAIN_CONFIG_CACHE.delete(pendingKey);
      return repaired;
    }
    if (!pending) {
      await env.DOMAIN_CONFIG_CACHE.put(pendingKey, "1");
      pending = true;
    }
    // Deliberately bypass the interactive writer's swallowed-error policy: repair must report failure.
    await env.DOMAIN_CONFIG_CACHE.put(key, expected);
    repaired = true;
    const latest = await load();
    if (JSON.stringify(settings) === JSON.stringify(latest)) {
      await env.DOMAIN_CONFIG_CACHE.delete(pendingKey);
      return true;
    }
    settings = latest;
  }
  throw new Error("Runtime settings changed throughout repair");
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
  const publishedKind =
    kind === "published_offers"
      ? "offers"
      : kind === "published_sources"
        ? "sources"
        : kind === "published_landings"
          ? "landings"
          : null;
  const cursor = options.cursor ?? state.cursors?.[kind] ?? (state.kind === kind ? state.cursor : "");
  if (
    typeof cursor !== "string" ||
    cursor.length > 2048 ||
    (kind !== "pending" && !publishedKind && cursor !== "" && !/^\d{1,16}$/.test(cursor))
  )
    throw new Error("Invalid runtime repair cursor");
  const limit = Number.isFinite(options.limit ?? 10) ? Math.min(10, Math.max(1, Math.trunc(options.limit ?? 10))) : 10;
  const scanPrefix = kind === "pending" ? PENDING_PREFIX : publishedKind ? entityKey(publishedKind, "") : null;
  const keyPage = scanPrefix
    ? await env.DOMAIN_CONFIG_CACHE.list({ prefix: scanPrefix, limit, ...(cursor ? { cursor } : {}) })
    : null;
  const rows = keyPage
    ? keyPage.keys.map(({ name }) => ({ id: name.slice(scanPrefix!.length) }))
    : kind === "settings"
      ? [{ id: "settings" }]
      : kind === "campaign_tombstones"
        ? (
            await env.DB.prepare(
              "SELECT campaign_id AS id FROM flow_campaign_publications WHERE suppressed = 1 AND campaign_id > ? ORDER BY campaign_id LIMIT ?",
            )
              .bind(cursor, limit)
              .all<{ id: string }>()
          ).results
        : (
            await env.DB.prepare(
              `SELECT id FROM ${kind === "flows" ? "campaigns" : kind} WHERE id > ? ORDER BY id LIMIT ?`,
            )
              .bind(Number(cursor || 0), limit)
              .all<{ id: string }>()
          ).results;
  const result: RepairResult = { kind, inspected: rows.length, repaired: 0, failed: 0, cursor: "", errors: [] };
  let previous = cursor;
  for (const item of rows) {
    const id = String(item.id);
    try {
      let repaired = false;
      if (publishedKind) {
        // A permanent D1 deletion cannot appear in the D1 sweep; inspect only managed numeric IDs.
        if (/^\d{1,16}$/.test(id)) repaired = await repairEntity(env, publishedKind, id);
      } else if (kind === "pending") {
        if (id === runtimeSettingsKey(env)) repaired = await repairSettings(env);
        else {
          const match = /^(offer|campaign|source|landing):(\d+)$/.exec(id);
          if (match) {
            const target = (
              { offer: "offers", campaign: "campaigns", source: "sources", landing: "landings" } as const
            )[match[1] as "offer" | "campaign" | "source" | "landing"];
            repaired = await repairEntity(env, target, match[2]);
          }
        }
      } else if (kind === "settings") repaired = await repairSettings(env);
      else if (kind === "flows") {
        if ((await env.DOMAIN_CONFIG_CACHE.get(`flows:${id}`)) === null)
          repaired = await syncCampaignFlows(env.DOMAIN_CONFIG_CACHE, env.DB, id);
      } else if (kind === "campaign_tombstones") {
        // Re-check suppression after listing: a concurrent restore must not become an archive.
        const latest = await env.DB.prepare("SELECT suppressed FROM flow_campaign_publications WHERE campaign_id = ?")
          .bind(id)
          .first<{ suppressed: number }>();
        if (latest?.suppressed === 1) repaired = await repairEntity(env, "campaigns", id);
      } else if (kind === "offers" || kind === "campaigns" || kind === "sources" || kind === "landings")
        repaired = await repairEntity(env, kind, id);
      if (repaired) result.repaired += 1;
    } catch {
      result.failed += 1;
      result.errors.push({ id, code: "snapshot_repair_failed" });
    }
    previous = id;
  }
  result.cursor = keyPage
    ? !keyPage.list_complete
      ? keyPage.cursor
      : ""
    : kind !== "settings" && rows.length === limit
      ? previous
      : "";
  // Rotate every page, not only at table exhaustion: large tables must not starve privacy/settings repair.
  const nextKind = KINDS[(KINDS.indexOf(kind) + 1) % KINDS.length];
  const cursors = { ...state.cursors, [kind]: result.cursor };
  await env.DOMAIN_CONFIG_CACHE.put(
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
