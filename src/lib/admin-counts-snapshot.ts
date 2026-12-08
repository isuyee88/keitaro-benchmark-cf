/**
 * admin-counts-snapshot.ts —— #974(S1) 管理端实体计数预计算快照。
 *
 * 将 `/api/admin/system/status` 原本每次请求执行的 7 个 `SELECT COUNT(*) WHERE archived_at IS NULL`
 * 收敛为 Cron 预计算写入 `app_meta`（key = `entity_counts_snapshot`），并附带 `asOf` 时间戳。
 * 读路径先读 `app_meta` 快照（1 行主键读），仅当快照缺失或损坏时才回落实时计数。
 */
import type { D1Database } from "@cloudflare/workers-types";
import { executeSql, queryOne } from "../infra/db";

export const ENTITY_COUNTS_SNAPSHOT_KEY = "entity_counts_snapshot";

export interface EntityCountsSnapshot {
  campaigns: number;
  offers: number;
  flows: number;
  landings: number;
  sources: number;
  networks: number;
  domains: number;
  asOf: string;
}

export async function computeLiveEntityCounts(
  db: D1Database,
  nowISO = new Date().toISOString(),
): Promise<EntityCountsSnapshot | null> {
  const row = await queryOne<Record<string, number | string>>(
    db,
    `SELECT
       (SELECT COUNT(*) FROM campaigns WHERE archived_at IS NULL) AS campaigns,
       (SELECT COUNT(*) FROM offers    WHERE archived_at IS NULL) AS offers,
       (SELECT COUNT(*) FROM flows     WHERE archived_at IS NULL) AS flows,
       (SELECT COUNT(*) FROM landings  WHERE archived_at IS NULL) AS landings,
       (SELECT COUNT(*) FROM sources   WHERE archived_at IS NULL) AS sources,
       (SELECT COUNT(*) FROM networks  WHERE archived_at IS NULL) AS networks,
       (SELECT COUNT(*) FROM domains   WHERE archived_at IS NULL) AS domains`,
  );
  if (!row) return null;
  const n = (v: unknown) => Number(v) || 0;
  return {
    campaigns: n(row.campaigns),
    offers: n(row.offers),
    flows: n(row.flows),
    landings: n(row.landings),
    sources: n(row.sources),
    networks: n(row.networks),
    domains: n(row.domains),
    asOf: nowISO,
  };
}

export async function refreshEntityCountsSnapshot(
  db: D1Database,
  nowISO = new Date().toISOString(),
): Promise<EntityCountsSnapshot | null> {
  const snap = await computeLiveEntityCounts(db, nowISO);
  if (!snap) return null;
  await executeSql(
    db,
    `INSERT INTO app_meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [ENTITY_COUNTS_SNAPSHOT_KEY, JSON.stringify(snap)],
  );
  return snap;
}

export function parseEntityCountsSnapshot(raw: string | null | undefined): EntityCountsSnapshot | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<EntityCountsSnapshot>;
    if (!parsed || typeof parsed !== "object" || typeof parsed.asOf !== "string") return null;
    const keys = ["campaigns", "offers", "flows", "landings", "sources", "networks", "domains"] as const;
    for (const k of keys) {
      if (typeof parsed[k] !== "number" || !Number.isFinite(parsed[k])) return null;
    }
    return parsed as EntityCountsSnapshot;
  } catch {
    return null;
  }
}

export async function readEntityCountsSnapshot(db: D1Database): Promise<EntityCountsSnapshot | null> {
  try {
    const meta = await queryOne<{ value: string }>(db, "SELECT value FROM app_meta WHERE key = ?", [
      ENTITY_COUNTS_SNAPSHOT_KEY,
    ]);
    const parsed = parseEntityCountsSnapshot(meta?.value);
    if (parsed) return parsed;
  } catch {
    /* fall back to live count when snapshot unavailable */
  }
  return computeLiveEntityCounts(db);
}
