// routes/archive.ts —— F7 #7 Archive：归档列表、恢复、永久删除、保留期清理。
// 鉴权：/api/admin/* 全局 requireAdmin（src/app.ts），本路由不重复。
// 保留期：Settings → System 的 archiveRetentionDays；每次打开 Archive 时清理过期归档。
import { Hono } from "hono";

import type { Env } from "../types";
import { executeSql, queryAll, queryOne } from "../infra/db";
import { readKvJson } from "../infra/cache";
import { adminClaimsOf } from "../lib/auth";
import { writeAuditLogs } from "../lib/admin-logs";
import { effectiveArchiveRetentionDays, DEFAULT_ARCHIVE_RETENTION_DAYS } from "../lib/settings-defaults";
import {
  ENTITY_NAMES,
  type EntityName,
  countArchived,
  getEntity,
  listArchived,
  purgeEntity,
  restoreEntity,
  serializeEntityRow,
  serializeEntityRows,
} from "../lib/entities";
import { syncOfferConfig, removeOfferConfig, syncNetworkOffers } from "../lib/offer-config";
import { campaignConfigKey, syncCampaignConfig, tombstoneCampaignConfig } from "../lib/campaign-config";
import { syncCampaignFlows, removeCampaignFlows, syncLandingFlowVersions } from "../lib/flow-config";
import { syncLandingConfig, removeLandingConfig } from "../lib/landing-config";
import { syncSourceConfig } from "../lib/source-config";
import { bumpLiveConfigVersion } from "../lib/live-config-cache";
import { auditRetentionDryRun } from "../lib/retention";

/** 影响路由配置的归档实体：归档/恢复/删除后 bump 全局配置版本（其余靠 TTL 兜底）。 */
const ROUTING_ENTITIES = ["campaigns", "flows", "offers", "landings", "networks"];

export const archive = new Hono<{ Bindings: Env }>();

// 自愈逐批上限：KV GET/PUT 都计入 subrequest，单次打开最多处理 100 条，避免撞 1000 上限。
const SELF_HEAL_LIMIT = 100;
const ARCHIVE_DEFAULT_LIMIT = 50;
const ARCHIVE_MAX_LIMIT = 200;
const ARCHIVE_MAX_OFFSET = 100_000;

async function retentionDays(env: Env): Promise<number | null> {
  try {
    const rows = await queryAll<{ key: string; value: string }>(env.DB, "SELECT key, value FROM app_settings");
    const row = rows.find((r) => r.key === "system");
    // 缺行回默认；坏 JSON/结构非法/字段非法 → null（fail-closed 跳过自动清理，
    // 绝不按默认 60 天误删用户归档）。解释逻辑与 Settings 的 effective 元数据共用（src/lib/settings.ts）。
    return row ? effectiveArchiveRetentionDays(row.value) : DEFAULT_ARCHIVE_RETENTION_DAYS;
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
    const expired = await queryAll<Record<string, unknown>>(
      env.DB,
      `SELECT * FROM ${def.table} WHERE archived_at IS NOT NULL AND archived_at < ? ORDER BY archived_at ASC, id ASC LIMIT ?`,
      [cutoff, SELF_HEAL_LIMIT],
    );
    // 逐行条件删除：SELECT 与 DELETE 之间若被并发 restore，changes=0，不碰刚恢复对象的缓存。
    for (const row of expired) {
      const res = await executeSql(
        env.DB,
        `DELETE FROM ${def.table} WHERE id = ? AND archived_at IS NOT NULL AND archived_at < ?`,
        [row.id, cutoff],
      );
      if (res.changes !== 1) continue;
      purged += 1;
      await dropCache(env, name, row);
    }
  }
  return purged;
}

/** Restore publication failures are recovered by bounded D1/KV reconciliation. */
async function resync(env: Env, name: EntityName, row: Record<string, unknown>): Promise<void> {
  try {
    if (name === "offers") await syncOfferConfig(env.DOMAIN_CONFIG_CACHE, row, env.DB);
    else if (name === "networks") await syncNetworkOffers(env.DOMAIN_CONFIG_CACHE, env.DB, String(row.id));
    else if (name === "campaigns") {
      await syncCampaignConfig(env.DOMAIN_CONFIG_CACHE, row);
      // 归档 campaign 时删过 flow 快照，恢复必须重建，否则流量决策静默降级。
      await syncCampaignFlows(env.DOMAIN_CONFIG_CACHE, env.DB, String(row.id));
    } else if (name === "flows")
      await syncCampaignFlows(env.DOMAIN_CONFIG_CACHE, env.DB, row.campaign_id as string | null);
    else if (name === "landings") {
      await syncLandingConfig(env.DOMAIN_CONFIG_CACHE, row);
      // #209：归档/清空窗口内快照可能已丢该 landing 的运行时版本；恢复同样是内容
      // 变更，与编辑路径（syncOfferCache 的 landings 分支）同语义重发布引用 campaign。
      await syncLandingFlowVersions(env.DOMAIN_CONFIG_CACHE, env.DB, String(row.id), env);
    } else if (name === "sources") await syncSourceConfig(env.DOMAIN_CONFIG_CACHE, row);
  } catch {
    console.warn("[runtime] restore publication deferred", { entity: name, id: String(row.id) });
  }
}

/** Remove runtime references after deletion; the published-key sweep also reconciles orphaned snapshots. */
async function dropCache(env: Env, name: EntityName, row: Record<string, unknown>): Promise<void> {
  try {
    if (name === "offers") await removeOfferConfig(env.DOMAIN_CONFIG_CACHE, String(row.id));
    else if (name === "networks") await syncNetworkOffers(env.DOMAIN_CONFIG_CACHE, env.DB, String(row.id));
    else if (name === "campaigns") {
      // 永久删除同样留墓碑：删键会让点击侧 fail-open，已签发链接重新可跑。
      await tombstoneCampaignConfig(env.DOMAIN_CONFIG_CACHE, String(row.id));
      await removeCampaignFlows(env.DOMAIN_CONFIG_CACHE, env.DB, String(row.id));
    } else if (name === "flows")
      await syncCampaignFlows(env.DOMAIN_CONFIG_CACHE, env.DB, row.campaign_id as string | null);
    else if (name === "landings") {
      await removeLandingConfig(env.DOMAIN_CONFIG_CACHE, String(row.id));
      // #209：永久删除后悬空引用的 campaign 快照要去版本化（同归档语义）；
      // repair cron 的 flows kind 只修缺失键，陈旧内容没有别的收敛路径。
      await syncLandingFlowVersions(env.DOMAIN_CONFIG_CACHE, env.DB, String(row.id), env);
    } else if (name === "sources")
      await syncSourceConfig(env.DOMAIN_CONFIG_CACHE, { id: String(row.id), archived_at: "archived" });
  } catch {
    console.warn("[runtime] deletion publication deferred", { entity: name, id: String(row.id) });
  }
}

function parseEntity(raw: string | undefined): EntityName | null {
  if (!raw) return null;
  return (ENTITY_NAMES as string[]).includes(raw) ? (raw as EntityName) : null;
}

function parsePagination(rawLimit: string | undefined, rawOffset: string | undefined) {
  if (rawLimit === undefined && rawOffset === undefined) {
    return { ok: true as const, pagination: undefined };
  }
  const limit = rawLimit !== undefined ? Number(rawLimit) : ARCHIVE_DEFAULT_LIMIT;
  const offset = rawOffset !== undefined ? Number(rawOffset) : 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > ARCHIVE_MAX_LIMIT) {
    return { ok: false as const, error: `bad ?limit=, 1..${ARCHIVE_MAX_LIMIT}` };
  }
  if (!Number.isInteger(offset) || offset < 0 || offset > ARCHIVE_MAX_OFFSET) {
    return { ok: false as const, error: "bad ?offset=" };
  }
  return { ok: true as const, pagination: { limit, offset } };
}

async function readArchiveCounts(db: D1Database): Promise<Record<string, number>> {
  const entries = await Promise.all(
    ENTITY_NAMES.map(async (n) => {
      const cq = countArchived(getEntity(n)!);
      const row = await queryOne<{ n: number }>(db, cq.sql);
      return [n, Number(row?.n ?? 0)] as const;
    }),
  );
  return Object.fromEntries(entries);
}

async function selfHealArchivedCampaigns(env: Env): Promise<void> {
  // 自愈：归档时墓碑写入可能因 KV 故障失败，打开 Archive 时补写，避免点击侧 fail-open 永久放量。
  // 最新归档优先、单次最多 100 条；单条 KV 失败只跳过该条，不中断整批。
  try {
    const acRows = await queryAll<{ id: number | string }>(
      env.DB,
      "SELECT id FROM campaigns WHERE archived_at IS NOT NULL ORDER BY archived_at DESC, id DESC LIMIT ?",
      [SELF_HEAL_LIMIT],
    );
    for (const { id } of acRows) {
      // #60：INTEGER 自增 id，KV 键构造须回到字符串形态。
      const cid = String(id);
      try {
        const current = await readKvJson<{ state?: string }>(env.DOMAIN_CONFIG_CACHE, campaignConfigKey(cid));
        if (current?.state === "archived") continue;
        await tombstoneCampaignConfig(env.DOMAIN_CONFIG_CACHE, cid);
      } catch {
        /* 单条 KV 故障：继续处理其余行，下次打开再补 */
      }
    }
  } catch {
    /* D1 故障：下次打开再补 */
  }
}

archive.get("/retention-preview", async (c) => {
  c.header("Cache-Control", "no-store");
  const report = await auditRetentionDryRun(c.env.DB);
  return c.json({ ok: true, dryRun: true, ...report });
});

archive.get("/counts", async (c) => {
  c.header("Cache-Control", "no-store");
  const [days, counts] = await Promise.all([retentionDays(c.env), readArchiveCounts(c.env.DB)]);
  return c.json({ ok: true, retentionDays: days, counts });
});

archive.post("/purge-expired", async (c) => {
  c.header("Cache-Control", "no-store");
  const days = await retentionDays(c.env);
  let purged = 0;
  // null = System 设置读取/解析失败：跳过自动清理（fail-closed，避免误删）。
  if (days !== null) {
    purged = await purgeExpiredAll(c.env, days);
  }
  if (purged > 0) await bumpLiveConfigVersion(c.env, { caller: "archive", reason: "retention_purge" });
  await selfHealArchivedCampaigns(c.env);
  return c.json({ ok: true, retentionDays: days, purged });
});

archive.get("/", async (c) => {
  c.header("Cache-Control", "no-store");
  const name = parseEntity(c.req.query("entity") ?? "offers");
  if (!name) return c.json({ ok: false, status: 400, error: "unknown entity" }, 400);

  const parsedPage = parsePagination(c.req.query("limit"), c.req.query("offset"));
  if (!parsedPage.ok) return c.json({ ok: false, status: 400, error: parsedPage.error }, 400);

  const q = listArchived(getEntity(name)!, parsedPage.pagination);
  const [days, rows, counts] = await Promise.all([
    retentionDays(c.env),
    queryAll<Record<string, unknown>>(c.env.DB, q.sql, q.params),
    readArchiveCounts(c.env.DB),
  ]);
  return c.json({
    ok: true,
    entity: name,
    retentionDays: days,
    purged: 0,
    counts,
    total: counts[name] ?? 0,
    limit: parsedPage.pagination?.limit ?? null,
    offset: parsedPage.pagination?.offset ?? 0,
    // #60：INTEGER 自增 id 出 API 序列化为字符串。
    rows: serializeEntityRows(rows),
  });
});

archive.post("/:entity/:id/restore", async (c) => {
  c.header("Cache-Control", "no-store");
  const name = parseEntity(c.req.param("entity"));
  if (!name) return c.json({ ok: false, status: 400, error: "unknown entity" }, 400);
  const def = getEntity(name)!;

  const q = restoreEntity(def, c.req.param("id"));
  // Corrupt/imported drafts cannot become executable through Archive restore.
  const restoreSql =
    name === "flows" || name === "campaigns"
      ? q.sql.replace("SET archived_at", "SET state = 'inactive', archived_at")
      : q.sql;
  const res = await executeSql(c.env.DB, restoreSql, q.params);
  if (res.changes === 0) {
    return c.json({ ok: false, status: 404, error: "not found in archive" }, 404);
  }

  const row = await queryOne<Record<string, unknown>>(c.env.DB, `SELECT * FROM ${def.table} WHERE id = ?`, [
    c.req.param("id"),
  ]);
  // #60：先序列化再 resync——offer/campaign/landing 的 KV 写穿守卫要求 string id。
  const serialized = row ? serializeEntityRow(row) : null;
  if (serialized) await resync(c.env, name, serialized);
  if (ROUTING_ENTITIES.includes(name)) await bumpLiveConfigVersion(c.env, { caller: "archive", reason: "restore" });
  return c.json({ ok: true, restored: true, row: serialized });
});

archive.delete("/:entity/:id", async (c) => {
  c.header("Cache-Control", "no-store");
  const name = parseEntity(c.req.param("entity"));
  if (!name) return c.json({ ok: false, status: 400, error: "unknown entity" }, 400);
  const def = getEntity(name)!;

  const row = await queryOne<Record<string, unknown>>(
    c.env.DB,
    `SELECT * FROM ${def.table} WHERE id = ? AND archived_at IS NOT NULL`,
    [c.req.param("id")],
  );
  if (!row) return c.json({ ok: false, status: 404, error: "not found in archive" }, 404);

  const q = purgeEntity(def, c.req.param("id"));
  const res = await executeSql(c.env.DB, q.sql, q.params);
  if (res.changes === 0) {
    return c.json({ ok: false, status: 404, error: "not found in archive" }, 404);
  }
  // Only after the guarded purge committed: deleting the associations first would strip them from
  // a Flow that a concurrent restore made active again, leaving it unreachable on every reader.
  if (name === "flows") await executeSql(c.env.DB, "DELETE FROM campaign_flows WHERE flow_id = ?", [c.req.param("id")]);
  await dropCache(c.env, name, row);
  if (ROUTING_ENTITIES.includes(name)) await bumpLiveConfigVersion(c.env, { caller: "archive", reason: "delete" });
  const actor = adminClaimsOf(c)?.sub ?? "unknown";
  await writeAuditLogs(c, [
    {
      category: "maintenance",
      entityType: name,
      entityId: String(c.req.param("id")),
      action: "archive.delete",
      method: "DELETE",
      url: `/api/admin/archive/${name}/${c.req.param("id")}`,
      status: 200,
      metadata: JSON.stringify({
        actor,
        entityType: name,
        entityId: String(c.req.param("id")),
        name: typeof row.name === "string" ? row.name : undefined,
      }),
    },
  ]);
  return c.json({ ok: true, purged: true });
});

archive.delete("/", async (c) => {
  c.header("Cache-Control", "no-store");
  const purged: Record<string, number> = {};
  for (const name of ENTITY_NAMES) {
    const def = getEntity(name)!;
    const rows = await queryAll<Record<string, unknown>>(
      c.env.DB,
      `SELECT * FROM ${def.table} WHERE archived_at IS NOT NULL`,
    );
    purged[name] = 0;
    // 逐行条件删除：与并发 restore 竞争时只删仍处于归档态的行，且只对真正删掉的行清缓存。
    for (const row of rows) {
      const res = await executeSql(c.env.DB, `DELETE FROM ${def.table} WHERE id = ? AND archived_at IS NOT NULL`, [
        row.id,
      ]);
      if (res.changes !== 1) continue;
      if (name === "flows") await executeSql(c.env.DB, "DELETE FROM campaign_flows WHERE flow_id = ?", [row.id]);
      purged[name] += 1;
      // 归档时 KV 删除可能失败；清空前按行兜底，避免旧缓存继续接流量。
      await dropCache(c.env, name, row);
    }
  }
  const purgedTotal = Object.values(purged).reduce((sum, n) => sum + n, 0);
  if (purgedTotal > 0) await bumpLiveConfigVersion(c.env, { caller: "archive", reason: "clear" });
  const actor = adminClaimsOf(c)?.sub ?? "unknown";
  await writeAuditLogs(c, [
    {
      category: "maintenance",
      entityType: "archive",
      entityId: "all",
      action: "archive.clear",
      method: "DELETE",
      url: "/api/admin/archive",
      status: 200,
      metadata: JSON.stringify({
        actor,
        purgedTotal,
        purged,
      }),
    },
  ]);
  return c.json({ ok: true, purged });
});
