// routes/archive.ts —— F7 #7 Archive：归档列表、恢复、永久删除、保留期清理。
// 鉴权：/api/admin/* 全局 requireAdmin（src/app.ts），本路由不重复。
// 保留期：Settings → System 的 archiveRetentionDays；每次打开 Archive 时清理过期归档。
import { Hono } from "hono";

import type { Env } from "../types";
import {
  ENTITY_NAMES,
  type EntityName,
  countArchived,
  getEntity,
  listArchived,
  purgeAllArchived,
  purgeEntity,
  purgeExpired,
  restoreEntity,
} from "../lib/entities";
import { syncOfferConfig, removeOfferConfig } from "../lib/offer-config";
import { campaignConfigKey, syncCampaignConfig, tombstoneCampaignConfig } from "../lib/campaign-config";
import { syncCampaignFlows, removeCampaignFlows } from "../lib/flow-config";
import { syncLandingConfig, removeLandingConfig } from "../lib/landing-config";

export const archive = new Hono<{ Bindings: Env }>();

const DEFAULT_RETENTION_DAYS = 60;

async function retentionDays(env: Env): Promise<number | null> {
  try {
    const res = await env.DB.prepare("SELECT key, value FROM app_settings")
      .all<{ key: string; value: string }>();
    const rows = res.results ?? [];
    const row = rows.find((r) => r.key === "system");
    if (!row) return DEFAULT_RETENTION_DAYS;
    try {
      const parsed = JSON.parse(row.value) as { archiveRetentionDays?: unknown } | null;
      const days = parsed?.archiveRetentionDays;
      if (typeof days === "number" && Number.isInteger(days) && days >= 0) return days;
      return DEFAULT_RETENTION_DAYS;
    } catch {
      // System 行损坏：宁可跳过自动清理，也不按默认 60 天误删用户归档。
      return null;
    }
  } catch {
    return null;
  }
}

function cutoffIso(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

async function purgeExpiredAll(env: Env, days: number): Promise<number> {
  if (days <= 0) return 0; // 0 = 保留全部归档（与 Settings 提示/Keitaro 基线一致）
  const cutoff = cutoffIso(days);
  let purged = 0;
  for (const name of ENTITY_NAMES) {
    const def = getEntity(name)!;
    const expired = await env.DB.prepare(
      `SELECT * FROM ${def.table} WHERE archived_at IS NOT NULL AND archived_at < ?`
    )
      .bind(cutoff)
      .all();
    const q = purgeExpired(def, cutoff);
    const res = await env.DB.prepare(q.sql)
      .bind(...q.params)
      .run();
    purged += Number(res.meta?.changes ?? 0);
    for (const row of expired.results ?? []) await dropCache(env, name, row as Record<string, unknown>);
  }
  return purged;
}

/** 归档行恢复后重建点击/配置缓存（失败只影响缓存新鲜度）。 */
async function resync(env: Env, name: EntityName, row: Record<string, unknown>): Promise<void> {
  try {
    if (name === "offers") await syncOfferConfig(env.DOMAIN_CONFIG_CACHE, row);
    else if (name === "campaigns") {
      await syncCampaignConfig(env.DOMAIN_CONFIG_CACHE, row);
      // 归档 campaign 时删过 flow 快照，恢复必须重建，否则流量决策静默降级。
      await syncCampaignFlows(env.DOMAIN_CONFIG_CACHE, env.DB, String(row.id));
    } else if (name === "flows") await syncCampaignFlows(env.DOMAIN_CONFIG_CACHE, env.DB, row.campaign_id as string | null);
    else if (name === "landings") await syncLandingConfig(env.DOMAIN_CONFIG_CACHE, row);
  } catch {
    /* KV 故障：TTL 或下次保存重试 */
  }
}

/** 永久删除前确保缓存不再引用该对象（归档时已处理过，这里幂等兜底）。 */
async function dropCache(env: Env, name: EntityName, row: Record<string, unknown>): Promise<void> {
  try {
    if (name === "offers") await removeOfferConfig(env.DOMAIN_CONFIG_CACHE, String(row.id));
    else if (name === "campaigns") {
      // 永久删除同样留墓碑：删键会让点击侧 fail-open，已签发链接重新可跑。
      await tombstoneCampaignConfig(env.DOMAIN_CONFIG_CACHE, String(row.id));
      await removeCampaignFlows(env.DOMAIN_CONFIG_CACHE, String(row.id));
    } else if (name === "flows") await syncCampaignFlows(env.DOMAIN_CONFIG_CACHE, env.DB, row.campaign_id as string | null);
    else if (name === "landings") await removeLandingConfig(env.DOMAIN_CONFIG_CACHE, String(row.id));
  } catch {
    /* KV 故障：TTL 到期后自然失效 */
  }
}

function parseEntity(raw: string | undefined): EntityName | null {
  if (!raw) return null;
  return (ENTITY_NAMES as string[]).includes(raw) ? (raw as EntityName) : null;
}

archive.get("/", async (c) => {
  c.header("Cache-Control", "no-store");
  const name = parseEntity(c.req.query("entity") ?? "offers");
  if (!name) return c.json({ ok: false, status: 400, error: "unknown entity" }, 400);

  const days = await retentionDays(c.env);
  let purged = 0;
  // null = System 设置读取/解析失败：跳过自动清理（fail-closed，避免误删）。
  if (days !== null) {
    try {
      purged = await purgeExpiredAll(c.env, days);
    } catch {
      /* 清理失败不影响读取；下次打开再试 */
    }
  }

  // 自愈：归档时墓碑写入可能因 KV 故障失败，打开 Archive 时补写，避免点击侧 fail-open 永久放量。
  try {
    const ac = await c.env.DB.prepare("SELECT id FROM campaigns WHERE archived_at IS NOT NULL").all<{ id: string }>();
    for (const { id } of ac.results ?? []) {
      let current: string | null = null;
      try {
        current = await c.env.DOMAIN_CONFIG_CACHE.get(campaignConfigKey(id));
      } catch {
        continue;
      }
      if (current) {
        try {
          if (JSON.parse(current).state === "archived") continue;
        } catch {
          /* 坏缓存：按未墓碑处理 */
        }
      }
      await tombstoneCampaignConfig(c.env.DOMAIN_CONFIG_CACHE, id);
    }
  } catch {
    /* KV 或 D1 故障：下次打开再补 */
  }

  const q = listArchived(getEntity(name)!);
  const res = await c.env.DB.prepare(q.sql).all();
  const counts: Record<string, number> = {};
  for (const n of ENTITY_NAMES) {
    const cq = countArchived(getEntity(n)!);
    const row = await c.env.DB.prepare(cq.sql).first<{ n: number }>();
    counts[n] = Number(row?.n ?? 0);
  }
  return c.json({ ok: true, entity: name, retentionDays: days, purged, counts, rows: res.results ?? [] });
});

archive.post("/:entity/:id/restore", async (c) => {
  c.header("Cache-Control", "no-store");
  const name = parseEntity(c.req.param("entity"));
  if (!name) return c.json({ ok: false, status: 400, error: "unknown entity" }, 400);
  const def = getEntity(name)!;

  const q = restoreEntity(def, c.req.param("id"));
  const res = await c.env.DB.prepare(q.sql)
    .bind(...q.params)
    .run();
  if (Number(res.meta?.changes ?? 0) === 0) {
    return c.json({ ok: false, status: 404, error: "not found in archive" }, 404);
  }

  const row = await c.env.DB.prepare(`SELECT * FROM ${def.table} WHERE id = ?`).bind(c.req.param("id")).first();
  if (row) await resync(c.env, name, row as Record<string, unknown>);
  return c.json({ ok: true, restored: true, row });
});

archive.delete("/:entity/:id", async (c) => {
  c.header("Cache-Control", "no-store");
  const name = parseEntity(c.req.param("entity"));
  if (!name) return c.json({ ok: false, status: 400, error: "unknown entity" }, 400);
  const def = getEntity(name)!;

  const row = await c.env.DB.prepare(`SELECT * FROM ${def.table} WHERE id = ? AND archived_at IS NOT NULL`)
    .bind(c.req.param("id"))
    .first();
  if (!row) return c.json({ ok: false, status: 404, error: "not found in archive" }, 404);

  const q = purgeEntity(def, c.req.param("id"));
  const res = await c.env.DB.prepare(q.sql)
    .bind(...q.params)
    .run();
  if (Number(res.meta?.changes ?? 0) === 0) {
    return c.json({ ok: false, status: 404, error: "not found in archive" }, 404);
  }
  await dropCache(c.env, name, row as Record<string, unknown>);
  return c.json({ ok: true, purged: true });
});

archive.delete("/", async (c) => {
  c.header("Cache-Control", "no-store");
  const purged: Record<string, number> = {};
  for (const name of ENTITY_NAMES) {
    const def = getEntity(name)!;
    const rows = await c.env.DB.prepare(`SELECT * FROM ${def.table} WHERE archived_at IS NOT NULL`).all();
    const q = purgeAllArchived(def);
    const res = await c.env.DB.prepare(q.sql).run();
    purged[name] = Number(res.meta?.changes ?? 0);
    // 归档时 KV 删除可能失败；清空前按行兜底，避免旧缓存继续接流量。
    for (const row of rows.results ?? []) await dropCache(c.env, name, row as Record<string, unknown>);
  }
  return c.json({ ok: true, purged });
});
