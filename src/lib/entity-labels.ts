import type { D1Database } from "@cloudflare/workers-types";
import { D1_MAX_BIND_PARAMS, queryAll } from "../infra/db";
import type { Env } from "../types";
import { TieredCache } from "./tiered-cache";
import { readLiveConfigVersion } from "./live-config-cache";

/**
 * Read-time entity names for log/report rows. Names are never stored in AE; they are
 * fetched per page from D1 in bounded batches so renames and archived rows stay truthful.
 */
export type EntityLabelTable = "campaigns" | "offers" | "flows" | "landings" | "sources";

export const ENTITY_LABEL_TABLES: readonly EntityLabelTable[] = Object.freeze([
  "campaigns",
  "offers",
  "flows",
  "landings",
  "sources",
]);

/** D1 allows at most 100 bound parameters per query; keep one slot of headroom. */
const MAX_IDS_PER_QUERY = D1_MAX_BIND_PARAMS;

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
 * Load names for the given ids. One SELECT per table (chunks of 99); empty ids are ignored.
 * Archived rows are included: their historical log entries should still show the name.
 * Display labels must never fail a log/report read, so each table is fetched independently;
 * one failed table only drops that table's names and the UI falls back to `#ID`.
 */
export async function loadEntityLabels(
  db: D1Database,
  refs: Partial<Record<EntityLabelTable, Iterable<string>>>,
): Promise<EntityLabelMap> {
  const out: EntityLabelMap = {};
  await Promise.all(
    ENTITY_LABEL_TABLES.map(async (table) => {
      const ids = [...new Set([...(refs[table] ?? [])].filter((id) => typeof id === "string" && id.length > 0))];
      if (ids.length === 0) return;
      try {
        const names: Record<string, string> = {};
        for (let index = 0; index < ids.length; index += MAX_IDS_PER_QUERY) {
          const chunk = ids.slice(index, index + MAX_IDS_PER_QUERY);
          const placeholders = chunk.map(() => "?").join(",");
          const rows = await queryAll<{ id: unknown; name: unknown }>(
            db,
            `SELECT id, name FROM ${table} WHERE id IN (${placeholders})`,
            chunk,
          );
          for (const row of rows) {
            if (typeof row.id !== "string" && typeof row.id !== "number") continue;
            if (typeof row.name !== "string" || row.name === "") continue;
            names[String(row.id)] = row.name;
          }
        }
        if (Object.keys(names).length > 0) out[table] = names;
      } catch (error) {
        console.warn({
          event: "entity_labels_unavailable",
          table,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }),
  );
  return out;
}

const labelCache = new TieredCache<string, Record<string, string>>({
  ttlMs: 60_000,
  maxEntries: 1024,
});

/**
 * 分级缓存版实体译名字典（L0 60s + Singleflight，按 liveConfigVersion 分片）：
 * 命中时 0 次 D1 查询；后台保存/重命名实体即递增 version 自动失效，无 version 时直落 D1。
 */
export async function loadEntityLabelsCached(
  env: Pick<Env, "DB" | "DOMAIN_CONFIG_CACHE">,
  refs: Partial<Record<EntityLabelTable, Iterable<string>>>,
): Promise<EntityLabelMap> {
  const version = env.DOMAIN_CONFIG_CACHE ? await readLiveConfigVersion(env as Env).catch(() => null) : null;
  if (!version) return loadEntityLabels(env.DB, refs);

  const out: EntityLabelMap = {};
  await Promise.all(
    ENTITY_LABEL_TABLES.map(async (table) => {
      const ids = [...new Set([...(refs[table] ?? [])].filter((id) => typeof id === "string" && id.length > 0))].sort();
      if (ids.length === 0) return;
      const cacheKey = `${version}:${table}:${ids.join(",")}`;
      const names = await labelCache.get(cacheKey, async () => {
        const res = await loadEntityLabels(env.DB, { [table]: ids });
        return res[table] ?? {};
      });
      if (Object.keys(names).length > 0) out[table] = names;
    }),
  );
  return out;
}
