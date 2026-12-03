// routes/admin.ts —— 8 个对象的 REST CRUD（/api/admin/<entity>）。
// 统一守卫：src/app.ts 的 requireAdmin 已覆盖 /api/admin/*；本文件不再重复鉴权。
// 语义：GET 列表 / GET :id / POST 创建 / PUT :id 全量替换 / DELETE :id；
//       PATCH bulk-group 批量分配 Group（#23）。
import { Hono } from "hono";
import type { Context } from "hono";

import type { Env } from "../types";
import {
  ENTITIES,
  type EntityDef,
  type EntityName,
  archiveEntity,
  countEntityFiltered,
  getEntityById,
  insertEntity,
  listEntityPaged,
  monitoringTaskSchema,
  serializeEntityRow,
  serializeEntityRows,
  sortableColumns,
  updateEntity,
  workbenchEntityFilter,
  workbenchEntityPage,
  workbenchEntityRows,
} from "../lib/entities";
import { removeOfferConfig, syncOfferConfig, syncNetworkOffers } from "../lib/offer-config";
import { syncCampaignConfig, tombstoneCampaignConfig } from "../lib/campaign-config";
import { loadFlowDetail, removeCampaignFlows, syncCampaignFlows, syncLandingFlowVersions } from "../lib/flow-config";
import { writeFlow } from "../lib/flow-drafts";
import { listFlowCampaigns } from "../lib/campaign-flows";
import { readOfferCapacities, readOfferCapacity } from "../lib/offer-capacity";
import { readDomainCampaignCounts, readCampaignFlowCounts, readLandingOfferCounts } from "../lib/entities";
import { withFlowMembership } from "../lib/flow-visibility";
import { mayReadAdminObject } from "../lib/auth";
import { removeLandingConfig, syncLandingConfig } from "../lib/landing-config";
import { checkDomain, writeDomainCheck } from "../lib/domain-check";
import {
  attachDomain,
  createCloudflareClient,
  detachDomain,
  type CloudflareClient,
  createCloudflareSecurityReader,
} from "../lib/domain-orchestration";
import { loadDomainForCf } from "../lib/domain-orchestration";
import { invalidateHostPolicyCache } from "../lib/host-policy";
import { adminReadMode, adminReadSession } from "../lib/hot-path-session";
import { invalidateConfigForEntity } from "../lib/live-config-cache";
import { runMonitoringTask, type MonitoringTaskRow } from "../lib/monitoring";
import { syncSourceConfig } from "../lib/source-config";
import { guardTargetLifecycle, liveTargetReferences } from "../lib/target-lifecycle";
import { prepareCampaignActivation, prepareSourceCampaignRoutes } from "../lib/campaign-lifecycle";
import { independentLandingShapeError, independentLandingReferences } from "../lib/independent-activation";
import {
  prepareLandingRuntimeUpdate,
  prepareDeliveryDomainEdit,
  LandingDeliveryPublisherRequiredError,
} from "../lib/runtime-publication";
import { isLandingRedirectTemplate } from "../lib/click-response";
import {
  prepareIndependentTargetEdit,
  guardIndependentOfferLifecycle,
  independentOfferIsReferenced,
} from "../lib/independent-offer-targets";

import { sortWorkbenchIds, workbenchMetricSort } from "../lib/entity-metric-sort";
import { readWorkbenchIds, readWorkbenchMetrics, workbenchReadError, workbenchWindow } from "../lib/report-object";
import { generateNetworkPostbackKey } from "../lib/network-postback-key";
import { validateOfferImportRow, OFFER_IMPORT_MAX_ROWS } from "../lib/offer-import";

const DEFAULT_LIMIT = 100;
// #55/#539：UI 页大小选项含 250/500/1000；上限须与前端对齐，否则列表 400。
const MAX_LIMIT = 1000;
const MAX_ZIP_BYTES = 5 * 1024 * 1024; // F7 #20：KV 值上限 25 MiB，取 5 MiB 控制上传与后续读取成本。
/** #22：以 group_name 引用 Groups 的对象表（flows 无 Group 概念）。 */
const GROUP_REF_TABLES = ["campaigns", "offers", "landings", "domains", "sources", "networks"] as const;
/** #23：单次批量动作上限；D1 batch 每段 100 条，超出的 ID 由客户端分段调用。 */
const BULK_MAX_IDS = 500;
const BULK_BATCH_SIZE = 100;

interface ZipEnvelope {
  name: string;
  size: number;
  uploadedAt: string;
  data: string; // base64
}

function toBase64(bytes: Uint8Array): string {
  let out = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(out);
}

function isUniqueError(e: unknown): boolean {
  return /UNIQUE constraint failed/i.test(e instanceof Error ? e.message : String(e));
}

async function readObject(c: Context<{ Bindings: Env }>): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function validationError(c: Context<{ Bindings: Env }>, issues: { path: PropertyKey[]; message: string }[]) {
  return c.json(
    {
      ok: false,
      status: 400,
      error: "validation failed",
      issues: issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    },
    400,
  );
}

/** #538：批量端点公共的 IDs 校验（1..500，去重，与 bulk-group 同契约）。 */
function validateBulkIds(body: unknown): { ids: string[]; error?: { status: number; error: string } } {
  const rawIds = (body as { ids?: unknown } | null)?.ids;
  if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > BULK_MAX_IDS) {
    return { ids: [], error: { status: 400, error: `ids must be an array of 1..${BULK_MAX_IDS} strings` } };
  }
  if (!rawIds.every((id) => typeof id === "string" && id.length > 0 && id.length <= 128)) {
    return { ids: [], error: { status: 400, error: "ids must be non-empty strings (max 128 chars)" } };
  }
  return { ids: [...new Set(rawIds as string[])] };
}

/** #538：对象能力矩阵——哪些对象暴露批量 Clone / Delete / Enable-Disable（Keitaro 双端矩阵）。 */
const BULK_CLONE_ENTITIES: ReadonlySet<EntityName> = new Set(["campaigns", "offers", "landings", "sources"]);
const BULK_DELETE_ENTITIES: ReadonlySet<EntityName> = new Set([
  "campaigns",
  "offers",
  "landings",
  "sources",
  "domains",
]);

/** Publish after D1 commit; periodic D1 reconciliation repairs failures without relying on a KV dirty write. */
async function syncOfferCache(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  row: Record<string, unknown> | null | undefined,
): Promise<void> {
  if (!row) return;
  try {
    if (name === "offers") await syncOfferConfig(c.env.DOMAIN_CONFIG_CACHE, row, c.env.DB);
    else if (name === "networks") await syncNetworkOffers(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, String(row.id));
    else if (name === "campaigns") await syncCampaignConfig(c.env.DOMAIN_CONFIG_CACHE, row);
    else if (name === "flows")
      await syncCampaignFlows(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, row.campaign_id as string | null, c.env);
    else if (name === "landings") {
      await syncLandingFlowVersions(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, String(row.id), c.env);
      await syncLandingConfig(c.env.DOMAIN_CONFIG_CACHE, row);
    } else if (name === "sources") await syncSourceConfig(c.env.DOMAIN_CONFIG_CACHE, row);
  } catch {
    console.warn("[runtime] snapshot publication deferred", { entity: name, id: String(row.id) });
  }
}

async function targetLifecycleConflict(c: Context<{ Bindings: Env }>, name: "offers" | "landings", id: string) {
  const query = liveTargetReferences(name, id);
  const references = (
    await c.env.DB.prepare(query.sql)
      .bind(...query.params)
      .all<{ campaignId: string; flowId: string }>()
  ).results;
  if (!references.length) return null;
  return c.json(
    {
      ok: false,
      status: 409,
      error: `${name === "offers" ? "Offer" : "Landing"} ${id} is used by active delivery. Replace its target or stop the listed Flow/Campaign before disabling or archiving it.`,
      references,
    },
    409,
  );
}

/**
 * #538：单行创建与批量复制共用同一写入管线（校验+守卫+插入+发布+主动失效）。
 * 返回与 POST /api/admin/:name 等价的 Response；status >= 400 表示该对象失败。
 */
async function createEntityObject(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  body: Record<string, unknown>,
): Promise<Response> {
  if (name === "flows") return writeFlow(c, body);
  const def: EntityDef = ENTITIES[name];
  const parsed = def.schema.safeParse(body);
  if (!parsed.success) return validationError(c, parsed.error.issues);
  if (
    name === "landings" &&
    parsed.data.type === "redirect" &&
    [new URL(c.req.url).origin, ...(c.env.TRACKER_ORIGIN ? [new URL(c.env.TRACKER_ORIGIN).origin] : [])].some(
      (origin) => !isLandingRedirectTemplate(String(parsed.data.url), origin),
    )
  )
    return c.json({ ok: false, status: 400, error: "Landing Redirect URL must be external to the tracker" }, 400);
  const activation =
    name === "campaigns" && parsed.data.state === "active"
      ? await prepareCampaignActivation(
          c.env.DB,
          parsed.data,
          c.req.url,
          undefined,
          undefined,
          c.env.TRACKER_ORIGIN,
          c.env,
        )
      : null;
  if (activation && "error" in activation) return c.json({ ok: false, status: 400, error: activation.error }, 400);
  const baseQuery = insertEntity(def, undefined, parsed.data);
  const q = activation ? activation.guard(baseQuery) : baseQuery;
  let newId: number;
  try {
    const result = await c.env.DB.prepare(q.sql)
      .bind(...q.params)
      .run();
    if (Number(result.meta?.changes ?? 0) === 0)
      return c.json({ ok: false, status: 409, error: "Campaign targets changed; reload before saving" }, 409);
    newId = Number(result.meta?.last_row_id ?? 0);
  } catch (e) {
    if (isUniqueError(e)) return c.json({ ok: false, status: 409, error: "unique constraint violated" }, 409);
    throw e;
  }
  const g = getEntityById(def, String(newId));
  const row = await c.env.DB.prepare(g.sql)
    .bind(...g.params)
    .first();
  const serialized = row ? serializeEntityRow(row as Record<string, unknown>) : null;
  await syncOfferCache(c, name, serialized);
  // #379 P1 版本化主动失效：影响路由配置的实体写成功后 bump 全局版本，旧 key 靠 TTL 过期。
  // （flow 走 writeFlow 早退，不在本泛型分支，已在 flow-drafts 内 bump。）
  if (name === "campaigns" || name === "offers" || name === "landings" || name === "networks")
    await invalidateConfigForEntity(c.env, name, String(newId));
  // #147 主动失效：域创建后清掉其 Host 策略缓存（否则最长 60s 用旧策略）。
  if (name === "domains" && serialized?.hostname) await invalidateHostPolicyCache(c.env, String(serialized.hostname));
  return c.json({ ok: true, row: serialized }, 201);
}

/**
 * 单行更新管线（守卫+激活+发布+主动失效），语义与 PUT /api/admin/:name/:id 完全一致。
 * 从 PUT 路由内联逻辑提取，供导入等内部批量写复用；status >= 400 表示该对象失败。
 */
async function updateEntityObject(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  id: string,
  body: Record<string, unknown>,
): Promise<Response> {
  if (name === "flows") return writeFlow(c, body, id);
  const def: EntityDef = ENTITIES[name];
  const parsed = def.schema.safeParse(body);
  if (!parsed.success) return validationError(c, parsed.error.issues);
  if (
    name === "landings" &&
    parsed.data.type === "redirect" &&
    [new URL(c.req.url).origin, ...(c.env.TRACKER_ORIGIN ? [new URL(c.env.TRACKER_ORIGIN).origin] : [])].some(
      (origin) => !isLandingRedirectTemplate(String(parsed.data.url), origin),
    )
  )
    return c.json({ ok: false, status: 400, error: "Landing Redirect URL must be external to the tracker" }, 400);

  // #22：Group 改名与对象引用级联放在同一 batch（事务），避免改名成功、引用悬空。
  if (name === "groups") {
    const prev = await c.env.DB.prepare("SELECT name FROM groups WHERE id = ? AND archived_at IS NULL")
      .bind(id)
      .first<{ name: string }>();
    if (!prev) return c.json({ ok: false, status: 404, error: "not found" }, 404);
    const q = updateEntity(def, id, parsed.data);
    const nextName = String(parsed.data.name);
    const stmts = [c.env.DB.prepare(q.sql).bind(...q.params)];
    if (nextName !== prev.name) {
      for (const t of GROUP_REF_TABLES) {
        stmts.push(c.env.DB.prepare(`UPDATE ${t} SET group_name = ? WHERE group_name = ?`).bind(nextName, prev.name));
      }
    }
    let results;
    try {
      results = await c.env.DB.batch(stmts);
    } catch (e) {
      if (isUniqueError(e)) return c.json({ ok: false, status: 409, error: "unique constraint violated" }, 409);
      throw e;
    }
    if (Number(results[0]?.meta?.changes ?? 0) === 0) {
      return c.json({ ok: false, status: 404, error: "not found" }, 404);
    }
    const g = getEntityById(def, id);
    const row = await c.env.DB.prepare(g.sql)
      .bind(...g.params)
      .first();
    return c.json({ ok: true, row: serializeEntityRow(row as Record<string, unknown>) });
  }
  const baseQuery = updateEntity(def, id, parsed.data);
  const before =
    name === "campaigns"
      ? await c.env.DB.prepare("SELECT * FROM campaigns WHERE id=? AND archived_at IS NULL")
          .bind(id)
          .first<Record<string, unknown>>()
      : null;
  // #147 主动失效：域更新/改名需旧 hostname（改名场景旧键与新键都删）。
  let domainOldHost: string | null = null;
  if (name === "domains") {
    try {
      const drow = await c.env.DB.prepare("SELECT hostname FROM domains WHERE id=? AND archived_at IS NULL")
        .bind(id)
        .first<{ hostname: string }>();
      domainOldHost = drow?.hostname ?? null;
    } catch {
      domainOldHost = null;
    }
  }
  if (name === "campaigns" && !before) return c.json({ ok: false, status: 404, error: "not found" }, 404);
  const invalidLandingContent =
    name === "landings" &&
    independentLandingShapeError(parsed.data.type, parsed.data.html, parsed.data.url, parsed.data.redirect_type);
  if (invalidLandingContent && parsed.data.state === "active") {
    const dependent = await c.env.DB.prepare(`${independentLandingReferences} LIMIT 1`).bind(id).first();
    if (dependent) {
      const error = independentLandingShapeError(
        parsed.data.type,
        parsed.data.html,
        parsed.data.url,
        parsed.data.redirect_type,
      );
      if (error) return c.json({ ok: false, status: 400, error }, 400);
    }
  }
  const routingChanged =
    before &&
    ["state", "default_offer_id", "flow_rotation", "bind_visitors", "domain_id"].some(
      (key) => (before[key] ?? null) !== (parsed.data[key] ?? null),
    );
  const activation =
    name === "campaigns" && parsed.data.state === "active" && routingChanged
      ? await prepareCampaignActivation(c.env.DB, parsed.data, c.req.url, id, undefined, c.env.TRACKER_ORIGIN, c.env)
      : null;
  if (activation && "error" in activation) return c.json({ ok: false, status: 400, error: activation.error }, 400);
  const independentTarget =
    name === "domains" || (name === "offers" && parsed.data.status === "active")
      ? await prepareIndependentTargetEdit(c.env.DB, name, id, parsed.data, c.req.url, c.env.TRACKER_ORIGIN)
      : null;
  if (independentTarget && "error" in independentTarget)
    return c.json({ ok: false, status: 400, error: independentTarget.error }, 400);
  const landingDomainGuard =
    name === "domains"
      ? await prepareDeliveryDomainEdit(c.env.DB, id, parsed.data, {
          requestUrl: c.req.url,
          trackerOrigin: c.env.TRACKER_ORIGIN,
          LANDING_DELIVERY_PUBLISHER: c.env.LANDING_DELIVERY_PUBLISHER,
        })
      : null;
  if (landingDomainGuard && "error" in landingDomainGuard)
    return c.json({ ok: false, status: 400, error: landingDomainGuard.error }, 400);
  const guardedTarget =
    (name === "offers" && parsed.data.status !== "active") || (name === "landings" && parsed.data.state !== "active");
  const directlyGuardedQuery = guardedTarget
    ? guardTargetLifecycle(baseQuery, name as "offers" | "landings", id, true)
    : baseQuery;
  const lifecycleQuery =
    name === "offers" && guardedTarget
      ? guardIndependentOfferLifecycle(directlyGuardedQuery, id)
      : directlyGuardedQuery;
  const contentQuery = invalidLandingContent
    ? {
        sql: `${lifecycleQuery.sql} AND NOT EXISTS (${independentLandingReferences})`,
        params: [...lifecycleQuery.params, id],
      }
    : lifecycleQuery;
  const preparedLanding =
    name === "landings" && parsed.data.state === "active"
      ? await prepareLandingRuntimeUpdate(c.env.DB, id, parsed.data, {
          requestUrl: c.req.url,
          trackerOrigin: c.env.TRACKER_ORIGIN,
          LANDING_DELIVERY_PUBLISHER: c.env.LANDING_DELIVERY_PUBLISHER,
        })
      : null;
  const runtimeQuery = preparedLanding
    ? {
        sql: `${contentQuery.sql} AND ${preparedLanding.sql}`,
        params: [...contentQuery.params, ...preparedLanding.params],
      }
    : contentQuery;
  const domainQuery = landingDomainGuard
    ? {
        sql: `${runtimeQuery.sql} AND ${landingDomainGuard.sql}`,
        params: [...runtimeQuery.params, ...landingDomainGuard.params],
      }
    : runtimeQuery;
  const targetQuery = independentTarget ? independentTarget.guard(domainQuery) : domainQuery;
  const activatedQuery = activation ? activation.guard(targetQuery) : targetQuery;
  const q = before
    ? {
        sql: `${activatedQuery.sql} AND state IS ? AND default_offer_id IS ? AND flow_rotation IS ? AND bind_visitors IS ? AND domain_id IS ?`,
        params: [
          ...activatedQuery.params,
          before.state,
          before.default_offer_id,
          before.flow_rotation,
          before.bind_visitors,
          before.domain_id,
        ],
      }
    : activatedQuery;
  let changes: number;
  try {
    const result = await c.env.DB.prepare(q.sql)
      .bind(...q.params)
      .run();
    changes = Number(result.meta?.changes ?? 0);
  } catch (e) {
    if (isUniqueError(e)) return c.json({ ok: false, status: 409, error: "unique constraint violated" }, 409);
    throw e;
  }
  if (!changes) {
    if (independentTarget) {
      const existing = await c.env.DB.prepare(`SELECT id FROM ${def.table} WHERE id=? AND archived_at IS NULL`)
        .bind(id)
        .first();
      return existing
        ? c.json(
            {
              ok: false,
              status: 409,
              error: "Offer URL, Campaign domain or dependent independent Flow changed; reload before saving",
            },
            409,
          )
        : c.json({ ok: false, status: 404, error: "not found" }, 404);
    }
    if (preparedLanding)
      return c.json({ ok: false, status: 409, error: "Landing or dependent Flow changed; reload before saving" }, 409);
    if (invalidLandingContent) {
      const conflict = await targetLifecycleConflict(c, "landings", id);
      if (conflict) return conflict;
    }
    if (before)
      return c.json({ ok: false, status: 409, error: "Campaign or targets changed; reload before saving" }, 409);
    if (guardedTarget) {
      const conflict = await targetLifecycleConflict(c, name as "offers" | "landings", id);
      if (conflict) return conflict;
      if (name === "offers" && (await independentOfferIsReferenced(c.env.DB, id)))
        return c.json(
          { ok: false, status: 409, error: "Offer is required by an active independent Flow capacity alternative" },
          409,
        );
    }
    return c.json({ ok: false, status: 404, error: "not found" }, 404);
  }
  const g = getEntityById(def, id);
  const row = await c.env.DB.prepare(g.sql)
    .bind(...g.params)
    .first();
  const serialized = row ? serializeEntityRow(row as Record<string, unknown>) : null;
  await syncOfferCache(c, name, serialized);
  // #379 P1 版本化主动失效：路由相关实体更新后 bump 全局版本（flow 走 writeFlow 早退，内已 bump）。
  if (name === "campaigns" || name === "offers" || name === "landings" || name === "networks")
    await invalidateConfigForEntity(c.env, name, id);
  // #147 主动失效：域更新后清旧键（改名）+新键；写库成功后才执行，失败不回滚。
  if (name === "domains" && serialized?.hostname) {
    const next = String(serialized.hostname);
    await invalidateHostPolicyCache(c.env, next);
    if (domainOldHost && domainOldHost !== next) await invalidateHostPolicyCache(c.env, domainOldHost);
  }
  return c.json({ ok: true, row: serialized });
}

/**
 * #538：单行归档（DELETE = 软删除）与批量删除共用同一管线（守卫+归档+发布+主动失效）。
 * 返回与 DELETE /api/admin/:name/:id 等价的 Response；status >= 400 表示该对象失败。
 */
async function archiveEntityObject(c: Context<{ Bindings: Env }>, name: EntityName, id: string): Promise<Response> {
  const def: EntityDef = ENTITIES[name];
  // #22：仍被对象引用的 Group 不允许归档，返回各表引用计数供 UI 提示。
  if (name === "groups") {
    const g = await c.env.DB.prepare("SELECT name FROM groups WHERE id = ? AND archived_at IS NULL")
      .bind(id)
      .first<{ name: string }>();
    if (!g) return c.json({ ok: false, status: 404, error: "not found" }, 404);
    const references: Record<string, number> = {};
    let used = 0;
    for (const t of GROUP_REF_TABLES) {
      const row = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE group_name = ?`)
        .bind(g.name)
        .first<{ n: number }>();
      const n = Number(row?.n ?? 0);
      if (n > 0) {
        references[t] = n;
        used += n;
      }
    }
    if (used > 0) {
      return c.json({ ok: false, status: 409, error: "group is in use", references }, 409);
    }
  }
  // F7 #7：DELETE = 归档（软删除），永久删除走 /api/admin/archive/*。
  // flow 归档前先取 campaign_id，归档后才能重建快照。
  let flowCampaign: string | null = null;
  let flowBefore: Record<string, unknown> | null = null;
  if (name === "flows") {
    flowBefore = await loadFlowDetail(c.env.DB, id);
    flowCampaign = (flowBefore?.campaign_id as string | null) ?? null;
    const referencedBy = await listFlowCampaigns(c.env.DB, id);
    if (referencedBy.length > 0)
      return c.json(
        {
          ok: false,
          status: 409,
          error: "Flow is referenced by Campaigns; detach it before archiving",
          referencedBy,
        },
        409,
      );
  }
  // #147 主动失效：归档域需 hostname（归档后查不到，先读）。
  let domainHostname: string | null = null;
  if (name === "domains") {
    try {
      const drow = await c.env.DB.prepare("SELECT hostname FROM domains WHERE id=?")
        .bind(id)
        .first<{ hostname: string }>();
      domainHostname = drow?.hostname ?? null;
    } catch {
      domainHostname = null;
    }
  }
  const sourceRoutes =
    flowBefore && flowCampaign
      ? await prepareSourceCampaignRoutes(c.env.DB, flowBefore, c.req.url, undefined, c.env.TRACKER_ORIGIN, c.env)
      : null;
  if (sourceRoutes && "error" in sourceRoutes)
    return c.json({ ok: false, status: 409, error: sourceRoutes.error }, 409);
  const baseQuery = archiveEntity(def, id);
  const guardedTarget = name === "offers" || name === "landings";
  const directTargetQuery = guardedTarget ? guardTargetLifecycle(baseQuery, name, id) : baseQuery;
  const targetQuery = name === "offers" ? guardIndependentOfferLifecycle(directTargetQuery, id) : directTargetQuery;
  const archiveQuery =
    name === "flows"
      ? {
          sql: `${targetQuery.sql} AND NOT EXISTS (
            SELECT 1 FROM campaign_flows cf
            JOIN campaigns c ON CAST(c.id AS TEXT) = cf.campaign_id AND c.archived_at IS NULL
            WHERE cf.flow_id = ?
          )`,
          params: [...targetQuery.params, id],
        }
      : targetQuery;
  const q = sourceRoutes ? sourceRoutes.guard(archiveQuery) : archiveQuery;
  const res = await c.env.DB.prepare(q.sql)
    .bind(...q.params)
    .run();
  if (Number(res.meta?.changes ?? 0) === 0) {
    if (name === "flows") {
      const referencedBy = await listFlowCampaigns(c.env.DB, id);
      if (referencedBy.length > 0)
        return c.json(
          {
            ok: false,
            status: 409,
            error: "Flow is referenced by Campaigns; detach it before archiving",
            referencedBy,
          },
          409,
        );
    }
    if (sourceRoutes)
      return c.json(
        {
          ok: false,
          status: 409,
          error: `Campaign ${flowCampaign} routing changed; reload before removing its Flow, configure a fallback Offer or deactivate the Campaign first`,
        },
        409,
      );
    if (name === "flows" && (await loadFlowDetail(c.env.DB, id)))
      return c.json({ ok: false, status: 409, error: "Flow associations changed; reload before archiving" }, 409);
    if (guardedTarget) {
      const conflict = await targetLifecycleConflict(c, name, id);
      if (conflict) return conflict;
      if (name === "offers" && (await independentOfferIsReferenced(c.env.DB, id)))
        return c.json(
          { ok: false, status: 409, error: "Offer is required by an active independent Flow capacity alternative" },
          409,
        );
    }
    return c.json({ ok: false, status: 404, error: "not found" }, 404);
  }
  if (name === "offers") {
    try {
      await removeOfferConfig(c.env.DOMAIN_CONFIG_CACHE, id);
    } catch {
      console.warn("[runtime] archive publication deferred", { entity: name, id });
    }
  } else if (name === "campaigns") {
    try {
      // 墓碑而非删键：点击侧对缺失键 fail-open，直接删会让已签发链接继续跑。
      await tombstoneCampaignConfig(c.env.DOMAIN_CONFIG_CACHE, id);
      await removeCampaignFlows(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, id);
    } catch {
      console.warn("[runtime] archive publication deferred", { entity: name, id });
    }
  } else if (name === "flows") {
    try {
      await syncCampaignFlows(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, flowCampaign, c.env);
    } catch {
      console.warn("[runtime] archive publication deferred", { entity: name, id });
    }
  } else if (name === "landings") {
    try {
      await removeLandingConfig(c.env.DOMAIN_CONFIG_CACHE, id);
      // #209：归档对引用 campaign 是内容变更（landing 退出快照的 landing 集与运行时
      // 版本），必须与编辑路径（syncOfferCache 的 landings 分支）同语义重发布。
      // guard 只拦活跃引用；inactive 引用的 campaign 也需要拿到去版本化的新快照，
      // 否则陈旧快照无收敛兜底（repair cron 的 flows kind 只修缺失键）。
      await syncLandingFlowVersions(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, id, c.env);
    } catch {
      console.warn("[runtime] archive publication deferred", { entity: name, id });
    }
  } else if (name === "sources" || name === "networks") {
    await syncOfferCache(c, name, { id, archived_at: new Date().toISOString() });
  }
  // #379 P1 版本化主动失效：路由相关实体归档后 bump 全局版本。
  if (name === "campaigns" || name === "flows" || name === "offers" || name === "landings" || name === "networks")
    await invalidateConfigForEntity(c.env, name, id);
  // #147 主动失效：归档域后清其 Host 策略缓存。
  if (name === "domains" && domainHostname) await invalidateHostPolicyCache(c.env, domainHostname);
  return c.json({ ok: true, archived: true });
}

export function entityRoutes(name: EntityName): Hono<{ Bindings: Env }> {
  const def: EntityDef = ENTITIES[name];
  const r = new Hono<{ Bindings: Env }>();
  r.onError((error, c) => {
    if (error instanceof LandingDeliveryPublisherRequiredError)
      return c.json({ ok: false, status: 409, code: error.code, error: error.message }, 409);
    throw error;
  });

  r.get("/", async (c) => {
    const includeCapacity = c.req.query("include_capacity");
    if (includeCapacity !== undefined && (name !== "offers" || !["0", "1"].includes(includeCapacity)))
      return c.json({ ok: false, status: 400, error: "bad ?include_capacity=, 0|1 (Offers only)" }, 400);
    // #486：仅 Campaigns 工作台实际显示 Flows 列时才携带；投影读取另受 Flows 读取权限复核。
    const rawIncludeFlowCounts = c.req.query("include_flow_counts");
    if (rawIncludeFlowCounts !== undefined && (name !== "campaigns" || !["0", "1"].includes(rawIncludeFlowCounts)))
      return c.json({ ok: false, status: 400, error: "bad ?include_flow_counts=, 0|1 (Campaigns only)" }, 400);
    const includeFlowCounts = rawIncludeFlowCounts === "1";
    // 写后新鲜读：fresh=1 强制主库，避免副本延迟看不到自己的写入。
    const rawFresh = c.req.query("fresh");
    if (rawFresh !== undefined && !["0", "1"].includes(rawFresh))
      return c.json({ ok: false, status: 400, error: "bad ?fresh=, 0|1" }, 400);
    const fresh = rawFresh === "1";
    const rawLimit = c.req.query("limit");
    const rawOffset = c.req.query("offset");
    const limit = rawLimit ? Number(rawLimit) : DEFAULT_LIMIT;
    const offset = rawOffset ? Number(rawOffset) : 0;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      return c.json({ ok: false, status: 400, error: `bad ?limit=, 1..${MAX_LIMIT}` }, 400);
    }
    if (!Number.isInteger(offset) || offset < 0 || offset > 100_000) {
      return c.json({ ok: false, status: 400, error: "bad ?offset=" }, 400);
    }
    // #24：白名单排序 + 搜索/状态过滤；未知列/方向直接 400，不拼接任意标识符。
    const sort = c.req.query("sort") || "created_at";
    const workbenchName = name === "sources" || name === "networks" ? name : undefined;
    const metricSort = workbenchName ? workbenchMetricSort(workbenchName, sort) : undefined;
    if (!metricSort && !sortableColumns(def).includes(sort)) {
      return c.json({ ok: false, status: 400, error: `bad ?sort=, allowed: ${sortableColumns(def).join(",")}` }, 400);
    }
    const rawOrder = (c.req.query("order") || "desc").toLowerCase();
    if (rawOrder !== "asc" && rawOrder !== "desc") {
      return c.json({ ok: false, status: 400, error: "bad ?order=, asc|desc" }, 400);
    }
    // #540：With clicks——Sources 在所选统计窗口内服务端选出 clicks > 0 的对象（与生命周期状态取交集，
    // 与 Clicks 指标列同源：workbench AE 读取）。Campaigns 的不同数据路径保留在原票范围外。
    const withClicks = name === "sources" && c.req.query("clicks") === "1";
    const listFilters = workbenchEntityFilter((key) => c.req.query(key));
    const source = (c.req.query("source") ?? "").trim().slice(0, 128) || undefined;
    const network = (c.req.query("network") ?? "").trim().slice(0, 128) || undefined;
    const campaignId = c.req.query("campaign_id");
    if (
      campaignId !== undefined &&
      (!def.fields.includes("campaign_id") || !campaignId.trim() || campaignId.length > 128)
    ) {
      return c.json({ ok: false, status: 400, error: "bad ?campaign_id=" }, 400);
    }
    const rawFavourite = c.req.query("favourite");
    if (rawFavourite !== undefined && (name !== "flows" || !["0", "1"].includes(rawFavourite)))
      return c.json({ ok: false, status: 400, error: "bad ?favourite=, 0|1 (Flows only)" }, 400);
    const favourite = rawFavourite === undefined ? undefined : rawFavourite === "1";
    const filter = { ...listFilters, source, network, campaignId, favourite };
    // Use the same D1 session for membership, metrics and the current page.
    const db = fresh ? c.env.DB : adminReadSession(c.env.DB, adminReadMode(c.env.ADMIN_READ_MODE));
    let listRows: Record<string, unknown>[];
    let total: number;
    if (workbenchName && (metricSort || withClicks)) {
      // #540：With clicks 必须带统计窗口（否则无法判定 clicks > 0）。
      const window = workbenchWindow(c.req.query("since_iso"), c.req.query("until_iso"));
      if (!window) return c.json({ ok: false, status: 400, error: "invalid workbench date range" }, 400);
      try {
        const allIds = await readWorkbenchIds(db, workbenchName, filter);
        const dimension = workbenchName === "sources" ? "sourceId" : "networkId";
        const needMetrics = metricSort || withClicks;
        const allMetrics =
          needMetrics && allIds.length > 0
            ? await readWorkbenchMetrics(c.env, db, workbenchName, allIds, window, fresh)
            : [];
        const ids = withClicks
          ? allIds.filter((id) =>
              allMetrics.some(
                (metric) =>
                  String((metric as Record<string, unknown>)[dimension]) === id &&
                  Number((metric as Record<string, unknown>)["clicks"] ?? 0) > 0,
              ),
            )
          : allIds;
        total = ids.length;
        let pageIds: string[] = [];
        if (offset < total) {
          if (metricSort) {
            pageIds = sortWorkbenchIds(ids, allMetrics, dimension, metricSort, rawOrder).slice(offset, offset + limit);
          } else {
            // #540：普通排序下按匹配集在 SQL 内排序分页（与列表排序白名单一致），行序由查询本身保证。
            const page = workbenchEntityPage(workbenchName, filter, ids, sort, rawOrder, limit, offset);
            const { results } = await db
              .prepare(page.sql)
              .bind(...page.params)
              .all<Record<string, unknown>>();
            listRows = (results ?? []) as Record<string, unknown>[];
            return c.json({
              ok: true,
              limit,
              offset,
              total,
              rows: serializeEntityRows(listRows),
            });
          }
        }
        if (!pageIds.length) {
          listRows = [];
        } else {
          const page = workbenchEntityRows(workbenchName, filter, pageIds);
          const { results } = await db
            .prepare(page.sql)
            .bind(...page.params)
            .all<Record<string, unknown>>();
          const byId = new Map(results.map((row) => [String(row.id), row]));
          listRows = pageIds.flatMap((id) => {
            const row = byId.get(id);
            return row ? [row] : [];
          });
        }
      } catch (error) {
        return c.json({ ok: false, status: 502, error: workbenchReadError(error) }, 502);
      }
    } else {
      const q = listEntityPaged(def, limit, offset, filter, sort, rawOrder);
      const cq = countEntityFiltered(def, filter);
      // List and COUNT share one D1 batch for database column sorts.
      const [listResult, countResult] = await db.batch([
        db.prepare(q.sql).bind(...q.params),
        db.prepare(cq.sql).bind(...cq.params),
      ]);
      listRows = (listResult.results ?? []) as Record<string, unknown>[];
      total = Number((countResult.results?.[0] as { n?: number } | undefined)?.n ?? 0);
    }
    const rows = serializeEntityRows(listRows).map((row) => (name === "flows" ? withFlowMembership(row) : row));
    let capacities: Awaited<ReturnType<typeof readOfferCapacities>> | undefined;
    if (includeCapacity === "1") {
      try {
        capacities = await readOfferCapacities(c.env.DB, rows);
      } catch {
        /* Usage failure stays distinct from an available zero. */
      }
    }
    const payloadRows: Array<Record<string, unknown>> =
      includeCapacity === "1"
        ? rows.map((row) => ({
            ...row,
            capacity: capacities?.has(String(row.id))
              ? { status: "available", value: capacities.get(String(row.id)) }
              : { status: "unavailable" },
          }))
        : rows;
    if (name === "landings" && payloadRows.length > 0) {
      try {
        const counts = await readLandingOfferCounts(c.env.DB, rows);
        for (const row of payloadRows) {
          // #620：计数成功才写数字（含真实 0）；旧客户端继续读 offer_count 或省略字段。
          row["offer_count"] = counts.get(String(row["id"])) ?? 0;
        }
      } catch {
        // #620：关联查询失败≠真实 0——省略数字字段并显式标记，前端据此显示“不可用”而非误导性的 0。
        for (const row of payloadRows) row["offer_count_status"] = "unavailable";
      }
    }
    if (name === "domains" && payloadRows.length > 0) {
      try {
        const counts = await readDomainCampaignCounts(c.env.DB, rows);
        for (const row of payloadRows) {
          // #620：计数成功才写数字（含真实 0）；旧客户端继续读 campaigns_count 或省略字段。
          row["campaigns_count"] = counts.get(String(row["id"]).trim()) ?? 0;
        }
      } catch {
        // #620：关联查询失败≠真实 0——省略数字字段并显式标记，前端据此显示“不可用”而非误导性的 0。
        for (const row of payloadRows) row["campaigns_count_status"] = "unavailable";
      }
    }
    if (name === "groups" && payloadRows.length > 0) {
      // #552：Groups 列表随行下发占用计数（总占用 + 按对象类型分解，与对象实际引用一致）。
      // 计数成功才写数字（含真实 0）；查询失败显式标 unavailable，前端以「—」呈现而非误导性 0。
      try {
        const byEntity: Record<string, Map<string, number>> = {};
        const statements = GROUP_REF_TABLES.map((table) =>
          c.env.DB.prepare(
            `SELECT group_name, COUNT(*) AS n FROM ${table} WHERE archived_at IS NULL GROUP BY group_name`,
          ),
        );
        const results = await c.env.DB.batch(statements);
        GROUP_REF_TABLES.forEach((table, index) => {
          const map = new Map<string, number>();
          for (const row of (results[index]?.results ?? []) as Record<string, unknown>[]) {
            if (row.group_name != null) map.set(String(row.group_name), Number(row.n ?? 0));
          }
          byEntity[table] = map;
        });
        for (const row of payloadRows) {
          const groupName = String(row["name"] ?? "");
          let total = 0;
          const counts: Record<string, number> = {};
          for (const table of GROUP_REF_TABLES) {
            const n = byEntity[table].get(groupName) ?? 0;
            counts[table] = n;
            total += n;
          }
          row["occupancy"] = { total, byEntity: counts };
        }
      } catch {
        for (const row of payloadRows) row["occupancy_status"] = "unavailable";
      }
    }
    if (name === "campaigns" && payloadRows.length > 0 && includeFlowCounts) {
      // #486：投影随 Campaigns 列表返回前复核 Flows 读取权——未授权不得触发计数 DB 读取或得到数值。
      // 状态三态可区分：正常给出数字（含真实 0）；查询失败 unavailable；无权限 denied（不写数字）。
      if (!mayReadAdminObject(c, "flows")) {
        for (const row of payloadRows) row["flow_count_status"] = "denied";
      } else {
        try {
          const counts = await readCampaignFlowCounts(db, rows);
          // #620 同语义：计数成功才写数字（含真实 0）；读取器缺某页行/非法值时不对该行补 0，
          // 而是标 unavailable——成功返回值里没有该行 = 未知，与真实 0 可区分。
          for (const row of payloadRows) {
            const value = counts.get(String(row["id"]).trim());
            if (value === undefined) row["flow_count_status"] = "unavailable";
            else row["flow_count"] = value;
          }
        } catch {
          // 关联查询失败≠真实 0（也非无权限）——省略数字字段并显式标记，前端据此显示“不可用”而非误导性的 0。
          for (const row of payloadRows) row["flow_count_status"] = "unavailable";
        }
      }
    }
    return c.json({
      ok: true,
      limit,
      offset,
      total,
      // #60：INTEGER 自增 id 出 API 统一序列化为字符串（前端 EntityRow.id: string 契约）。
      rows: payloadRows,
    });
  });

  // #23：批量把选中的对象归到同一个 Group（或传 group=null 清空归属）。
  // 逐批 UPDATE，返回成功/失败计数；不存在或已归档的 ID 记入 failed，不整体回滚。
  r.patch("/bulk-group", async (c) => {
    if (!def.fields.includes("group_name")) {
      return c.json({ ok: false, status: 400, error: `${name} does not support groups` }, 400);
    }
    const body = await readObject(c);
    const rawIds = body?.ids;
    if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > BULK_MAX_IDS) {
      return c.json({ ok: false, status: 400, error: `ids must be an array of 1..${BULK_MAX_IDS} strings` }, 400);
    }
    if (!rawIds.every((id) => typeof id === "string" && id.length > 0 && id.length <= 128)) {
      return c.json({ ok: false, status: 400, error: "ids must be non-empty strings (max 128 chars)" }, 400);
    }
    const ids = [...new Set(rawIds as string[])];

    // group 必须显式给出：字符串 = 分配，null = 清空；缺字段不允许静默清空。
    if (!Object.prototype.hasOwnProperty.call(body, "group")) {
      return c.json({ ok: false, status: 400, error: "group is required (string or null)" }, 400);
    }
    const rawGroup = body?.group;
    if (rawGroup !== null && rawGroup !== undefined && typeof rawGroup !== "string") {
      return c.json({ ok: false, status: 400, error: "group must be a string or null" }, 400);
    }
    const group = typeof rawGroup === "string" ? rawGroup.trim() : "";
    if (typeof rawGroup === "string" && !group) {
      return c.json({ ok: false, status: 400, error: "group must not be blank (use null to clear)" }, 400);
    }
    if (group.length > 200) {
      return c.json({ ok: false, status: 400, error: "group must be at most 200 chars" }, 400);
    }
    if (group) {
      const exists = await c.env.DB.prepare("SELECT name FROM groups WHERE name = ? AND archived_at IS NULL")
        .bind(group)
        .first();
      if (!exists) return c.json({ ok: false, status: 404, error: "group not found" }, 404);
    }

    const now = new Date().toISOString();
    let updated = 0;
    const failed: { id: string; reason: string }[] = [];
    for (let i = 0; i < ids.length; i += BULK_BATCH_SIZE) {
      const chunk = ids.slice(i, i + BULK_BATCH_SIZE);
      try {
        const results = await c.env.DB.batch(
          chunk.map((id) =>
            c.env.DB.prepare(
              `UPDATE ${def.table} SET group_name = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL`,
            ).bind(group || null, now, id),
          ),
        );
        results.forEach((res, idx) => {
          if (Number(res?.meta?.changes ?? 0) > 0) updated += 1;
          else failed.push({ id: chunk[idx], reason: "not found" });
        });
      } catch {
        for (const id of chunk) failed.push({ id, reason: "update failed" });
      }
    }
    return c.json({ ok: true, updated, failed });
  });

  // #538：批量状态切换（能力矩阵：仅 Campaigns Enable/Disable）。
  // 逐行复用单行保存的守卫面：active 需通过 prepareCampaignActivation（无 Offer/Flow 目标的行记 failed），
  // inactive 直接落库；行级失败不回滚其余行，返回 {updated, failed:[{id,reason}]}（与 bulk-group 同语义）。
  r.post("/bulk-state", async (c) => {
    if (name !== "campaigns") {
      return c.json({ ok: false, status: 400, error: "bulk-state is supported for campaigns only" }, 400);
    }
    const body = await readObject(c);
    const { ids, error } = validateBulkIds(body);
    if (error) return c.json({ ok: false, status: 400, error: error.error }, 400);
    const rawState = body?.state;
    if (rawState !== "active" && rawState !== "inactive")
      return c.json({ ok: false, status: 400, error: "state must be active or inactive" }, 400);
    const state = rawState;
    const now = new Date().toISOString();
    let updated = 0;
    const failed: { id: string; reason: string }[] = [];
    for (let i = 0; i < ids.length; i += BULK_BATCH_SIZE) {
      const chunk = ids.slice(i, i + BULK_BATCH_SIZE);
      const { results } = await c.env.DB.prepare(
        `SELECT * FROM campaigns WHERE id IN (SELECT value FROM json_each(?)) AND archived_at IS NULL`,
      )
        .bind(JSON.stringify(chunk))
        .all<Record<string, unknown>>();
      const byId = new Map(results.map((row) => [String(row.id), row]));
      for (const id of chunk) {
        const row = byId.get(id);
        if (!row) {
          failed.push({ id, reason: "not found" });
          continue;
        }
        if (String(row.state ?? "") === state) {
          // 已是目标状态：不重复写，计为已达成。
          updated += 1;
          continue;
        }
        if (state === "active") {
          try {
            const prepared = await prepareCampaignActivation(
              c.env.DB,
              { ...row, state },
              c.req.url,
              id,
              undefined,
              c.env.TRACKER_ORIGIN,
              c.env,
            );
            if ("error" in prepared) {
              failed.push({ id, reason: prepared.error });
              continue;
            }
          } catch {
            failed.push({ id, reason: "activation failed" });
            continue;
          }
        }
        const res = await c.env.DB.prepare(
          "UPDATE campaigns SET state = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL",
        )
          .bind(state, now, id)
          .run();
        if (Number(res.meta?.changes ?? 0) === 0) {
          failed.push({ id, reason: "not found" });
          continue;
        }
        updated += 1;
        // 与单行保存同语义：状态进入运行时快照并 bump 配置版本（click 侧按快照 state 裁决）。
        await syncOfferCache(c, name, { ...serializeEntityRow(row), state });
        try {
          await invalidateConfigForEntity(c.env, name, id);
        } catch {
          console.warn("[runtime] state bump publication deferred", { entity: name, id });
        }
      }
    }
    return c.json({ ok: true, updated, failed });
  });

  // #538：批量复制（能力矩阵：Campaigns/Offers/Landings/Sources）。
  // 逐行走 createEntityObject（与 POST / 同一校验/守卫/发布管线）；名称追加 "(copy)"，失败逐行返回原因。
  r.post("/bulk-clone", async (c) => {
    if (!BULK_CLONE_ENTITIES.has(name)) {
      return c.json(
        { ok: false, status: 400, error: "bulk-clone is supported for campaigns, offers, landings and sources" },
        400,
      );
    }
    const body = await readObject(c);
    const { ids, error } = validateBulkIds(body);
    if (error) return c.json({ ok: false, status: 400, error: error.error }, 400);
    const def = ENTITIES[name];
    let updated = 0;
    const failed: { id: string; reason: string }[] = [];
    for (let i = 0; i < ids.length; i += BULK_BATCH_SIZE) {
      const chunk = ids.slice(i, i + BULK_BATCH_SIZE);
      const { results } = await c.env.DB.prepare(
        `SELECT * FROM ${def.table} WHERE id IN (SELECT value FROM json_each(?)) AND archived_at IS NULL`,
      )
        .bind(JSON.stringify(chunk))
        .all<Record<string, unknown>>();
      const byId = new Map(results.map((row) => [String(row.id), row]));
      for (const id of chunk) {
        const row = byId.get(id);
        if (!row) {
          failed.push({ id, reason: "not found" });
          continue;
        }
        const clone = { ...row } as Record<string, unknown>;
        delete clone.id;
        delete clone.created_at;
        delete clone.updated_at;
        delete clone.archived_at;
        if (clone.name != null && !def.fields.includes("name")) delete clone.name;
        if (clone.name != null) {
          const base = String(clone.name ?? id) || def.table;
          clone.name = `${base} (copy)`;
        }
        try {
          const response = await createEntityObject(c, name, clone);
          if (response.status >= 400) {
            const payload = (await response.json().catch(() => ({}))) as {
              error?: string;
              issues?: Array<{ message: string }>;
            };
            failed.push({
              id,
              reason: payload.error ?? payload.issues?.[0]?.message ?? `clone failed (${response.status})`,
            });
          } else {
            updated += 1;
          }
        } catch {
          failed.push({ id, reason: "clone failed" });
        }
      }
    }
    return c.json({ ok: true, updated, failed });
  });

  // #538：批量删除（能力矩阵：Campaigns/Offers/Landings/Sources/Domains）。
  // DELETE = 归档（软删除）；逐行走 archiveEntityObject（与 DELETE /:id 同一守卫/发布管线），
  // 单个 409（在用目标/引用）只记该行失败，不中止其余行。
  r.post("/bulk-delete", async (c) => {
    if (!BULK_DELETE_ENTITIES.has(name)) {
      return c.json(
        {
          ok: false,
          status: 400,
          error: "bulk-delete is supported for campaigns, offers, landings, sources and domains",
        },
        400,
      );
    }
    const body = await readObject(c);
    const { ids, error } = validateBulkIds(body);
    if (error) return c.json({ ok: false, status: 400, error: error.error }, 400);
    let updated = 0;
    const failed: { id: string; reason: string }[] = [];
    for (const id of ids) {
      try {
        const response = await archiveEntityObject(c, name, id);
        if (response.status >= 400) {
          const payload = (await response.json().catch(() => ({}))) as { error?: string };
          failed.push({ id, reason: payload.error ?? `archive failed (${response.status})` });
        } else {
          updated += 1;
        }
      } catch {
        failed.push({ id, reason: "archive failed" });
      }
    }
    return c.json({ ok: true, updated, failed });
  });

  r.get("/:id", async (c) => {
    if (name === "flows") {
      const row = await loadFlowDetail(c.env.DB, c.req.param("id"));
      if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      return c.json({ ok: true, row });
    }
    const q = getEntityById(def, c.req.param("id"));
    const row = await c.env.DB.prepare(q.sql)
      .bind(...q.params)
      .first();
    if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
    return c.json({ ok: true, row: serializeEntityRow(row as Record<string, unknown>) });
  });

  if (name === "offers") {
    r.get("/:id/capacity", async (c) => {
      try {
        const capacity = await readOfferCapacity(c.env.DB, c.req.param("id"));
        return capacity ? c.json({ ok: true, capacity }) : c.json({ ok: false, status: 404, error: "not found" }, 404);
      } catch {
        return c.json({ ok: false, status: 503, error: "Offer capacity unavailable" }, 503);
      }
    });

    // #544 (K4)：Offer CSV 批量导入。客户端把 CSV 解析为 JSON 行（≤200/请求）提交；
    // dry_run=1 只校验不写；幂等键 = name + network_id（同键重复 = skipped，不重复创建）。
    // 逐行走 createEntityObject 单行管线（与手建同守卫/发布/失效），任一行失败不中断其余。
    r.post("/import", async (c) => {
      const body = await readObject(c);
      if (!body) return c.json({ ok: false, status: 400, error: "JSON object body required" }, 400);
      const rawRows = body.rows;
      if (!Array.isArray(rawRows) || rawRows.length === 0 || rawRows.length > 200)
        return c.json({ ok: false, status: 400, error: "rows must be an array of 1..200 objects" }, 400);
      const dryRun = body.dryRun === true;
      const scan = (row: unknown): Record<string, unknown> =>
        row !== null && typeof row === "object" ? (row as Record<string, unknown>) : {};
      const def = ENTITIES.offers;
      let valid = 0;
      const skipped: Array<{ index: number; reason: string }> = [];
      const failed: Array<{ index: number; reason: string }> = [];
      let inserted = 0;
      for (let index = 0; index < rawRows.length; index += 1) {
        const raw = scan(rawRows[index]);
        const nameValue = String(raw.name ?? "").trim();
        const networkValue = raw.network_id == null || raw.network_id === "" ? null : String(raw.network_id).trim();
        if (!nameValue) {
          failed.push({ index, reason: "name is required" });
          continue;
        }
        const payload: Record<string, unknown> = {};
        for (const key of def.fields) {
          const value = raw[key];
          if (value !== undefined && value !== null && String(value).trim() !== "") payload[key] = value;
        }
        payload.name = nameValue;
        if (networkValue !== null) payload.network_id = networkValue;
        const existing = await c.env.DB.prepare(
          `SELECT id FROM offers WHERE name = ? AND ${networkValue === null ? "network_id IS NULL" : "network_id = ?"} AND archived_at IS NULL LIMIT 1`,
        )
          .bind(...(networkValue === null ? [nameValue] : [nameValue, networkValue]))
          .first();
        if (existing) {
          skipped.push({ index, reason: "duplicate (idempotent skip)" });
          continue;
        }
        const parsed = def.schema.safeParse(payload);
        if (!parsed.success) {
          failed.push({ index, reason: parsed.error.issues.map((issue) => issue.message).join("; ") });
          continue;
        }
        valid += 1;
        if (dryRun) continue;
        try {
          const response = await createEntityObject(c, "offers", parsed.data as Record<string, unknown>);
          if (response.status >= 400) {
            const res = (await response.json().catch(() => ({}))) as { error?: string };
            failed.push({ index, reason: res.error ?? `import failed (${response.status})` });
          } else {
            inserted += 1;
          }
        } catch {
          failed.push({ index, reason: "import failed" });
        }
      }
      return c.json({ ok: true, total: rawRows.length, valid, inserted, skipped, failed, dryRun });
    });

    // #544 (K4)：Offer CSV 批量导入（update-or-create / upsert）。
    // 与 /import 的 create-only 互补：幂等键 = name + network_id（同键已存在 → 更新，否则新建）。
    // 行级校验（名称必填、URL 合法、状态枚举）逐行收集错误，不整体回滚；≤ MAX 行/请求。
    // 复用 createEntityObject / updateEntityObject（与手建/手改同守卫/发布/失效语义）。
    // 鉴权由 app.ts 的 requireAdmin(/api/admin/*) 覆盖，本路由不重复。
    r.post("/import-upsert", async (c) => {
      const body = await readObject(c);
      if (!body) return c.json({ ok: false, status: 400, error: "JSON object body required" }, 400);
      const rawRows = body.rows;
      if (!Array.isArray(rawRows) || rawRows.length === 0)
        return c.json({ ok: false, status: 400, error: "rows must be a non-empty array" }, 400);
      if (rawRows.length > OFFER_IMPORT_MAX_ROWS)
        return c.json(
          { ok: false, status: 400, error: `too many rows, max ${OFFER_IMPORT_MAX_ROWS} per request` },
          400,
        );
      const dryRun = body.dryRun === true;
      const def = ENTITIES.offers;
      const scan = (row: unknown): Record<string, unknown> =>
        row !== null && typeof row === "object" ? (row as Record<string, unknown>) : {};
      let valid = 0;
      let inserted = 0;
      let updated = 0;
      const skipped: Array<{ index: number; reason: string }> = [];
      const failed: Array<{ index: number; reason: string }> = [];
      const seenKeys = new Set<string>();
      for (let index = 0; index < rawRows.length; index += 1) {
        const raw = scan(rawRows[index]);
        const parsed = validateOfferImportRow(raw, index + 1);
        if ("error" in parsed) {
          failed.push({ index, reason: parsed.error.message });
          continue;
        }
        const { rec } = parsed;
        const key = `${rec.name}\u0000${rec.networkId ?? ""}`;
        if (seenKeys.has(key)) {
          skipped.push({ index, reason: "duplicate within file (skip)" });
          continue;
        }
        seenKeys.add(key);
        const payload: Record<string, unknown> = { name: rec.name, url: rec.url, status: rec.status };
        if (rec.networkId !== undefined) payload.network_id = rec.networkId;
        const parsedSchema = def.schema.safeParse(payload);
        if (!parsedSchema.success) {
          failed.push({ index, reason: parsedSchema.error.issues.map((issue) => issue.message).join("; ") });
          continue;
        }
        valid += 1;
        if (dryRun) continue;
        const networkValue = rec.networkId ?? null;
        const existing = await c.env.DB.prepare(
          `SELECT id FROM offers WHERE name = ? AND ${networkValue === null ? "network_id IS NULL" : "network_id = ?"} AND archived_at IS NULL LIMIT 1`,
        )
          .bind(...(networkValue === null ? [rec.name] : [rec.name, networkValue]))
          .first();
        try {
          const response = existing
            ? await updateEntityObject(c, "offers", String(existing.id), parsedSchema.data as Record<string, unknown>)
            : await createEntityObject(c, "offers", parsedSchema.data as Record<string, unknown>);
          if (response.status >= 400) {
            const res = (await response.json().catch(() => ({}))) as { error?: string };
            failed.push({
              index,
              reason: res.error ?? `${existing ? "update" : "create"} failed (${response.status})`,
            });
          } else if (existing) {
            updated += 1;
          } else {
            inserted += 1;
          }
        } catch {
          failed.push({ index, reason: `${existing ? "update" : "create"} failed` });
        }
      }
      return c.json({ ok: true, total: rawRows.length, valid, inserted, updated, skipped, failed, dryRun });
    });
  }

  // F7 #20：Landing ZIP 上传。内容存 LANDING_PAGE_CACHE（KV），D1 只保留 landing 元数据；
  // 不做解压（不引入 zip 依赖），仅校验类型/大小/魔数并保留原包供后续处理。
  if (name === "landings") {
    const zipKey = (id: string) => `landing-zip:${id}`;

    r.get("/:id/zip", async (c) => {
      const raw = await c.env.LANDING_PAGE_CACHE.get(zipKey(c.req.param("id")));
      if (!raw) return c.json({ ok: true, zip: null });
      try {
        const env = JSON.parse(raw) as ZipEnvelope;
        return c.json({ ok: true, zip: { name: env.name, size: env.size, uploadedAt: env.uploadedAt } });
      } catch {
        return c.json({ ok: true, zip: null });
      }
    });

    r.post("/:id/zip", async (c) => {
      const id = c.req.param("id");
      const exists = await c.env.DB.prepare("SELECT id FROM landings WHERE id = ? AND archived_at IS NULL")
        .bind(id)
        .first();
      if (!exists) return c.json({ ok: false, status: 404, error: "not found" }, 404);

      let form: Record<string, unknown>;
      try {
        form = await c.req.parseBody();
      } catch {
        return c.json({ ok: false, status: 400, error: "multipart/form-data required" }, 400);
      }
      const file = form.file;
      if (!(file instanceof File)) {
        return c.json({ ok: false, status: 400, error: "file field is required" }, 400);
      }
      if (!/\.zip$/i.test(file.name)) {
        return c.json({ ok: false, status: 400, error: "only .zip archives are accepted" }, 400);
      }
      if (file.size === 0 || file.size > MAX_ZIP_BYTES) {
        return c.json({ ok: false, status: 400, error: `zip size must be 1..${MAX_ZIP_BYTES} bytes` }, 400);
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      // ZIP 魔数：普通包 PK\x03\x04，空包 PK\x05\x06。
      const isZip =
        bytes.length >= 4 &&
        bytes[0] === 0x50 &&
        bytes[1] === 0x4b &&
        ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06));
      if (!isZip) {
        return c.json({ ok: false, status: 400, error: "file content is not a ZIP archive" }, 400);
      }

      const envelope: ZipEnvelope = {
        name: file.name,
        size: file.size,
        uploadedAt: new Date().toISOString(),
        data: toBase64(bytes),
      };
      await c.env.LANDING_PAGE_CACHE.put(zipKey(id), JSON.stringify(envelope));
      return c.json({ ok: true, zip: { name: envelope.name, size: envelope.size, uploadedAt: envelope.uploadedAt } });
    });
  }

  // #50 Domains 健康监控：手动探测端点（cron 批量探测之外的运营触发口）。
  // 健康三列由探测写入、不进 domainSchema 白名单（PUT 全量替换不清空健康列）；
  // 不存在/已归档 404；探测即刻落库，不碰 updated_at。
  if (name === "domains") {
    // #147/#303 Cloudflare 附挂编排（external 登记 ≠ attached）：
    // attach/detach/reattach 走 domain-orchestration 显式状态机，带平台约束与部分失败补偿。
    // 真实现需 env secrets CF_API_TOKEN/CF_ACCOUNT_ID/CF_WORKER_NAME（未配置 → 502 明确文案）；
    // 测试可注入 env.CF_CLIENT = 假 CloudflareClient（契约 seam，不落生产路径）。
    const clientFor = (ctx: Context<{ Bindings: Env }>) =>
      (ctx.env as unknown as { CF_CLIENT?: CloudflareClient }).CF_CLIENT ?? createCloudflareClient(ctx.env);

    r.get("/:id/cloudflare", async (c) => {
      const id = c.req.param("id");
      const row = await loadDomainForCf(c.env.DB, id);
      if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      return c.json({
        ok: true,
        hostname: row.hostname,
        cf_status: row.cf_status ?? "external",
        cf_zone_id: row.cf_zone_id,
        cf_domain_id: row.cf_domain_id,
        cf_err_note: row.cf_err_note,
        cf_attached_at: row.cf_attached_at,
        cf_updated_at: row.cf_updated_at,
      });
    });

    r.post("/:id/attach", async (c) => {
      const out = await attachDomain(c.env.DB, clientFor(c), c.req.param("id"));
      if (out.ok && out.hostname) await invalidateHostPolicyCache(c.env, out.hostname);
      return c.json(
        {
          ok: out.ok,
          id: out.id,
          hostname: out.hostname,
          cf_status: out.status,
          ...(out.error ? { error: out.error } : {}),
          ...(out.compensation ? { compensation: out.compensation } : {}),
          ...(out.zoneId ? { cf_zone_id: out.zoneId } : {}),
        },
        out.httpStatus,
      );
    });

    r.post("/:id/detach", async (c) => {
      const out = await detachDomain(c.env.DB, clientFor(c), c.req.param("id"));
      if (out.ok && out.hostname) await invalidateHostPolicyCache(c.env, out.hostname);
      return c.json(
        {
          ok: out.ok,
          id: out.id,
          hostname: out.hostname,
          cf_status: out.status,
          ...(out.error ? { error: out.error } : {}),
          ...(out.compensation ? { compensation: out.compensation } : {}),
        },
        out.httpStatus,
      );
    });

    // reattach = attach（幂等）：归档 restore 之后调用即完成「归档 detach → 恢复 reattach」旅程。
    r.post("/:id/reattach", async (c) => {
      const out = await attachDomain(c.env.DB, clientFor(c), c.req.param("id"));
      if (out.ok && out.hostname) await invalidateHostPolicyCache(c.env, out.hostname);
      return c.json(
        {
          ok: out.ok,
          id: out.id,
          hostname: out.hostname,
          cf_status: out.status,
          ...(out.error ? { error: out.error } : {}),
          ...(out.compensation ? { compensation: out.compensation } : {}),
          ...(out.zoneId ? { cf_zone_id: out.zoneId } : {}),
        },
        out.httpStatus,
      );
    });

    r.post("/:id/check", async (c) => {
      const id = c.req.param("id");
      const row = await c.env.DB.prepare("SELECT id, hostname FROM domains WHERE id = ? AND archived_at IS NULL")
        .bind(id)
        .first<{ id: string; hostname: string }>();
      if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      const r = await checkDomain(row.hostname, undefined, createCloudflareSecurityReader(c.env));
      const write = await writeDomainCheck(c.env, row, r);
      if (!write.meta.changes)
        return c.json(
          { ok: false, status: 409, error: "Domain changed or was archived during the check; run the check again." },
          409,
        );
      return c.json({ ok: true, ...r });
    });
  }

  // Flow Monitoring：父 Flow 必须存在且未归档；任务版本在 SQL 写入时再次校验。
  if (name === "flows") {
    const flowExists = (env: Env, id: string) =>
      env.DB.prepare("SELECT id FROM flows WHERE id = ? AND archived_at IS NULL").bind(id).first();
    const taskById = (env: Env, flowId: string, taskId: string) =>
      env.DB.prepare(
        `SELECT * FROM monitoring_tasks WHERE id = ? AND flow_id = ?
        AND EXISTS (SELECT 1 FROM flows WHERE flows.id = monitoring_tasks.flow_id AND archived_at IS NULL)`,
      )
        .bind(taskId, flowId)
        .first<MonitoringTaskRow>();

    r.get("/:id/monitoring-tasks", async (c) => {
      const id = c.req.param("id");
      const [parent, tasks] = await c.env.DB.batch([
        c.env.DB.prepare("SELECT id FROM flows WHERE id = ? AND archived_at IS NULL").bind(id),
        c.env.DB.prepare("SELECT * FROM monitoring_tasks WHERE flow_id = ? ORDER BY id ASC").bind(id),
      ]);
      if (!parent.results.length) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      return c.json({ ok: true, tasks: tasks.results });
    });

    r.get("/:id/monitoring-events", async (c) => {
      const id = c.req.param("id");
      const rawLimit = c.req.query("limit");
      const rawOffset = c.req.query("offset");
      const limit = rawLimit === undefined ? DEFAULT_LIMIT : Number(rawLimit);
      const offset = rawOffset === undefined ? 0 : Number(rawOffset);
      if (
        (rawLimit !== undefined && !/^\d+$/.test(rawLimit)) ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > MAX_LIMIT
      )
        return c.json({ ok: false, status: 400, error: `bad ?limit=, 1..${MAX_LIMIT}` }, 400);
      if ((rawOffset !== undefined && !/^\d+$/.test(rawOffset)) || !Number.isSafeInteger(offset) || offset < 0)
        return c.json({ ok: false, status: 400, error: "bad ?offset=, non-negative integer required" }, 400);
      const [parent, events, count] = await c.env.DB.batch<Record<string, unknown>>([
        c.env.DB.prepare("SELECT id FROM flows WHERE id = ? AND archived_at IS NULL").bind(id),
        c.env.DB.prepare(
          "SELECT * FROM monitoring_events WHERE flow_id = ? ORDER BY started_at DESC, id DESC LIMIT ? OFFSET ?",
        ).bind(id, limit, offset),
        c.env.DB.prepare("SELECT COUNT(*) AS total FROM monitoring_events WHERE flow_id = ?").bind(id),
      ]);
      if (!parent.results.length) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      return c.json({ ok: true, limit, offset, total: Number(count.results[0]?.total ?? 0), events: events.results });
    });

    r.post("/:id/monitoring-tasks", async (c) => {
      const id = c.req.param("id");
      if (!(await flowExists(c.env, id))) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      const body = await readObject(c);
      if (!body) return c.json({ ok: false, status: 400, error: "JSON object body required" }, 400);
      if (Object.hasOwn(body, "task_revision"))
        return c.json({ ok: false, status: 400, error: "task_revision is generated by the server" }, 400);
      const parsed = monitoringTaskSchema.safeParse(body);
      if (!parsed.success) return validationError(c, parsed.error.issues);
      const res = await c.env.DB.prepare(
        `INSERT INTO monitoring_tasks (target_type, target_value, condition_type, condition_value,
           action_type, action_value, interval_minutes, state, alternative_urls, scan_page, flow_id)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, id FROM flows WHERE id = ? AND archived_at IS NULL`,
      )
        .bind(
          parsed.data.target_type,
          parsed.data.target_value,
          parsed.data.condition_type,
          parsed.data.condition_value,
          parsed.data.action_type,
          parsed.data.action_value,
          parsed.data.interval_minutes,
          parsed.data.state,
          parsed.data.alternative_urls,
          parsed.data.scan_page,
          id,
        )
        .run();
      if (Number(res.meta?.changes ?? 0) === 0) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      const row = await taskById(c.env, id, String(res.meta?.last_row_id ?? 0));
      if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      return c.json({ ok: true, task: row }, 201);
    });

    r.put("/:id/monitoring-tasks/:taskId", async (c) => {
      const id = c.req.param("id");
      const taskId = c.req.param("taskId");
      const loaded = await taskById(c.env, id, taskId);
      if (!loaded) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      const body = await readObject(c);
      if (!body) return c.json({ ok: false, status: 400, error: "JSON object body required" }, 400);
      const parsed = monitoringTaskSchema.safeParse(body);
      if (!parsed.success) return validationError(c, parsed.error.issues);
      if (parsed.data.task_revision !== undefined && parsed.data.task_revision !== loaded.task_revision)
        return c.json({ ok: false, status: 409, error: "task changed; reload before saving" }, 409);
      const res = await c.env.DB.prepare(
        `UPDATE monitoring_tasks SET target_type = ?, target_value = ?, condition_type = ?, condition_value = ?,
           action_type = ?, action_value = ?, interval_minutes = ?, state = ?, alternative_urls = ?, scan_page = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND flow_id = ? AND task_revision = ?
           AND EXISTS (SELECT 1 FROM flows WHERE flows.id = monitoring_tasks.flow_id AND archived_at IS NULL)`,
      )
        .bind(
          parsed.data.target_type,
          parsed.data.target_value,
          parsed.data.condition_type,
          parsed.data.condition_value,
          parsed.data.action_type,
          parsed.data.action_value,
          parsed.data.interval_minutes,
          parsed.data.state,
          parsed.data.alternative_urls,
          parsed.data.scan_page,
          taskId,
          id,
          loaded.task_revision ?? "",
        )
        .run();
      const row = await taskById(c.env, id, taskId);
      if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      if (Number(res.meta?.changes ?? 0) === 0)
        return c.json({ ok: false, status: 409, error: "task changed; reload before saving" }, 409);
      return c.json({ ok: true, task: row });
    });

    r.delete("/:id/monitoring-tasks/:taskId", async (c) => {
      const id = c.req.param("id");
      const taskId = c.req.param("taskId");
      if (!(await flowExists(c.env, id))) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      const res = await c.env.DB.prepare(
        `DELETE FROM monitoring_tasks WHERE id = ? AND flow_id = ?
        AND EXISTS (SELECT 1 FROM flows WHERE flows.id = monitoring_tasks.flow_id AND archived_at IS NULL)`,
      )
        .bind(taskId, id)
        .run();
      if (Number(res.meta?.changes ?? 0) === 0) {
        return c.json({ ok: false, status: 404, error: "not found" }, 404);
      }
      return c.json({ ok: true, deleted: true });
    });

    // 手动 Run 与唯一 Cron 共用带租约的执行器，动作结果另存执行历史。
    r.post("/:id/monitoring-tasks/:taskId/run", async (c) => {
      const id = c.req.param("id");
      const taskId = c.req.param("taskId");
      const task = await taskById(c.env, id, taskId);
      if (!task) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      const outcome = await runMonitoringTask(c.env, task, { requestUrl: c.req.url });
      return c.json({ ok: true, run: outcome, task: await taskById(c.env, id, taskId) });
    });
  }

  if (name === "networks") {
    // #666 A2：生成/轮换每 Network 回传密钥。库内只存 SHA-256 摘要，明文仅在本次响应返回一次。
    r.post("/:id/postback-key", async (c) => {
      const id = c.req.param("id");
      const generated = await generateNetworkPostbackKey();
      let changes: number;
      try {
        const res = await c.env.DB.prepare(
          "UPDATE networks SET postback_key_hash = ?, postback_key_prefix = ?, postback_key_rotated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND archived_at IS NULL",
        )
          .bind(generated.hash, generated.prefix, id)
          .run();
        changes = Number(res.meta?.changes ?? 0);
      } catch (e) {
        if (isUniqueError(e)) return c.json({ ok: false, status: 409, error: "unique constraint violated" }, 409);
        throw e;
      }
      if (changes === 0) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      c.header("Cache-Control", "no-store");
      return c.json({ ok: true, key: generated.key, prefix: generated.prefix });
    });
    // 吊销：清空摘要后旧密钥立即失效（下一次回传即 401）。
    r.delete("/:id/postback-key", async (c) => {
      const res = await c.env.DB.prepare(
        "UPDATE networks SET postback_key_hash = NULL, postback_key_prefix = NULL, postback_key_rotated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND archived_at IS NULL",
      )
        .bind(c.req.param("id"))
        .run();
      if (Number(res.meta?.changes ?? 0) === 0) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      c.header("Cache-Control", "no-store");
      return c.json({ ok: true });
    });
  }

  r.post("/", async (c) => {
    const body = await readObject(c);
    if (!body) return c.json({ ok: false, status: 400, error: "JSON object body required" }, 400);
    return createEntityObject(c, name, body);
  });
  r.put("/:id", async (c) => {
    const body = await readObject(c);
    if (!body) return c.json({ ok: false, status: 400, error: "JSON object body required" }, 400);
    return updateEntityObject(c, name, c.req.param("id"), body);
  });
  r.delete("/:id", async (c) => {
    return archiveEntityObject(c, name, c.req.param("id"));
  });

  return r;
}
