/**
 * src/lib/v1-rollback.ts —— Next-Gen v2 POST /api/v1/revisions/:revisionId/rollback 一键撤销适配器。
 * 严格经 src/infra/db/ 访问 D1，复用 executeIdempotentWrite 保证幂等、Dry-Run 与审计链路。
 */
import { prepareStmt, queryOne, type DbLike } from "../infra/db";
import { parseV1PatchableEntityType, type V1PatchableEntityType } from "./v1-entities";
import { executeIdempotentWrite, type IdempotentWriteOutcome, type WriteEnvelopeHeaders } from "./v1-write-guard";

interface StoredRevisionRow {
  id: string;
  entity_type: string;
  entity_id: string;
  action: string;
  before_json: string | null;
}

export interface V1RevisionRollbackResult {
  revisionId: string;
  entityType: V1PatchableEntityType;
  entityId: string;
  dryRun: boolean;
  restored: Record<string, unknown>;
}

const TABLE_MAP: Record<V1PatchableEntityType, { table: string; stateCol: string; cols: string }> = {
  campaign: { table: "campaigns", stateCol: "state", cols: "CAST(id AS TEXT) AS id, name, state, archived_at" },
  offer: { table: "offers", stateCol: "status", cols: "CAST(id AS TEXT) AS id, name, status AS state, archived_at" },
  flow: { table: "flows", stateCol: "state", cols: "CAST(id AS TEXT) AS id, name, state, archived_at" },
  landing: { table: "landings", stateCol: "state", cols: "CAST(id AS TEXT) AS id, name, state, archived_at" },
};

function buildRestoreSql(entityType: V1PatchableEntityType, entityId: string, beforeObj: Record<string, unknown>) {
  const spec = TABLE_MAP[entityType];
  const sets: string[] = ["archived_at = NULL"];
  const binds: unknown[] = [];
  if (typeof beforeObj.name === "string" && beforeObj.name.trim()) {
    sets.push("name = ?");
    binds.push(beforeObj.name.trim());
  }
  if (typeof beforeObj.state === "string") {
    const isAct = beforeObj.state === "active";
    sets.push(`${spec.stateCol} = ?`);
    binds.push(entityType === "offer" ? (isAct ? "active" : "paused") : isAct ? "active" : "inactive");
  }
  if (entityType !== "flow") {
    sets.push("updated_at = ?");
    binds.push(new Date().toISOString());
  }
  binds.push(entityId);
  return { sql: `UPDATE ${spec.table} SET ${sets.join(", ")} WHERE CAST(id AS TEXT) = ?`, binds };
}

function parseBeforeObject(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function rollbackV1RevisionIdempotent(
  db: DbLike,
  params: { revisionId: string; headers: WriteEnvelopeHeaders; route: string },
): Promise<
  | { status: "not_found" }
  | { status: "unsupported"; reason: string }
  | {
      status: "ok";
      entityType: V1PatchableEntityType;
      entityId: string;
      outcome: IdempotentWriteOutcome<V1RevisionRollbackResult>;
    }
> {
  const revId = params.revisionId.trim();
  const rev = await queryOne<StoredRevisionRow>(
    db,
    "SELECT id, entity_type, entity_id, action, before_json FROM entity_revisions WHERE id = ? LIMIT 1",
    [revId],
  );
  if (!rev) return { status: "not_found" };

  const entityType = parseV1PatchableEntityType(rev.entity_type);
  const beforeObj = parseBeforeObject(rev.before_json);
  if (!entityType || !beforeObj) {
    return { status: "unsupported", reason: "Revision cannot be rolled back automatically" };
  }

  const spec = TABLE_MAP[entityType];
  const current = await queryOne<Record<string, unknown>>(
    db,
    `SELECT ${spec.cols} FROM ${spec.table} WHERE CAST(id AS TEXT) = ? LIMIT 1`,
    [rev.entity_id],
  );
  const { sql, binds } = buildRestoreSql(entityType, rev.entity_id, beforeObj);
  const outcome = await executeIdempotentWrite<V1RevisionRollbackResult>(db, {
    headers: params.headers,
    method: "POST",
    path: params.route,
    payload: { revisionId: revId },
    plan: () => ({
      statusCode: 200,
      responseBody: {
        revisionId: revId,
        entityType,
        entityId: rev.entity_id,
        dryRun: params.headers.dryRun,
        restored: beforeObj,
      },
      statements: [prepareStmt(db, sql, binds)],
      revisions: [
        {
          entityType,
          entityId: rev.entity_id,
          action: "v1_revision_rollback",
          before: current ?? null,
          after: beforeObj,
          actorTrace: `${params.headers.actorTrace}|rb:${revId}`,
        },
      ],
    }),
  });

  return { status: "ok", entityType, entityId: rev.entity_id, outcome };
}
