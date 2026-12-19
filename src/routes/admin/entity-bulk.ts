/**
 * @module routes/admin/entity-bulk
 * @description Bulk entity operations (`bulk-group`, `bulk-state`, `bulk-clone`, `bulk-delete`) for admin entity routes.
 */
import type { Context, Hono } from "hono";
import type { Env } from "../../types";
import { executeBatch, executeSql, prepareStmt, queryAll, queryOne } from "../../infra/db";
import { ENTITIES, serializeEntityRow, type EntityDef, type EntityName } from "../../lib/entities";
import { invalidateConfigForEntities, invalidateConfigForEntity } from "../../lib/live-config-cache";
import { guardTargetLifecycle } from "../../lib/target-lifecycle";
import { prepareCampaignActivation } from "../../lib/campaign-lifecycle";
import { archiveEntityObject, createEntityObject } from "./entity-create-archive";
import {
  BULK_BATCH_SIZE,
  BULK_CLONE_ENTITIES,
  BULK_DELETE_ENTITIES,
  BULK_STATE_ENTITIES,
  readObject,
  syncOfferCache,
  targetLifecycleConflict,
  validateBulkIds,
} from "./shared";

interface BulkFailure {
  id: string;
  reason: string;
  references?: { campaignId: string; flowId: string }[];
}

async function resolveTargetConflictFailure(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  id: string,
): Promise<{ ok: false; changed: false; failure: BulkFailure }> {
  if (name === "offers" || name === "landings") {
    const conflict = await targetLifecycleConflict(c, name, id);
    if (conflict) {
      const body = (await conflict.json()) as {
        error?: string;
        references?: { campaignId: string; flowId: string }[];
      };
      return {
        ok: false,
        changed: false,
        failure: {
          id,
          reason: body.error ?? "referenced by active delivery",
          ...(body.references?.length ? { references: body.references } : {}),
        },
      };
    }
  }
  return { ok: false, changed: false, failure: { id, reason: "not found" } };
}

async function applySingleBulkStateRow(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  def: EntityDef,
  id: string,
  row: Record<string, unknown> | undefined,
  state: string,
  column: string,
  now: string,
): Promise<{ ok: boolean; changed: boolean; failure?: BulkFailure }> {
  if (!row) return { ok: false, changed: false, failure: { id, reason: "not found" } };
  if (String(row[column] ?? "") === state) return { ok: true, changed: false };
  const baseQuery = {
    sql: `UPDATE ${def.table} SET ${column} = ?,${name === "offers" ? " status_source = 'manual'," : ""} updated_at = ? WHERE id = ? AND archived_at IS NULL`,
    params: [state, now, id],
  };
  const isPaused = state !== "active";
  const lifecycleQuery =
    isPaused && (name === "offers" || name === "landings")
      ? guardTargetLifecycle(baseQuery, name as "offers" | "landings", id, true)
      : baseQuery;
  let changes: number;
  try {
    changes = (await executeSql(c.env.DB, lifecycleQuery.sql, lifecycleQuery.params)).changes;
  } catch {
    return { ok: false, changed: false, failure: { id, reason: "update failed" } };
  }
  if (changes === 0) return resolveTargetConflictFailure(c, name, id);
  await syncOfferCache(c, name, { ...serializeEntityRow(row), [column]: state });
  return { ok: true, changed: true };
}

async function applyBulkState(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  ids: string[],
  state: string,
): Promise<{ updated: number; failed: BulkFailure[] }> {
  const def = ENTITIES[name];
  const column = name === "offers" || name === "sources" ? "status" : "state";
  const now = new Date().toISOString();
  let updated = 0;
  const failed: BulkFailure[] = [];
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
      const res = await applySingleBulkStateRow(c, name, def, id, byId.get(id), state, column, now);
      if (res.ok) {
        updated += 1;
        if (res.changed) invalidatedIds.push(id);
      } else if (res.failure) failed.push(res.failure);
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

async function applySingleCampaignBulkState(
  c: Context<{ Bindings: Env }>,
  id: string,
  row: Record<string, unknown> | undefined,
  state: string,
  now: string,
): Promise<{ ok: boolean; failure?: { id: string; reason: string } }> {
  if (!row) return { ok: false, failure: { id, reason: "not found" } };
  if (String(row.state ?? "") === state) return { ok: true };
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
      if ("error" in prepared) return { ok: false, failure: { id, reason: prepared.error } };
    } catch {
      return { ok: false, failure: { id, reason: "activation failed" } };
    }
  }
  const res = await executeSql(
    c.env.DB,
    "UPDATE campaigns SET state = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL",
    [state, now, id],
  );
  if (res.changes === 0) return { ok: false, failure: { id, reason: "not found" } };
  await syncOfferCache(c, "campaigns", { ...serializeEntityRow(row), state });
  try {
    await invalidateConfigForEntity(c.env, "campaigns", id, "admin");
  } catch {
    console.warn("[runtime] state bump publication deferred", { entity: "campaigns", id });
  }
  return { ok: true };
}

async function applyCampaignBulkState(c: Context<{ Bindings: Env }>, ids: string[], state: string) {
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
      const out = await applySingleCampaignBulkState(c, id, byId.get(id), state, now);
      if (out.ok) updated += 1;
      else if (out.failure) failed.push(out.failure);
    }
  }
  return c.json({ ok: true, updated, failed });
}

function validateBulkGroupPayload(body: Record<string, unknown> | null): { group?: string; error?: string } {
  if (!body || !Object.prototype.hasOwnProperty.call(body, "group")) {
    return { error: "group is required (string or null)" };
  }
  const rawGroup = body.group;
  if (rawGroup !== null && rawGroup !== undefined && typeof rawGroup !== "string") {
    return { error: "group must be a string or null" };
  }
  const group = typeof rawGroup === "string" ? rawGroup.trim() : "";
  if (typeof rawGroup === "string" && !group) return { error: "group must not be blank (use null to clear)" };
  if (group.length > 200) return { error: "group must be at most 200 chars" };
  return { group };
}

async function handleBulkGroup(c: Context<{ Bindings: Env }>, name: EntityName, def: EntityDef) {
  if (!def.fields.includes("group_name")) {
    return c.json({ ok: false, status: 400, error: `${name} does not support groups` }, 400);
  }
  const body = await readObject(c);
  const idCheck = validateBulkIds(body);
  if (idCheck.error) return c.json({ ok: false, status: 400, error: idCheck.error.error }, 400);
  const groupCheck = validateBulkGroupPayload(body);
  if (groupCheck.error) return c.json({ ok: false, status: 400, error: groupCheck.error }, 400);
  const group = groupCheck.group ?? "";
  if (group) {
    const exists = await queryOne(c.env.DB, "SELECT name FROM groups WHERE name = ? AND archived_at IS NULL", [group]);
    if (!exists) return c.json({ ok: false, status: 404, error: "group not found" }, 404);
  }
  const now = new Date().toISOString();
  let updated = 0;
  const failed: { id: string; reason: string }[] = [];
  for (let i = 0; i < idCheck.ids.length; i += BULK_BATCH_SIZE) {
    const chunk = idCheck.ids.slice(i, i + BULK_BATCH_SIZE);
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
}

async function handleBulkState(c: Context<{ Bindings: Env }>, name: EntityName) {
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
  if (name === "campaigns") return applyCampaignBulkState(c, ids, state);
  const { updated, failed } = await applyBulkState(c, name, ids, state);
  return c.json({ ok: true, updated, failed });
}

async function cloneSingleEntityRow(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  def: EntityDef,
  id: string,
  row: Record<string, unknown> | undefined,
): Promise<{ ok: boolean; reason?: string }> {
  if (!row) return { ok: false, reason: "not found" };
  const clone = { ...row } as Record<string, unknown>;
  delete clone.id;
  delete clone.created_at;
  delete clone.updated_at;
  delete clone.archived_at;
  if (clone.name != null && !def.fields.includes("name")) delete clone.name;
  if (clone.name != null) clone.name = `${String(clone.name ?? id) || def.table} (copy)`;
  try {
    const response = await createEntityObject(c, name, clone);
    if (response.status >= 400) {
      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        issues?: Array<{ message: string }>;
      };
      return {
        ok: false,
        reason: payload.error ?? payload.issues?.[0]?.message ?? `clone failed (${response.status})`,
      };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "clone failed" };
  }
}

async function handleBulkClone(c: Context<{ Bindings: Env }>, name: EntityName, def: EntityDef) {
  if (!BULK_CLONE_ENTITIES.has(name)) {
    return c.json(
      { ok: false, status: 400, error: "bulk-clone is supported for campaigns, offers, landings and sources" },
      400,
    );
  }
  const body = await readObject(c);
  const { ids, error } = validateBulkIds(body);
  if (error) return c.json({ ok: false, status: 400, error: error.error }, 400);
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
      const out = await cloneSingleEntityRow(c, name, def, id, byId.get(id));
      if (out.ok) updated += 1;
      else failed.push({ id, reason: out.reason ?? "clone failed" });
    }
  }
  return c.json({ ok: true, updated, failed });
}

async function handleBulkDelete(c: Context<{ Bindings: Env }>, name: EntityName) {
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
  const failed: BulkFailure[] = [];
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
}

/**
 * Registers `PATCH /bulk-group`, `POST /bulk-state`, `POST /bulk-clone`, and `POST /bulk-delete`
 * on an entity Hono router.
 *
 * @param r - Entity sub-router.
 * @param name - Entity name.
 * @param def - Entity definition.
 */
export function registerEntityBulkRoutes(r: Hono<{ Bindings: Env }>, name: EntityName, def: EntityDef): void {
  r.patch("/bulk-group", (c) => handleBulkGroup(c, name, def));
  r.post("/bulk-state", (c) => handleBulkState(c, name));
  r.post("/bulk-clone", (c) => handleBulkClone(c, name, def));
  r.post("/bulk-delete", (c) => handleBulkDelete(c, name));
}
