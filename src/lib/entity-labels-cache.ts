import type { Env } from "../types";
import { TieredCache } from "./tiered-cache";
import { readLiveConfigVersion } from "./live-config-cache";
import { ENTITY_LABEL_TABLES, loadEntityLabels, type EntityLabelMap, type EntityLabelTable } from "./entity-labels";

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
