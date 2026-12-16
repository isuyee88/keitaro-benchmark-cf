// routes/admin.ts —— 8 个对象的 REST CRUD（/api/admin/<entity>）。
// 统一守卫：src/app.ts 的 requireAdmin 已覆盖 /api/admin/*；本文件不再重复鉴权。
// 语义：GET 列表 / GET :id / POST 创建 / PUT :id 全量替换 / DELETE :id；
//       PATCH bulk-group 批量分配 Group（#23）。
import { Hono } from "hono";
import type { Context } from "hono";

import type { Env } from "../types";
import {
  d1BookmarkOf,
  dbSession,
  executeBatch,
  executeSql,
  parseD1Bookmark,
  prepareStmt,
  queryAll,
  queryOne,
} from "../infra/db";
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
import { handleOfferProbeOutcome, isProbeAllowedUrl, probeOfferLink } from "../lib/offer-link-probe";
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
  listCloudflareAccountDomains,
  type CloudflareClient,
  createCloudflareSecurityReader,
} from "../lib/domain-orchestration";
import { loadDomainForCf } from "../lib/domain-orchestration";
import { invalidateKvKey } from "../infra/cache";
import { invalidateHostPolicyCache } from "../lib/host-policy";
import { adminReadMode, adminReadSession } from "../lib/hot-path-session";
import { invalidateConfigForEntities, invalidateConfigForEntity } from "../lib/live-config-cache";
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
import { validateOfferImportRow, OFFER_IMPORT_MAX_ROWS } from "../lib/offer-import";
import { registerLandingMediaRoutes, registerLandingZipRoutes } from "../modules/landings/routes";
import { registerNetworkRoutes } from "../modules/networks/routes";
import { registerSourceConnectorRoutes } from "../modules/sources/connector/routes";
import { isUniqueError } from "../modules/shared/db-util";
import { simulateLandingByAlias, type LandingAliasRow } from "../lib/landing-alias";
import { applyCampaignMabPlan, loadCampaignMabStats } from "../lib/campaign-mab";
import { listCampaignOffers, replaceCampaignOffers } from "../lib/campaign-offer-pool";
import { syncLandingOfferRefs } from "../lib/campaign-offer-pool";
import {
  compiledLandingKey,
  extractLandingReferencedOfferIds,
  invalidateCompiledLandingsForOffer,
} from "../lib/landing-offer-inline";

const DEFAULT_LIMIT = 100;
// #55/#539：UI 页大小选项含 250/500/1000；上限须与前端对齐，否则列表 400。
const MAX_LIMIT = 1000;
/** #22：以 group_name 引用 Groups 的对象表（flows 无 Group 概念）。 */
const GROUP_REF_TABLES = ["campaigns", "offers", "landings", "domains", "sources", "networks"] as const;
/** #23：单次批量动作上限；D1 batch 每段 100 条，超出的 ID 由客户端分段调用。 */
const BULK_MAX_IDS = 500;
const BULK_BATCH_SIZE = 100;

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

/** #538：批量 Enable/Disable 的对象及各自状态列与「停用」值。
 *  campaigns 用 state(inactive)，offers/landings/sources 用 status/paused（active↔paused）。
 *  domains/networks 无同义启停状态语义，列为 bulk-state out-of-scope（见 Report Concerns）。 */
const BULK_STATE_ENTITIES: Readonly<Partial<Record<EntityName, { column: "state" | "status"; off: string }>>> = {
  campaigns: { column: "state", off: "inactive" },
  offers: { column: "status", off: "paused" },
  landings: { column: "state", off: "paused" },
  sources: { column: "status", off: "paused" },
};

/** Publish after D1 commit; periodic D1 reconciliation repairs failures without relying on a KV dirty write. */
async function syncOfferCache(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  row: Record<string, unknown> | null | undefined,
): Promise<void> {
  if (!row) return;
  try {
    if (name === "offers") {
      await syncOfferConfig(c.env.DOMAIN_CONFIG_CACHE, row, c.env.DB);
      await invalidateCompiledLandingsForOffer(c.env.LANDING_PAGE_CACHE, c.env.DB, String(row.id));
      await invalidateKvKey(c.env.DOMAIN_CONFIG_CACHE, "middleware:target-hosts:v1");
    } else if (name === "networks") await syncNetworkOffers(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, String(row.id));
    else if (name === "campaigns") await syncCampaignConfig(c.env.DOMAIN_CONFIG_CACHE, row);
    else if (name === "flows")
      await syncCampaignFlows(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, row.campaign_id as string | null, c.env);
    else if (name === "landings") {
      await syncLandingFlowVersions(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, String(row.id), c.env);
      await syncLandingConfig(c.env.DOMAIN_CONFIG_CACHE, row);
      const offerRefs = extractLandingReferencedOfferIds(
        typeof row.html === "string" ? row.html : null,
        typeof row.routing_rules === "string" ? row.routing_rules : null,
      );
      await syncLandingOfferRefs(c.env.DB, String(row.id), offerRefs, "html");
      await invalidateKvKey(c.env.LANDING_PAGE_CACHE, compiledLandingKey(String(row.id)));
      await invalidateKvKey(c.env.LANDING_PAGE_CACHE, `middleware:landing:${String(row.id)}:v1`);
      await invalidateKvKey(c.env.DOMAIN_CONFIG_CACHE, "middleware:target-hosts:v1");
    } else if (name === "sources") await syncSourceConfig(c.env.DOMAIN_CONFIG_CACHE, row);
  } catch {
    console.warn("[runtime] snapshot publication deferred", { entity: name, id: String(row.id) });
  }
}

async function targetLifecycleConflict(c: Context<{ Bindings: Env }>, name: "offers" | "landings", id: string) {
  const query = liveTargetReferences(name, id);
  const references = await queryAll<{ campaignId: string; flowId: string }>(c.env.DB, query.sql, query.params);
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
  const writeDb = dbSession(c.env.DB, parseD1Bookmark(c.req.header("x-d1-bookmark")) ?? "first-primary");
  let newId: number;
  try {
    const result = await executeSql(writeDb, q.sql, q.params);
    if (result.changes === 0)
      return c.json({ ok: false, status: 409, error: "Campaign targets changed; reload before saving" }, 409);
    newId = result.lastRowId ?? 0;
  } catch (e) {
    if (isUniqueError(e)) return c.json({ ok: false, status: 409, error: "unique constraint violated" }, 409);
    throw e;
  }
  const g = getEntityById(def, String(newId));
  const row = await queryOne(writeDb, g.sql, g.params);
  const serialized = row ? serializeEntityRow(row as Record<string, unknown>) : null;
  await syncOfferCache(c, name, serialized);
  // #379 P1 版本化主动失效：影响路由配置的实体写成功后 bump 全局版本，旧 key 靠 TTL 过期。
  // （flow 走 writeFlow 早退，不在本泛型分支，已在 flow-drafts 内 bump。）
  if (name === "campaigns" || name === "offers" || name === "landings" || name === "networks")
    await invalidateConfigForEntity(c.env, name, String(newId), "admin");
  // #147 主动失效：域创建后清掉其 Host 策略缓存（否则最长 60s 用旧策略）。
  if (name === "domains" && serialized?.hostname) await invalidateHostPolicyCache(c.env, String(serialized.hostname));
  if (name === "offers" && serialized && c.env.ENVIRONMENT !== "test" && isProbeAllowedUrl(String(serialized.url))) {
    try {
      c.executionCtx.waitUntil(
        probeOfferLink(String(serialized.url)).then((probe) =>
          handleOfferProbeOutcome(
            c.env.DB,
            c.env.DOMAIN_CONFIG_CACHE,
            { FEISHU_WEBHOOK_URL: c.env.FEISHU_WEBHOOK_URL },
            {
              id: String(serialized.id),
              name: String(serialized.name),
              url: String(serialized.url),
              on_dead_link: typeof serialized.on_dead_link === "string" ? serialized.on_dead_link : null,
              alternative_offer_id:
                serialized.alternative_offer_id != null ? String(serialized.alternative_offer_id) : null,
            },
            probe,
          ),
        ),
      );
    } catch {
      /* no executionCtx in unit tests */
    }
  }
  const nextBookmark = d1BookmarkOf(writeDb);
  if (nextBookmark) c.header("x-d1-bookmark", nextBookmark);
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
    const prev = await queryOne<{ name: string }>(
      c.env.DB,
      "SELECT name FROM groups WHERE id = ? AND archived_at IS NULL",
      [id],
    );
    if (!prev) return c.json({ ok: false, status: 404, error: "not found" }, 404);
    const q = updateEntity(def, id, parsed.data);
    const nextName = String(parsed.data.name);
    const stmts = [prepareStmt(c.env.DB, q.sql, q.params)];
    if (nextName !== prev.name) {
      for (const t of GROUP_REF_TABLES) {
        stmts.push(prepareStmt(c.env.DB, `UPDATE ${t} SET group_name = ? WHERE group_name = ?`, [nextName, prev.name]));
      }
    }
    let results;
    try {
      results = await executeBatch(c.env.DB, stmts);
    } catch (e) {
      if (isUniqueError(e)) return c.json({ ok: false, status: 409, error: "unique constraint violated" }, 409);
      throw e;
    }
    if (Number(results[0]?.meta?.changes ?? 0) === 0) {
      return c.json({ ok: false, status: 404, error: "not found" }, 404);
    }
    const g = getEntityById(def, id);
    const row = await queryOne(c.env.DB, g.sql, g.params);
    return c.json({ ok: true, row: serializeEntityRow(row as Record<string, unknown>) });
  }
  const baseQuery = (() => {
    const q = updateEntity(def, id, parsed.data);
    // P1-o: 管理员通过 PUT /api/admin/offers/:id 显式传入 status 时，标记 status_source='manual'，
    // 防止后续联盟自动同步把人工暂停/启用的状态覆盖回去。
    if (name === "offers" && Object.prototype.hasOwnProperty.call(body, "status")) {
      const marker = ", updated_at = ";
      const idx = q.sql.indexOf(marker);
      if (idx !== -1) {
        return {
          sql: `${q.sql.slice(0, idx)}, status_source = 'manual'${q.sql.slice(idx)}`,
          params: q.params,
        };
      }
    }
    return q;
  })();
  const before =
    name === "campaigns"
      ? await queryOne<Record<string, unknown>>(
          c.env.DB,
          "SELECT * FROM campaigns WHERE id=? AND archived_at IS NULL",
          [id],
        )
      : null;
  // #147 主动失效：域更新/改名需旧 hostname（改名场景旧键与新键都删）。
  let domainOldHost: string | null = null;
  if (name === "domains") {
    try {
      const drow = await queryOne<{ hostname: string }>(
        c.env.DB,
        "SELECT hostname FROM domains WHERE id=? AND archived_at IS NULL",
        [id],
      );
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
    const dependent = await queryOne(c.env.DB, `${independentLandingReferences} LIMIT 1`, [id]);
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
  const writeDb = dbSession(c.env.DB, parseD1Bookmark(c.req.header("x-d1-bookmark")) ?? "first-primary");
  let changes: number;
  try {
    const result = await executeSql(writeDb, q.sql, q.params);
    changes = result.changes;
  } catch (e) {
    if (isUniqueError(e)) return c.json({ ok: false, status: 409, error: "unique constraint violated" }, 409);
    throw e;
  }
  if (!changes) {
    if (independentTarget) {
      const existing = await queryOne(c.env.DB, `SELECT id FROM ${def.table} WHERE id=? AND archived_at IS NULL`, [id]);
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
  const row = await queryOne(writeDb, g.sql, g.params);
  const serialized = row ? serializeEntityRow(row as Record<string, unknown>) : null;
  await syncOfferCache(c, name, serialized);
  // #379 P1 版本化主动失效：路由相关实体更新后 bump 全局版本（flow 走 writeFlow 早退，内已 bump）。
  if (name === "campaigns" || name === "offers" || name === "landings" || name === "networks")
    await invalidateConfigForEntity(c.env, name, id, "admin");
  // #147 主动失效：域更新后清旧键（改名）+新键；写库成功后才执行，失败不回滚。
  if (name === "domains" && serialized?.hostname) {
    const next = String(serialized.hostname);
    await invalidateHostPolicyCache(c.env, next);
    if (domainOldHost && domainOldHost !== next) await invalidateHostPolicyCache(c.env, domainOldHost);
  }
  const nextBookmark = d1BookmarkOf(writeDb);
  if (nextBookmark) c.header("x-d1-bookmark", nextBookmark);
  return c.json({ ok: true, row: serialized });
}

/**
 * #538：批量状态切换——已达成目标状态的行计成功；offers/landings 仅在与目标相反方向（关闭）时施加
 * 目标生命周期守卫（当前 active 且被活跃投放引用者不可停用，与单行保存同语义）；sources 直接落库。
 * 返回 { updated, failed:[{id,reason}] }；不整体回滚（逐行隔离），与 bulk-group / bulk-clone 同契约。
 */
async function applyBulkState(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  ids: string[],
  state: string,
): Promise<{
  updated: number;
  failed: Array<{ id: string; reason: string; references?: { campaignId: string; flowId: string }[] }>;
}> {
  const def = ENTITIES[name];
  const column = name === "offers" || name === "sources" ? "status" : "state";
  const isPaused = state !== "active";
  const now = new Date().toISOString();
  let updated = 0;
  const failed: { id: string; reason: string; references?: { campaignId: string; flowId: string }[] }[] = [];
  const invalidatedIds: string[] = [];
  for (let i = 0; i < ids.length; i += BULK_BATCH_SIZE) {
    const chunk = ids.slice(i, i + BULK_BATCH_SIZE);
    const results = await queryAll<Record<string, unknown>>(
      c.env.DB,
      `SELECT * FROM ${def.table} WHERE id IN (SELECT value FROM json_each(?)) AND archived_at IS NULL`,
      [JSON.stringify(chunk)],
    );
    const byId = new Map(results.map((row) => [String(row.id), row]));
    for (const id of chunk) {
      const row = byId.get(id);
      if (!row) {
        failed.push({ id, reason: "not found" });
        continue;
      }
      if (String(row[column] ?? "") === state) {
        // 已是目标状态：不重复写，计为已达成。
        updated += 1;
        continue;
      }
      const baseQuery = {
        sql: `UPDATE ${def.table} SET ${column} = ?,${name === "offers" ? " status_source = 'manual'," : ""} updated_at = ? WHERE id = ? AND archived_at IS NULL`,
        params: [state, now, id],
      };
      // 关闭（state=inactive/paused）：offers/landings 若为活跃投放引用的当前 active 目标，禁止停用。
      const lifecycleQuery =
        isPaused && (name === "offers" || name === "landings")
          ? guardTargetLifecycle(baseQuery, name as "offers" | "landings", id, true)
          : baseQuery;
      let changes: number;
      try {
        const res = await executeSql(c.env.DB, lifecycleQuery.sql, lifecycleQuery.params);
        changes = res.changes;
      } catch {
        failed.push({ id, reason: "update failed" });
        continue;
      }
      if (changes === 0) {
        if (name === "offers" || name === "landings") {
          const conflict = await targetLifecycleConflict(c, name as "offers" | "landings", id);
          if (conflict) {
            const body = (await conflict.json()) as {
              error?: string;
              references?: { campaignId: string; flowId: string }[];
            };
            failed.push({
              id,
              reason: body.error ?? "referenced by active delivery",
              ...(body.references?.length ? { references: body.references } : {}),
            });
            continue;
          }
        }
        failed.push({ id, reason: "not found" });
        continue;
      }
      updated += 1;
      // 与单行保存同语义：状态进入运行时快照，批量结束后统一合并失效一次（#665 P3）。
      await syncOfferCache(c, name, { ...serializeEntityRow(row), [column]: state });
      invalidatedIds.push(id);
    }
  }
  if (invalidatedIds.length > 0) {
    try {
      await invalidateConfigForEntities(c.env, name, invalidatedIds, "admin");
    } catch {
      console.warn("[runtime] state bump publication deferred", { entity: name, count: invalidatedIds.length });
    }
  }
  return { updated, failed };
}

/**
 * #538：单行归档（DELETE = 软删除）与批量删除共用同一管线（守卫+归档+发布+主动失效）。
 * 返回与 DELETE /api/admin/:name/:id 等价的 Response；status >= 400 表示该对象失败。
 */
async function archiveEntityObject(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  id: string,
  opts: { deferInvalidation?: boolean } = {},
): Promise<Response> {
  const def: EntityDef = ENTITIES[name];
  // #22：仍被对象引用的 Group 不允许归档，返回各表引用计数供 UI 提示。
  if (name === "groups") {
    const g = await queryOne<{ name: string }>(
      c.env.DB,
      "SELECT name FROM groups WHERE id = ? AND archived_at IS NULL",
      [id],
    );
    if (!g) return c.json({ ok: false, status: 404, error: "not found" }, 404);
    const references: Record<string, number> = {};
    let used = 0;
    for (const t of GROUP_REF_TABLES) {
      // 仅统计「非归档」引用（archived_at IS NULL），与列表 occupancy 口径一致：#552 一个仅被已归档对象
      // 引用的组应允许归档（其引用已失效），否则 UI「占用量」与后端 409 会不一致。
      const row = await queryOne<{ n: number }>(
        c.env.DB,
        `SELECT COUNT(*) AS n FROM ${t} WHERE group_name = ? AND archived_at IS NULL`,
        [g.name],
      );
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
      const drow = await queryOne<{ hostname: string }>(c.env.DB, "SELECT hostname FROM domains WHERE id=?", [id]);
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
  const res = await executeSql(c.env.DB, q.sql, q.params);
  if (res.changes === 0) {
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
      await invalidateCompiledLandingsForOffer(c.env.LANDING_PAGE_CACHE, c.env.DB, id);
      await invalidateKvKey(c.env.DOMAIN_CONFIG_CACHE, "middleware:target-hosts:v1");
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
      await invalidateKvKey(c.env.LANDING_PAGE_CACHE, compiledLandingKey(id));
      await invalidateKvKey(c.env.LANDING_PAGE_CACHE, `middleware:landing:${id}:v1`);
      await invalidateKvKey(c.env.DOMAIN_CONFIG_CACHE, "middleware:target-hosts:v1");
    } catch {
      console.warn("[runtime] archive publication deferred", { entity: name, id });
    }
  } else if (name === "sources" || name === "networks") {
    await syncOfferCache(c, name, { id, archived_at: new Date().toISOString() });
  }
  // #379 P1 版本化主动失效：路由相关实体归档后 bump 全局版本（批量删除时由外层合并为一次失效，避免 15s 超时）。
  if (
    !opts.deferInvalidation &&
    (name === "campaigns" || name === "flows" || name === "offers" || name === "landings" || name === "networks")
  )
    await invalidateConfigForEntity(c.env, name, id, "admin");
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
    const landing = name === "offers" ? (c.req.query("landing") ?? "").trim().slice(0, 128) || undefined : undefined;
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
    const filter = { ...listFilters, source, network, landing, campaignId, favourite };
    // Use the same D1 session for membership, metrics and the current page.
    const requestBookmark = parseD1Bookmark(c.req.header("x-d1-bookmark"));
    const db = fresh ? c.env.DB : adminReadSession(c.env.DB, adminReadMode(c.env.ADMIN_READ_MODE), requestBookmark);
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
            listRows = await queryAll<Record<string, unknown>>(db, page.sql, page.params);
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
          const results = await queryAll<Record<string, unknown>>(db, page.sql, page.params);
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
      // #974(S1) 消除列表首页全表 COUNT(*) 读放大：
      // 多查 1 行（limit + 1）——若 offset === 0 且未满页（returned <= limit），总行数即精确等于 returned，
      // 直接省掉一次全表 COUNT(*)；否则按原契约执行精确 COUNT(*)（不改变任何分页/筛选/响应契约）。
      const q = listEntityPaged(def, limit + 1, offset, filter, sort, rawOrder);
      const fetched = await queryAll<Record<string, unknown>>(db, q.sql, q.params);
      const hasMore = fetched.length > limit;
      listRows = hasMore ? fetched.slice(0, limit) : fetched;
      if (!hasMore && (offset === 0 || listRows.length > 0)) {
        total = offset + listRows.length;
      } else {
        const cq = countEntityFiltered(def, filter);
        const countRow = await queryOne<{ n?: number }>(db, cq.sql, cq.params);
        total = Number(countRow?.n ?? 0);
      }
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
          prepareStmt(
            c.env.DB,
            `SELECT group_name, COUNT(*) AS n FROM ${table} WHERE archived_at IS NULL GROUP BY group_name`,
          ),
        );
        const results = await executeBatch(c.env.DB, statements);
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
    const nextBookmark = d1BookmarkOf(db);
    if (nextBookmark) c.header("x-d1-bookmark", nextBookmark);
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
      const exists = await queryOne(c.env.DB, "SELECT name FROM groups WHERE name = ? AND archived_at IS NULL", [
        group,
      ]);
      if (!exists) return c.json({ ok: false, status: 404, error: "group not found" }, 404);
    }

    const now = new Date().toISOString();
    let updated = 0;
    const failed: { id: string; reason: string }[] = [];
    for (let i = 0; i < ids.length; i += BULK_BATCH_SIZE) {
      const chunk = ids.slice(i, i + BULK_BATCH_SIZE);
      try {
        const results = await executeBatch(
          c.env.DB,
          chunk.map((id) =>
            prepareStmt(
              c.env.DB,
              `UPDATE ${def.table} SET group_name = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL`,
              [group || null, now, id],
            ),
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

  // #538：批量状态切换（能力矩阵：Campaigns/Offers/Landings/Sources Enable/Disable）。
  // 逐行复用单行保存的守卫面：campaigns active 需通过 prepareCampaignActivation（无 Offer/Flow 目标的行记 failed），
  // offers/landings 关闭时受目标生命周期守卫（被活跃投放引用的当前 active 目标禁止停用）；
  // 行级失败不回滚其余行，返回 {updated, failed:[{id,reason}]}（与 bulk-group 同语义）。
  // 请求 state：active=启用，inactive/paused=停用（按对象各自 off 值归一：campaigns→inactive，其余→paused）。
  r.post("/bulk-state", async (c) => {
    const spec = BULK_STATE_ENTITIES[name];
    if (!spec) {
      return c.json(
        { ok: false, status: 400, error: "bulk-state is supported for campaigns, offers, landings and sources" },
        400,
      );
    }
    const body = await readObject(c);
    const { ids, error } = validateBulkIds(body);
    if (error) return c.json({ ok: false, status: 400, error: error.error }, 400);
    const rawState = body?.state;
    if (rawState !== "active" && rawState !== "inactive" && rawState !== "paused")
      return c.json({ ok: false, status: 400, error: "state must be active, inactive or paused" }, 400);
    const state = rawState === "active" ? "active" : spec.off;
    // campaigns 启用仍需激活守卫（无 Offer/Flow 目标的行记 failed）；其余对象沿用通用逐行管线。
    if (name === "campaigns") {
      const now = new Date().toISOString();
      let updated = 0;
      const failed: { id: string; reason: string }[] = [];
      for (let i = 0; i < ids.length; i += BULK_BATCH_SIZE) {
        const chunk = ids.slice(i, i + BULK_BATCH_SIZE);
        const results = await queryAll<Record<string, unknown>>(
          c.env.DB,
          `SELECT * FROM campaigns WHERE id IN (SELECT value FROM json_each(?)) AND archived_at IS NULL`,
          [JSON.stringify(chunk)],
        );
        const byId = new Map(results.map((row) => [String(row.id), row]));
        for (const id of chunk) {
          const row = byId.get(id);
          if (!row) {
            failed.push({ id, reason: "not found" });
            continue;
          }
          if (String(row.state ?? "") === state) {
            updated += 1;
            continue;
          }
          if (state === "active" && row.state === "inactive") {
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
          const res = await executeSql(
            c.env.DB,
            "UPDATE campaigns SET state = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL",
            [state, now, id],
          );
          if (res.changes === 0) {
            failed.push({ id, reason: "not found" });
            continue;
          }
          updated += 1;
          await syncOfferCache(c, name, { ...serializeEntityRow(row), state });
          try {
            await invalidateConfigForEntity(c.env, name, id, "admin");
          } catch {
            console.warn("[runtime] state bump publication deferred", { entity: name, id });
          }
        }
      }
      return c.json({ ok: true, updated, failed });
    }
    const { updated, failed } = await applyBulkState(c, name, ids, state);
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
      const results = await queryAll<Record<string, unknown>>(
        c.env.DB,
        `SELECT * FROM ${def.table} WHERE id IN (SELECT value FROM json_each(?)) AND archived_at IS NULL`,
        [JSON.stringify(chunk)],
      );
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
    const archivedIds: string[] = [];
    const failed: { id: string; reason: string; references?: { campaignId: string; flowId: string }[] }[] = [];
    // #perf 批量删除并发化（每批 6 条）+ 外层合并一次定向缓存失效，
    // 消除串行 N×(D1+KV+epoch失效) 触发前端 15s 超时（实测 14 条从 >15s 压到 <2s）。
    const CONCURRENCY = 6;
    for (let i = 0; i < ids.length; i += CONCURRENCY) {
      const slice = ids.slice(i, i + CONCURRENCY);
      await Promise.all(
        slice.map(async (id) => {
          try {
            const response = await archiveEntityObject(c, name, id, { deferInvalidation: true });
            if (response.status >= 400) {
              const payload = (await response.json().catch(() => ({}))) as {
                error?: string;
                references?: { campaignId: string; flowId: string }[];
              };
              failed.push({
                id,
                reason: payload.error ?? `archive failed (${response.status})`,
                ...(payload.references?.length ? { references: payload.references } : {}),
              });
            } else {
              updated += 1;
              archivedIds.push(id);
            }
          } catch {
            failed.push({ id, reason: "archive failed" });
          }
        }),
      );
    }
    if (
      archivedIds.length > 0 &&
      (name === "campaigns" || name === "flows" || name === "offers" || name === "landings" || name === "networks")
    ) {
      try {
        await invalidateConfigForEntities(c.env, name, archivedIds, "admin");
      } catch {
        console.warn("[runtime] bulk archive invalidation deferred", { entity: name, count: archivedIds.length });
      }
    }
    return c.json({ ok: true, updated, failed });
  });

  if (name === "domains") {
    // 列出 Cloudflare 账户下全部 Zone 与 Worker Custom Domains（供 Domains 页一键发现与导入）。
    // 必须注册在 GET /:id 之前，避免把 "cloudflare-inventory" 误匹配为 :id。
    r.get("/cloudflare-inventory", async (c) => {
      c.header("Cache-Control", "no-store");
      const inv = await listCloudflareAccountDomains(c.env);
      if (!inv.ok) return c.json({ ok: false, status: 502, error: inv.error }, 502);
      const existing = await queryAll<{ id: number | string; hostname: string }>(
        c.env.DB,
        "SELECT id, hostname FROM domains WHERE archived_at IS NULL",
      );
      const existingMap = new Map(existing.map((row) => [String(row.hostname).trim().toLowerCase(), String(row.id)]));
      return c.json({
        ok: true,
        zones: inv.zones.map((z) => ({ ...z, registeredDomainId: existingMap.get(z.name) ?? null })),
        workerDomains: inv.workerDomains.map((d) => ({
          ...d,
          registeredDomainId: existingMap.get(d.hostname) ?? null,
        })),
      });
    });
  }

  r.get("/:id", async (c) => {
    const requestBookmark = parseD1Bookmark(c.req.header("x-d1-bookmark"));
    const db = requestBookmark
      ? adminReadSession(c.env.DB, adminReadMode(c.env.ADMIN_READ_MODE), requestBookmark)
      : c.env.DB;
    if (name === "flows") {
      const row = await loadFlowDetail(db, c.req.param("id"));
      if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      const nextBookmark = d1BookmarkOf(db);
      if (nextBookmark) c.header("x-d1-bookmark", nextBookmark);
      return c.json({ ok: true, row });
    }
    const q = getEntityById(def, c.req.param("id"));
    const row = await queryOne(db, q.sql, q.params);
    if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
    const nextBookmark = d1BookmarkOf(db);
    if (nextBookmark) c.header("x-d1-bookmark", nextBookmark);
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

    r.post("/:id/probe", async (c) => {
      const id = c.req.param("id");
      const row = await queryOne<Record<string, unknown>>(
        c.env.DB,
        "SELECT id, name, url, on_dead_link, alternative_offer_id FROM offers WHERE id = ? AND archived_at IS NULL",
        [id],
      );
      if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      const probe = await probeOfferLink(String(row.url));
      const outcome = await handleOfferProbeOutcome(
        c.env.DB,
        c.env.DOMAIN_CONFIG_CACHE,
        { FEISHU_WEBHOOK_URL: c.env.FEISHU_WEBHOOK_URL },
        {
          id: String(row.id),
          name: String(row.name),
          url: String(row.url),
          on_dead_link: typeof row.on_dead_link === "string" ? row.on_dead_link : null,
          alternative_offer_id: row.alternative_offer_id != null ? String(row.alternative_offer_id) : null,
        },
        probe,
      );
      return c.json({ ok: true, probe, outcome });
    });

    // #544 (K4)：Offer CSV 批量导入（update-or-create / 单一端点）。
    // 客户端把 CSV 解析为 JSON 行（≤OFFER_IMPORT_MAX_ROWS/请求）提交；dryRun=1 只校验不写。
    // 幂等键 = name + network_id（同键已存在 → 更新，否则新建；行内同键重复 → skipped）。
    // 行级校验（名称必填、URL 合法、状态枚举）逐行收集错误，不整体回滚；≤ 5000 行/请求。
    // 复用 createEntityObject / updateEntityObject（与手建/手改同守卫/发布/失效语义）。
    // 更新走 PARTIAL：以现有 DB 行为基底做局部更新，仅覆盖 CSV 提供的列（name/url/status/network_id），
    // 保留未提供列（payout/currency/offer_type/caps/group/notes 等）现值，避免导入更新静默重置为默认值。
    // 鉴权由 app.ts 的 requireAdmin(/api/admin/*) 覆盖，本路由不重复。
    r.post("/import", async (c) => {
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
      // 以既有 DB 行为基底做局部更新：仅覆盖提供的字段，保留未提供列的现值（FIX A）。
      const mergeUpdateBody = (
        existing: Record<string, unknown>,
        provided: Record<string, unknown>,
      ): Record<string, unknown> => {
        const base: Record<string, unknown> = {};
        for (const field of def.fields) if (field in existing) base[field] = existing[field];
        return { ...base, ...provided };
      };
      const findExisting = async (name: string, network: string | null) =>
        queryOne<Record<string, unknown>>(
          c.env.DB,
          `SELECT * FROM offers WHERE name = ? AND ${network === null ? "network_id IS NULL" : "network_id = ?"} AND archived_at IS NULL LIMIT 1`,
          network === null ? [name] : [name, network],
        );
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
        const provided: Record<string, unknown> = { name: rec.name, url: rec.url, status: rec.status };
        if (rec.networkId !== undefined) provided.network_id = rec.networkId;
        const networkValue = rec.networkId ?? null;
        const existing = await findExisting(rec.name, networkValue);
        const parsedSchema = def.schema.safeParse(existing ? mergeUpdateBody(existing, provided) : provided);
        if (!parsedSchema.success) {
          failed.push({ index, reason: parsedSchema.error.issues.map((issue) => issue.message).join("; ") });
          continue;
        }
        valid += 1;
        if (dryRun) continue;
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

  // F7 #20：Landing ZIP 上传，域专属路由在 src/modules/landings/routes.ts。
  if (name === "landings") {
    registerLandingZipRoutes(r);
    registerLandingMediaRoutes(r);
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
      const row = await queryOne<{ id: string; hostname: string }>(
        c.env.DB,
        "SELECT id, hostname FROM domains WHERE id = ? AND archived_at IS NULL",
        [id],
      );
      if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      const r = await checkDomain(row.hostname, undefined, createCloudflareSecurityReader(c.env));
      const write = await writeDomainCheck(c.env, row, r);
      if (!write.changes)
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
      queryOne(env.DB, "SELECT id FROM flows WHERE id = ? AND archived_at IS NULL", [id]);
    const taskById = (env: Env, flowId: string, taskId: string) =>
      queryOne<MonitoringTaskRow>(
        env.DB,
        `SELECT * FROM monitoring_tasks WHERE id = ? AND flow_id = ?
        AND EXISTS (SELECT 1 FROM flows WHERE flows.id = monitoring_tasks.flow_id AND archived_at IS NULL)`,
        [taskId, flowId],
      );

    r.get("/:id/monitoring-tasks", async (c) => {
      const id = c.req.param("id");
      const [parent, tasks] = await executeBatch(c.env.DB, [
        prepareStmt(c.env.DB, "SELECT id FROM flows WHERE id = ? AND archived_at IS NULL", [id]),
        prepareStmt(c.env.DB, "SELECT * FROM monitoring_tasks WHERE flow_id = ? ORDER BY id ASC", [id]),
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
      const [parent, events, count] = await executeBatch<Record<string, unknown>>(c.env.DB, [
        prepareStmt(c.env.DB, "SELECT id FROM flows WHERE id = ? AND archived_at IS NULL", [id]),
        prepareStmt(
          c.env.DB,
          "SELECT * FROM monitoring_events WHERE flow_id = ? ORDER BY started_at DESC, id DESC LIMIT ? OFFSET ?",
          [id, limit, offset],
        ),
        prepareStmt(c.env.DB, "SELECT COUNT(*) AS total FROM monitoring_events WHERE flow_id = ?", [id]),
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
      const res = await executeSql(
        c.env.DB,
        `INSERT INTO monitoring_tasks (target_type, target_value, condition_type, condition_value,
           action_type, action_value, interval_minutes, state, alternative_urls, scan_page, flow_id)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, id FROM flows WHERE id = ? AND archived_at IS NULL`,
        [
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
        ],
      );
      if (res.changes === 0) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      const row = await taskById(c.env, id, String(res.lastRowId ?? 0));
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
      const res = await executeSql(
        c.env.DB,
        `UPDATE monitoring_tasks SET target_type = ?, target_value = ?, condition_type = ?, condition_value = ?,
           action_type = ?, action_value = ?, interval_minutes = ?, state = ?, alternative_urls = ?, scan_page = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND flow_id = ? AND task_revision = ?
           AND EXISTS (SELECT 1 FROM flows WHERE flows.id = monitoring_tasks.flow_id AND archived_at IS NULL)`,
        [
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
        ],
      );
      const row = await taskById(c.env, id, taskId);
      if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      if (res.changes === 0)
        return c.json({ ok: false, status: 409, error: "task changed; reload before saving" }, 409);
      return c.json({ ok: true, task: row });
    });

    r.delete("/:id/monitoring-tasks/:taskId", async (c) => {
      const id = c.req.param("id");
      const taskId = c.req.param("taskId");
      if (!(await flowExists(c.env, id))) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      const res = await executeSql(
        c.env.DB,
        `DELETE FROM monitoring_tasks WHERE id = ? AND flow_id = ?
        AND EXISTS (SELECT 1 FROM flows WHERE flows.id = monitoring_tasks.flow_id AND archived_at IS NULL)`,
        [taskId, id],
      );
      if (res.changes === 0) {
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

  if (name === "campaigns") {
    // MAB 多 Offer 智能调权：GET 预览推荐权重（近 7d clicks/revenue），POST 一键应用到各 Flow offer 池。
    r.get("/:id/mab-weights", async (c) => {
      if (!c.env.DB || !c.env.ANALYTICS_SQL)
        return c.json({ ok: false, status: 503, error: "database or analytics binding unavailable" }, 503);
      try {
        const stats = await loadCampaignMabStats(c.env.DB, c.env.ANALYTICS_SQL, c.req.param("id"));
        return c.json({ ok: true, ...stats });
      } catch (e: unknown) {
        return c.json({ ok: false, status: 502, error: e instanceof Error ? e.message : "mab preview failed" }, 502);
      }
    });

    r.post("/:id/mab-weights", async (c) => {
      if (!c.env.DB || !c.env.ANALYTICS_SQL)
        return c.json({ ok: false, status: 503, error: "database or analytics binding unavailable" }, 503);
      const id = c.req.param("id");
      try {
        const stats = await loadCampaignMabStats(c.env.DB, c.env.ANALYTICS_SQL, id);
        const result = await applyCampaignMabPlan(c.env.DB, stats);
        return c.json({ ok: true, ...result });
      } catch (e: unknown) {
        return c.json({ ok: false, status: 502, error: e instanceof Error ? e.message : "mab apply failed" }, 502);
      }
    });

    // 报表一键 Block / 批量 Block（把高花费 0 转化 Zone ID / 国家 / IP 等批量追加进 Campaign 黑名单并失效 live-config 缓存）。
    r.post("/:id/blacklist-rule", async (c) => {
      if (!c.env.DB) return c.json({ ok: false, status: 503, error: "database unavailable" }, 503);
      const id = c.req.param("id");
      const body = await readObject(c);
      if (!body) return c.json({ ok: false, status: 400, error: "JSON body required" }, 400);
      const rawRules = Array.isArray(body.rules)
        ? body.rules
        : typeof body.type === "string" && typeof body.value === "string"
          ? [{ type: body.type, value: body.value }]
          : [];
      const incoming = rawRules
        .filter(
          (item): item is { type: string; value: string } =>
            Boolean(item) &&
            typeof item === "object" &&
            typeof item.type === "string" &&
            typeof item.value === "string",
        )
        .map((item) => ({ type: item.type.trim(), value: item.value.trim() }))
        .filter((item) => item.type && item.value);
      if (!incoming.length || incoming.length > 200) {
        return c.json({ ok: false, status: 400, error: "1..200 valid {type, value} rules required" }, 400);
      }
      // 读取整行再合并：updateEntityObject 对 body 做全量 schema 校验（name 等必填），
      // 只传 blacklist 会 400；zod 会剥离未知列，故合并现有可写列即可安全部分更新。
      const row = await queryOne<Record<string, unknown>>(
        c.env.DB,
        "SELECT * FROM campaigns WHERE id = ? AND archived_at IS NULL",
        [id],
      );
      if (!row) return c.json({ ok: false, status: 404, error: "Campaign not found" }, 404);
      let existing: Array<{ type: string; value: string }> = [];
      try {
        const parsed = row.blacklist ? JSON.parse(String(row.blacklist)) : [];
        if (Array.isArray(parsed)) existing = parsed;
      } catch {
        existing = [];
      }
      const seen = new Set(existing.map((item) => `${item.type}\u0000${item.value}`));
      const toAdd = incoming.filter((item) => {
        const key = `${item.type}\u0000${item.value}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      const next = [...existing, ...toAdd];
      const { id: _id, created_at: _createdAt, updated_at: _updatedAt, archived_at: _archivedAt, ...writable } = row;
      const res = await updateEntityObject(c, "campaigns", id, {
        ...writable,
        blacklist: JSON.stringify(next),
      });
      if (res.status >= 400) return res;
      return c.json({ ok: true, added: toAdd.length, rulesCount: next.length });
    });

    r.get("/:id/offers", async (c) => {
      if (!c.env.DB) return c.json({ ok: false, status: 503, error: "database unavailable" }, 503);
      const id = c.req.param("id");
      const exists = await queryOne(c.env.DB, "SELECT id FROM campaigns WHERE id = ? AND archived_at IS NULL", [id]);
      if (!exists) return c.json({ ok: false, status: 404, error: "Campaign not found" }, 404);
      const items = await listCampaignOffers(c.env.DB, id);
      return c.json({ ok: true, items });
    });

    r.put("/:id/offers", async (c) => {
      if (!c.env.DB) return c.json({ ok: false, status: 503, error: "database unavailable" }, 503);
      const id = c.req.param("id");
      const exists = await queryOne(c.env.DB, "SELECT id FROM campaigns WHERE id = ? AND archived_at IS NULL", [id]);
      if (!exists) return c.json({ ok: false, status: 404, error: "Campaign not found" }, 404);
      const body = await readObject(c);
      if (!body || !Array.isArray(body.items)) {
        return c.json({ ok: false, status: 400, error: "items array required" }, 400);
      }
      const rawItems = body.items
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
        .map((item, idx) => ({
          offerId: String(item.offerId ?? item.offer_id ?? "").trim(),
          isPrimary: Boolean(item.isPrimary ?? item.is_primary),
          sortOrder: typeof item.sortOrder === "number" ? item.sortOrder : idx,
        }))
        .filter((item) => item.offerId.length > 0);
      const result = await replaceCampaignOffers(c.env.DB, id, rawItems);
      if (!result.ok) return c.json({ ok: false, status: 400, error: result.error }, 400);
      const campRow = await queryOne<Record<string, unknown>>(
        c.env.DB,
        "SELECT * FROM campaigns WHERE id = ? AND archived_at IS NULL",
        [id],
      );
      if (campRow) await syncOfferCache(c, "campaigns", serializeEntityRow(campRow));
      await invalidateConfigForEntity(c.env, "campaigns", id, "admin");
      return c.json({ ok: true, items: result.items, primaryOfferId: result.primaryOfferId });
    });
  }

  if (name === "landings") {
    // Traffic Simulator（着陆页干跑模拟：按国家/设备/UA/SubID 评估内置分流规则与 A/B 变体，零 AE 写入）。
    r.post("/:id/simulate", async (c) => {
      if (!c.env.DB) return c.json({ ok: false, status: 503, error: "database unavailable" }, 503);
      const id = c.req.param("id");
      const row = await queryOne<LandingAliasRow>(
        c.env.DB,
        "SELECT id, campaign_id, name, type, html, url, redirect_type, action_type, action_payload, domain_id, alias, routing_rules, state FROM landings WHERE id = ? AND archived_at IS NULL",
        [id],
      );
      if (!row) return c.json({ ok: false, status: 404, error: "Landing not found" }, 404);
      const body = (await readObject(c)) ?? {};
      const country = typeof body.country === "string" ? body.country.trim().toUpperCase() : "US";
      const ua = typeof body.ua === "string" && body.ua.trim() ? body.ua.trim() : "Mozilla/5.0";
      const sub1 = typeof body.subId1 === "string" ? body.subId1.trim() : "";
      const url = new URL(`https://sim.invalid/${row.alias || "preview"}`);
      if (sub1) url.searchParams.set("sub_id_1", sub1);
      const req = new Request(url.toString(), {
        headers: { "user-agent": ua, "cf-ipcountry": country },
      });
      return c.json({ ok: true, simulation: simulateLandingByAlias(row, req) });
    });

    // Landing ↔ Flow 双向关联：查询引用了该着陆页的活跃 Flows 与 Campaigns。
    r.get("/:id/references", async (c) => {
      if (!c.env.DB) return c.json({ ok: false, status: 503, error: "database unavailable" }, 503);
      const id = c.req.param("id");
      const rows = await queryAll<{
        flow_id: number;
        flow_name: string;
        campaign_id: number | null;
        campaign_name: string | null;
      }>(
        c.env.DB,
        `SELECT DISTINCT f.id AS flow_id, f.name AS flow_name, c.id AS campaign_id, c.name AS campaign_name
           FROM flows f
           LEFT JOIN campaign_flows cf ON cf.flow_id = f.id
           LEFT JOIN campaigns c ON c.id = COALESCE(cf.campaign_id, CAST(f.campaign_id AS INTEGER)) AND c.archived_at IS NULL
          WHERE f.archived_at IS NULL
            AND (
              CAST(f.landing_id AS TEXT) = ?
              OR EXISTS (SELECT 1 FROM flow_landing_pool flp WHERE flp.flow_id = f.id AND CAST(flp.landing_id AS TEXT) = ?)
              OR EXISTS (SELECT 1 FROM flow_schema_rows fsr WHERE fsr.flow_id = f.id AND CAST(fsr.landing_id AS TEXT) = ?)
            )
          ORDER BY f.id DESC LIMIT 50`,
        [id, id, id],
      );
      return c.json({ ok: true, references: rows });
    });
  }

  if (name === "networks") registerNetworkRoutes(r);
  if (name === "sources") registerSourceConnectorRoutes(r);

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
