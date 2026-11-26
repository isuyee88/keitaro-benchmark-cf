import type { D1Database } from "@cloudflare/workers-types";

/**
 * Read-time entity names for log/report rows. Names are never stored in AE; they are
 * fetched per page from D1 in bounded batches so renames and archived rows stay truthful.
 */
export type EntityLabelTable = "campaigns" | "offers" | "flows" | "landings" | "sources" | "networks" | "groups";

export const ENTITY_LABEL_TABLES: readonly EntityLabelTable[] = Object.freeze([
  "campaigns",
  "offers",
  "flows",
  "landings",
  "sources",
  "networks",
  "groups",
]);

const TABLE_SET = new Set<string>(ENTITY_LABEL_TABLES);
const MAX_IDS_PER_QUERY = 200;

export type EntityLabelMap = Partial<Record<EntityLabelTable, Record<string, string>>>;

/** Report dimension keys that reference an entity table. */
export const ENTITY_DIM_TABLES: Readonly<Record<string, EntityLabelTable>> = Object.freeze({
  campaignId: "campaigns",
  offerId: "offers",
  flowId: "flows",
  landingId: "landings",
  sourceId: "sources",
});

export interface EntityRowLabels {
  campaign?: string;
  offer?: string;
  flow?: string;
  landing?: string;
  source?: string;
}

export function rowEntityLabels(
  labels: EntityLabelMap,
  row: {
    campaignId?: string | null;
    offerId?: string | null;
    flowId?: string | null;
    landingId?: string | null;
    sourceId?: string | null;
  },
): EntityRowLabels {
  const pick = (table: EntityLabelTable, id: string | null | undefined) => (id ? labels[table]?.[id] : undefined);
  return {
    campaign: pick("campaigns", row.campaignId),
    offer: pick("offers", row.offerId),
    flow: pick("flows", row.flowId),
    landing: pick("landings", row.landingId),
    source: pick("sources", row.sourceId),
  };
}

/**
 * Load names for the given ids. One SELECT per table (chunks of 200); empty ids are ignored.
 * Archived rows are included: their historical log entries should still show the name.
 */
/**
 * Display labels must never fail a log/report read: on a D1 error return no names and
 * let the UI fall back to `#ID`.
 */
export async function safeLoadEntityLabels(
  db: D1Database,
  refs: Partial<Record<EntityLabelTable, Iterable<string>>>,
): Promise<EntityLabelMap> {
  try {
    return await loadEntityLabels(db, refs);
  } catch {
    console.warn({ event: "entity_labels_unavailable" });
    return {};
  }
}

export async function loadEntityLabels(
  db: D1Database,
  refs: Partial<Record<EntityLabelTable, Iterable<string>>>,
): Promise<EntityLabelMap> {
  const out: EntityLabelMap = {};
  for (const table of ENTITY_LABEL_TABLES) {
    if (!TABLE_SET.has(table)) continue;
    const ids = [...new Set([...(refs[table] ?? [])].filter((id) => typeof id === "string" && id.length > 0))];
    if (ids.length === 0) continue;
    const names: Record<string, string> = {};
    for (let index = 0; index < ids.length; index += MAX_IDS_PER_QUERY) {
      const chunk = ids.slice(index, index + MAX_IDS_PER_QUERY);
      const placeholders = chunk.map(() => "?").join(",");
      const result = await db
        .prepare(`SELECT id, name FROM ${table} WHERE id IN (${placeholders})`)
        .bind(...chunk)
        .all<{ id: unknown; name: unknown }>();
      for (const row of result.results ?? []) {
        if (typeof row.id !== "string" && typeof row.id !== "number") continue;
        if (typeof row.name !== "string" || row.name === "") continue;
        names[String(row.id)] = row.name;
      }
    }
    if (Object.keys(names).length > 0) out[table] = names;
  }
  return out;
}
