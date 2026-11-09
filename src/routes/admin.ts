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
  flowRowsSchema,
  listEntityPaged,
  monitoringTaskSchema,
  serializeEntityRow,
  serializeEntityRows,
  sortableColumns,
  updateEntity,
} from "../lib/entities";
import { removeOfferConfig, syncOfferConfig } from "../lib/offer-config";
import { syncCampaignConfig, tombstoneCampaignConfig } from "../lib/campaign-config";
import { removeCampaignFlows, syncCampaignFlows } from "../lib/flow-config";
import { removeLandingConfig, syncLandingConfig } from "../lib/landing-config";
import { checkDomain } from "../lib/domain-check";
import { runMonitoringTask, type MonitoringTaskRow } from "../lib/monitoring";
import { inspectFlowSchema, validFlowDirectUrl } from "../../shared/flow-schema";

const DEFAULT_LIMIT = 100;
// #55：UI 页大小选项含 250（range 对象默认页大小），上限须与前端对齐，否则默认列表 400。
const MAX_LIMIT = 250;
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

/** Replace children after the validated parent UPDATE in the same non-interleaving D1 transaction.
 * Omitted rows preserve children; [] clears them. Never report a rejected write after committing its parent. */
function flowRowStatements(c: Context<{ Bindings: Env }>, flowId: string, rows: unknown[]): D1PreparedStatement[] {
  const stmts = [
    c.env.DB.prepare(
      "DELETE FROM flow_schema_rows WHERE flow_id = ? AND EXISTS (SELECT 1 FROM flows WHERE id = ? AND archived_at IS NULL)",
    ).bind(flowId, flowId),
  ];
  for (const r of rows) {
    const row = r as { landing_id?: string | null; offer_id?: string | null; weight?: number; position?: number };
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO flow_schema_rows (flow_id, landing_id, offer_id, weight, position)
SELECT ?, ?, ?, ?, ?
WHERE EXISTS (SELECT 1 FROM flows WHERE id = ? AND archived_at IS NULL)`,
      ).bind(flowId, row.landing_id ?? null, row.offer_id ?? null, row.weight ?? 100, row.position ?? 0, flowId),
    );
  }
  return stmts;
}

/** 对象写穿 KV：失败只影响缓存新鲜度，不回滚已提交的 D1 写。 */
async function syncOfferCache(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  row: Record<string, unknown> | null | undefined,
): Promise<void> {
  if (!row) return;
  try {
    if (name === "offers") await syncOfferConfig(c.env.DOMAIN_CONFIG_CACHE, row);
    else if (name === "campaigns") await syncCampaignConfig(c.env.DOMAIN_CONFIG_CACHE, row);
    else if (name === "flows")
      await syncCampaignFlows(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, row.campaign_id as string | null);
    else if (name === "landings") await syncLandingConfig(c.env.DOMAIN_CONFIG_CACHE, row);
  } catch {
    /* KV 故障：TTL 或下次保存重试 */
  }
}

export function entityRoutes(name: EntityName): Hono<{ Bindings: Env }> {
  const def: EntityDef = ENTITIES[name];
  const r = new Hono<{ Bindings: Env }>();

  r.get("/", async (c) => {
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
    if (!sortableColumns(def).includes(sort)) {
      return c.json({ ok: false, status: 400, error: `bad ?sort=, allowed: ${sortableColumns(def).join(",")}` }, 400);
    }
    const rawOrder = (c.req.query("order") || "desc").toLowerCase();
    if (rawOrder !== "asc" && rawOrder !== "desc") {
      return c.json({ ok: false, status: 400, error: "bad ?order=, asc|desc" }, 400);
    }
    const search = (c.req.query("q") ?? "").trim().slice(0, 100) || undefined;
    const state = (c.req.query("state") ?? "").trim().slice(0, 50) || undefined;
    const group = (c.req.query("group") ?? "").trim().slice(0, 200) || undefined;
    const source = (c.req.query("source") ?? "").trim().slice(0, 128) || undefined;
    const network = (c.req.query("network") ?? "").trim().slice(0, 128) || undefined;
    const campaignId = c.req.query("campaign_id");
    if (
      campaignId !== undefined &&
      (!def.fields.includes("campaign_id") || !campaignId.trim() || campaignId.length > 128)
    ) {
      return c.json({ ok: false, status: 400, error: "bad ?campaign_id=" }, 400);
    }
    const filter = { search, state, group, source, network, campaignId };
    const q = listEntityPaged(def, limit, offset, filter, sort, rawOrder);
    const res = await c.env.DB.prepare(q.sql)
      .bind(...q.params)
      .all();
    const cq = countEntityFiltered(def, filter);
    const countRow = await c.env.DB.prepare(cq.sql)
      .bind(...cq.params)
      .first<{ n: number }>();
    return c.json({
      ok: true,
      limit,
      offset,
      total: Number(countRow?.n ?? 0),
      // #60：INTEGER 自增 id 出 API 统一序列化为字符串（前端 EntityRow.id: string 契约）。
      rows: serializeEntityRows((res.results ?? []) as Record<string, unknown>[]),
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

  r.get("/:id", async (c) => {
    const q = getEntityById(def, c.req.param("id"));
    const row = await c.env.DB.prepare(q.sql)
      .bind(...q.params)
      .first();
    if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
    // Failed child reads must fail the detail load; an empty schema would allow destructive saves.
    let schemaRows: Record<string, unknown>[] = [];
    if (name === "flows") {
      const rr = await c.env.DB.prepare(
        "SELECT landing_id, offer_id, weight, position FROM flow_schema_rows WHERE flow_id = ? ORDER BY position ASC, id ASC",
      )
        .bind(String((row as Record<string, unknown>).id ?? ""))
        .all();
      schemaRows = (rr.results ?? []) as Record<string, unknown>[];
    }
    return c.json({
      ok: true,
      row: {
        ...serializeEntityRow(row as Record<string, unknown>),
        ...(name === "flows" ? { schema_rows: schemaRows } : {}),
      },
    });
  });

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
    r.post("/:id/check", async (c) => {
      const id = c.req.param("id");
      const row = await c.env.DB.prepare("SELECT id, hostname FROM domains WHERE id = ? AND archived_at IS NULL")
        .bind(id)
        .first<{ id: string; hostname: string }>();
      if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      const r = await checkDomain(row.hostname);
      await c.env.DB.prepare(
        "UPDATE domains SET check_status = ?, last_checked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), error_note = ? WHERE id = ?",
      )
        .bind(r.check_status, r.error_note, id)
        .run();
      return c.json({ ok: true, ...r });
    });
  }

  // #106-S1：Flow Monitoring 任务子资源（表 monitoring_tasks，挂 flow 下；S1 = CRUD + 手动 Run，
  // 只求值落 last_run_at/last_result；action 执行与 cron 消费在 S2）。嵌套路由沿 landings zip /
  // domains check 先例；父 flow 不存在/已归档 → 404，任务孤儿不暴露。
  if (name === "flows") {
    const flowExists = (env: Env, id: string) =>
      env.DB.prepare("SELECT id FROM flows WHERE id = ? AND archived_at IS NULL").bind(id).first();
    const taskById = (env: Env, flowId: string, taskId: string) =>
      env.DB.prepare("SELECT * FROM monitoring_tasks WHERE id = ? AND flow_id = ?")
        .bind(taskId, flowId)
        .first<MonitoringTaskRow>();

    r.get("/:id/monitoring-tasks", async (c) => {
      const id = c.req.param("id");
      if (!(await flowExists(c.env, id))) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      const rr = await c.env.DB.prepare("SELECT * FROM monitoring_tasks WHERE flow_id = ? ORDER BY id ASC")
        .bind(id)
        .all();
      return c.json({ ok: true, tasks: rr.results ?? [] });
    });

    r.post("/:id/monitoring-tasks", async (c) => {
      const id = c.req.param("id");
      if (!(await flowExists(c.env, id))) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      const body = await readObject(c);
      if (!body) return c.json({ ok: false, status: 400, error: "JSON object body required" }, 400);
      const parsed = monitoringTaskSchema.safeParse(body);
      if (!parsed.success) return validationError(c, parsed.error.issues);
      const res = await c.env.DB.prepare(
        `INSERT INTO monitoring_tasks (flow_id, target_type, target_value, condition_type, condition_value,
           action_type, action_value, interval_minutes, state)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          id,
          parsed.data.target_type,
          parsed.data.target_value,
          parsed.data.condition_type,
          parsed.data.condition_value,
          parsed.data.action_type,
          parsed.data.action_value,
          parsed.data.interval_minutes,
          parsed.data.state,
        )
        .run();
      const row = await taskById(c.env, id, String(res.meta?.last_row_id ?? 0));
      return c.json({ ok: true, task: row }, 201);
    });

    r.put("/:id/monitoring-tasks/:taskId", async (c) => {
      const id = c.req.param("id");
      const taskId = c.req.param("taskId");
      if (!(await taskById(c.env, id, taskId))) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      const body = await readObject(c);
      if (!body) return c.json({ ok: false, status: 400, error: "JSON object body required" }, 400);
      const parsed = monitoringTaskSchema.safeParse(body);
      if (!parsed.success) return validationError(c, parsed.error.issues);
      await c.env.DB.prepare(
        `UPDATE monitoring_tasks SET target_type = ?, target_value = ?, condition_type = ?, condition_value = ?,
           action_type = ?, action_value = ?, interval_minutes = ?, state = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND flow_id = ?`,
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
          taskId,
          id,
        )
        .run();
      const row = await taskById(c.env, id, taskId);
      return c.json({ ok: true, task: row });
    });

    r.delete("/:id/monitoring-tasks/:taskId", async (c) => {
      const id = c.req.param("id");
      const taskId = c.req.param("taskId");
      const res = await c.env.DB.prepare("DELETE FROM monitoring_tasks WHERE id = ? AND flow_id = ?")
        .bind(taskId, id)
        .run();
      if (Number(res.meta?.changes ?? 0) === 0) {
        return c.json({ ok: false, status: 404, error: "not found" }, 404);
      }
      return c.json({ ok: true, deleted: true });
    });

    // 手动 Run（S1 双入口之一；S2 cron 复用 runMonitoringTask）。求值失败不抛（error:* 落 last_result）。
    r.post("/:id/monitoring-tasks/:taskId/run", async (c) => {
      const id = c.req.param("id");
      const taskId = c.req.param("taskId");
      const task = await taskById(c.env, id, taskId);
      if (!task) return c.json({ ok: false, status: 404, error: "not found" }, 404);
      const outcome = await runMonitoringTask(c.env, task);
      return c.json({ ok: true, run: outcome, task: await taskById(c.env, id, taskId) });
    });
  }

  r.post("/", async (c) => {
    const body = await readObject(c);
    if (!body) return c.json({ ok: false, status: 400, error: "JSON object body required" }, 400);
    const parsed = def.schema.safeParse(body);
    if (!parsed.success) return validationError(c, parsed.error.issues);

    // #60：id 由 INTEGER AUTOINCREMENT 生成（INSERT 省略 id 列），从 meta.last_row_id 读回。
    const q = insertEntity(def, undefined, parsed.data);
    // #104-S1：flows 创建时可选携带 rows（行数组）；带键即整组写入。
    const parsedRows =
      name === "flows" && Object.prototype.hasOwnProperty.call(body, "rows")
        ? flowRowsSchema.safeParse(body.rows)
        : null;
    if (parsedRows && !parsedRows.success) {
      return validationError(
        c,
        parsedRows.error.issues.map((issue) => ({ ...issue, path: ["rows", ...issue.path] })),
      );
    }
    const flowRows = parsedRows?.success ? parsedRows.data : null;
    if (name === "flows") {
      if (parsed.data.direct_url && !validFlowDirectUrl(String(parsed.data.direct_url), c.req.url)) {
        return c.json(
          { ok: false, status: 400, error: "direct_url must be an external HTTPS URL without credentials" },
          400,
        );
      }
      if (
        inspectFlowSchema({
          directUrl: parsed.data.direct_url as string | null,
          actionType: parsed.data.action_type as string | null,
          rows: flowRows,
        }).conflicts
      ) {
        return c.json(
          { ok: false, status: 400, error: "direct_url, action_type and rows are mutually exclusive" },
          400,
        );
      }
    }
    let newId = 0;
    try {
      if (flowRows) {
        // D1 batches do not interleave. The first statement creates exactly one AUTOINCREMENT
        // parent, so its ID is the largest Flow ID throughout this transaction, including after
        // child inserts. Do not use connection-scoped last_insert_rowid() for the child IDs.
        const results = await c.env.DB.batch([
          c.env.DB.prepare(q.sql).bind(...q.params),
          ...flowRows.map((row) =>
            c.env.DB.prepare(
              `INSERT INTO flow_schema_rows (flow_id, landing_id, offer_id, weight, position)
SELECT id, ?, ?, ?, ? FROM flows ORDER BY id DESC LIMIT 1`,
            ).bind(row.landing_id ?? null, row.offer_id ?? null, row.weight, row.position),
          ),
        ]);
        newId = Number(results[0].meta?.last_row_id ?? 0);
      } else {
        const res = await c.env.DB.prepare(q.sql)
          .bind(...q.params)
          .run();
        newId = Number(res.meta?.last_row_id ?? 0);
      }
    } catch (e) {
      if (isUniqueError(e)) return c.json({ ok: false, status: 409, error: "unique constraint violated" }, 409);
      throw e;
    }
    const g = getEntityById(def, String(newId));
    const row = (await c.env.DB.prepare(g.sql)
      .bind(...g.params)
      .first()) as Record<string, unknown> | null;
    const serialized = row ? serializeEntityRow(row) : null;
    await syncOfferCache(c, name, serialized);
    return c.json({ ok: true, row: serialized }, 201);
  });

  r.put("/:id", async (c) => {
    const body = await readObject(c);
    if (!body) return c.json({ ok: false, status: 400, error: "JSON object body required" }, 400);
    const parsed = def.schema.safeParse(body);
    if (!parsed.success) return validationError(c, parsed.error.issues);

    const id = c.req.param("id");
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
    // flow 改挂 campaign 时，旧 campaign 的快照也要重建（否则旧列表残留该 flow）。
    let prevFlowCampaign: string | null = null;
    if (name === "flows") {
      const prev = await c.env.DB.prepare("SELECT campaign_id FROM flows WHERE id = ?")
        .bind(id)
        .first<{ campaign_id: string | null }>();
      prevFlowCampaign = prev?.campaign_id ?? null;
    }
    const q = updateEntity(def, id, parsed.data);
    // #104-S1：flows 更新时 body 带 rows 键（数组）→ 同 batch 整组替换行；不带键不动行。
    const parsedRows =
      name === "flows" && Object.prototype.hasOwnProperty.call(body, "rows")
        ? flowRowsSchema.safeParse(body.rows)
        : null;
    if (parsedRows && !parsedRows.success) {
      return validationError(
        c,
        parsedRows.error.issues.map((issue) => ({ ...issue, path: ["rows", ...issue.path] })),
      );
    }
    const flowRows = parsedRows?.success ? parsedRows.data : null;
    if (name === "flows" && parsed.data.direct_url && !validFlowDirectUrl(String(parsed.data.direct_url), c.req.url)) {
      return c.json(
        { ok: false, status: 400, error: "direct_url must be an external HTTPS URL without credentials" },
        400,
      );
    }
    if (
      name === "flows" &&
      inspectFlowSchema({
        directUrl: parsed.data.direct_url as string | null,
        actionType: parsed.data.action_type as string | null,
        rows: flowRows,
      }).conflicts
    ) {
      return c.json({ ok: false, status: 400, error: "direct_url, action_type and rows are mutually exclusive" }, 400);
    }
    const standalone = name === "flows" && Boolean(parsed.data.direct_url || parsed.data.action_type);
    // Omitted rows are retained, so Direct and Action must also check the existing children.
    if (standalone) {
      let hasRows = flowRows != null && flowRows.length > 0;
      if (!hasRows && flowRows == null) {
        const existing = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM flow_schema_rows WHERE flow_id = ?")
          .bind(id)
          .first<{ n: number }>();
        hasRows = Number(existing?.n ?? 0) > 0;
      }
      if (hasRows) {
        return c.json({ ok: false, status: 400, error: "direct_url/action_type and rows are mutually exclusive" }, 400);
      }
    }
    // Keep the check in the UPDATE as well, covering a row insertion after the preflight read.
    const updateSql = standalone ? q.sql + " AND NOT EXISTS (SELECT 1 FROM flow_schema_rows WHERE flow_id = ?)" : q.sql;
    const updateParams = standalone ? [...q.params, id] : q.params;
    let changes = 0;
    try {
      if (flowRows) {
        if (standalone) {
          // Explicit [] clears children before switching to Direct or Action.
          // 同 batch 先删行再守卫更新——守卫在事务内不再看到本批删除的旧行。
          const results = await c.env.DB.batch([
            c.env.DB.prepare(
              "DELETE FROM flow_schema_rows WHERE flow_id = ? AND EXISTS (SELECT 1 FROM flows WHERE id = ? AND archived_at IS NULL)",
            ).bind(id, id),
            c.env.DB.prepare(updateSql).bind(...updateParams),
          ]);
          changes = Number(results[1]?.meta?.changes ?? 0);
        } else {
          const results = await c.env.DB.batch([
            c.env.DB.prepare(updateSql).bind(...updateParams),
            ...flowRowStatements(c, id, flowRows),
          ]);
          changes = Number(results[0]?.meta?.changes ?? 0);
        }
      } else {
        const res = await c.env.DB.prepare(updateSql)
          .bind(...updateParams)
          .run();
        changes = Number(res.meta?.changes ?? 0);
      }
    } catch (e) {
      if (isUniqueError(e)) return c.json({ ok: false, status: 409, error: "unique constraint violated" }, 409);
      throw e;
    }
    if (changes === 0) {
      // #158：守卫 UPDATE 0 行——区分「互斥竞态败者（预检查后并发落地了行）」与 404（不存在/已归档）。
      if (standalone) {
        // Classify by parent liveness only; concurrent row cleanup must not turn a conflict into a false 404.
        const st = await c.env.DB.prepare("SELECT id FROM flows WHERE id = ? AND archived_at IS NULL")
          .bind(id)
          .first<{ id: number }>();
        if (st) {
          return c.json(
            {
              ok: false,
              status: 400,
              error: "direct_url/action_type and rows are mutually exclusive (concurrent write)",
            },
            400,
          );
        }
      }
      return c.json({ ok: false, status: 404, error: "not found" }, 404);
    }

    const g = getEntityById(def, id);
    const row = (await c.env.DB.prepare(g.sql)
      .bind(...g.params)
      .first()) as Record<string, unknown> | null;
    const serialized = row ? serializeEntityRow(row) : null;
    await syncOfferCache(c, name, serialized);
    if (name === "flows" && prevFlowCampaign && prevFlowCampaign !== row?.campaign_id) {
      try {
        await syncCampaignFlows(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, prevFlowCampaign);
      } catch {
        /* KV 故障：TTL 或下次保存重试 */
      }
    }
    return c.json({ ok: true, row: serialized });
  });

  r.delete("/:id", async (c) => {
    const id = c.req.param("id");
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
    if (name === "flows") {
      const prev = await c.env.DB.prepare("SELECT campaign_id FROM flows WHERE id = ?")
        .bind(id)
        .first<{ campaign_id: string | null }>();
      flowCampaign = prev?.campaign_id ?? null;
    }
    const q = archiveEntity(def, id);
    const res = await c.env.DB.prepare(q.sql)
      .bind(...q.params)
      .run();
    if (Number(res.meta?.changes ?? 0) === 0) {
      return c.json({ ok: false, status: 404, error: "not found" }, 404);
    }
    if (name === "offers") {
      try {
        await removeOfferConfig(c.env.DOMAIN_CONFIG_CACHE, id);
      } catch {
        /* KV 故障：TTL 到期后自然失效 */
      }
    } else if (name === "campaigns") {
      try {
        // 墓碑而非删键：点击侧对缺失键 fail-open，直接删会让已签发链接继续跑。
        await tombstoneCampaignConfig(c.env.DOMAIN_CONFIG_CACHE, id);
        await removeCampaignFlows(c.env.DOMAIN_CONFIG_CACHE, id);
      } catch {
        /* KV 故障：TTL 到期后自然失效 */
      }
    } else if (name === "flows") {
      try {
        await syncCampaignFlows(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, flowCampaign);
      } catch {
        /* KV 故障：TTL 到期后自然失效 */
      }
    } else if (name === "landings") {
      try {
        await removeLandingConfig(c.env.DOMAIN_CONFIG_CACHE, id);
      } catch {
        /* KV 故障：TTL 到期后自然失效 */
      }
    }
    return c.json({ ok: true, archived: true });
  });

  return r;
}
