import { PROGRESSION_SCHEMA } from "../../shared/progression-constants";

export const MAX_ROLLUP_GROUPS = 1000;

export interface RollupIdentity {
  namespace: string;
  resourceRole: "preview" | "production";
  eventSchema: typeof PROGRESSION_SCHEMA;
  timeAxis: "analytics-engine-timestamp";
  campaignId: string;
  captureGeneration: string;
  hourStartUtc: string;
}

export interface RollupDimensions {
  flowId: string;
  landingId: string;
  actualOfferId: string;
  sourceId: string;
  flowSchemaRevision: string;
  selectionStage: "before" | "after";
  fromLanding: boolean;
}

export interface RollupGroup extends RollupDimensions {
  groupKey: string;
  events: number;
  lpViews: number;
  lpClicks: number;
  offerVisits: number;
}

export interface RollupStatistics {
  elapsed_ms: number;
  rows_read: number;
  bytes_read: number;
}

export interface RollupSource {
  groups: RollupGroup[];
  statistics: RollupStatistics;
  queryCompletedAt: string;
}

export type RollupFailure =
  | "lease_busy"
  | "quota_exhausted"
  | "source_binding_missing"
  | "source_timeout"
  | "source_query_failed"
  | "source_invalid_response"
  | "group_overflow"
  | "write_failed"
  | "row_count_mismatch"
  | "lease_lost"
  | "lease_expired"
  | "deadline_exceeded"
  | "publication_unknown"
  | "invalid_snapshot";

export function isRollupRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isRollupId(value: unknown, optional = false): value is string {
  return typeof value === "string" && ((optional && value === "") || /^[1-9][0-9]{0,19}$/.test(value));
}

export function isRollupRevision(value: unknown): value is string {
  return (
    value === "legacy" ||
    (typeof value === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))
  );
}

/** 身份字段形状校验：10 个字段逐一约束（不推断任何资源/SQL/调用方 scope）。 */
function rollupIdentityShapeOk(value: unknown): value is Record<string, unknown> {
  return !(
    !isRollupRecord(value) ||
    typeof value.namespace !== "string" ||
    value.namespace.length > 128 ||
    !/^(?:synthetic|business):[A-Za-z0-9:_-]+$/.test(value.namespace) ||
    (value.resourceRole !== "preview" && value.resourceRole !== "production") ||
    value.eventSchema !== PROGRESSION_SCHEMA ||
    value.timeAxis !== "analytics-engine-timestamp" ||
    !isRollupId(value.campaignId) ||
    typeof value.captureGeneration !== "string" ||
    !/^[A-Za-z0-9:_-]{1,128}$/.test(value.captureGeneration) ||
    typeof value.hourStartUtc !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/.test(value.hourStartUtc)
  );
}

/** 整点必须可解析且往返一致（防非规范 ISO）。 */
function hourStartCanonical(hourStartUtc: string): boolean {
  const hour = Date.parse(hourStartUtc);
  return Number.isFinite(hour) && new Date(hour).toISOString() === hourStartUtc;
}

/** 代次与命名空间一致：synthetic 仅探针 UUID，business 禁止 probe 前缀。 */
function generationMatchesNamespace(synthetic: boolean, captureGeneration: string): boolean {
  return synthetic
    ? /^probe:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(captureGeneration)
    : !captureGeneration.startsWith("probe:");
}

/** Complete internal identity; no resource, SQL, or caller-selected scope is inferred. */
export function isRollupIdentity(value: unknown): value is RollupIdentity {
  if (!rollupIdentityShapeOk(value)) return false;
  const hourStartUtc = String(value.hourStartUtc);
  if (!hourStartCanonical(hourStartUtc)) return false;
  return generationMatchesNamespace(String(value.namespace).startsWith("synthetic:"), String(value.captureGeneration));
}

/** A canonical JSON tuple avoids delimiter collisions and preserves decimal TEXT IDs. */
export function rollupGroupKey(group: RollupDimensions): string {
  return JSON.stringify([
    group.flowId,
    group.landingId,
    group.actualOfferId,
    group.sourceId,
    group.flowSchemaRevision,
    group.selectionStage,
    group.fromLanding,
  ]);
}
