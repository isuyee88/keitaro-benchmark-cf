import {
  isRollupIdentity,
  MAX_ROLLUP_GROUPS,
  rollupGroupKey,
  type RollupFailure,
  type RollupGroup,
  type RollupIdentity,
  type RollupSource,
  type RollupStatistics,
} from "./progression-rollup-contract";
import { decodeRollupGroups } from "./progression-rollup-query";

export interface RollupLease {
  hourId: string;
  snapshotId: string;
  owner: string;
  fence: number;
}
type Result = { ok: true } | { ok: false; code: RollupFailure };
type Acquisition = { ok: true; lease: RollupLease } | { ok: false; code: RollupFailure };
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const EXPIRES = "strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 seconds')";
const IDENTITY =
  "namespace=? AND resource_role=? AND event_schema=? AND time_axis=? AND campaign_id=? AND capture_generation=? AND hour_start_utc=?";
const CHUNK_SIZE = 50;
const SAFE_FAILURES: ReadonlySet<RollupFailure> = new Set([
  "lease_busy",
  "quota_exhausted",
  "source_binding_missing",
  "source_timeout",
  "source_query_failed",
  "source_invalid_response",
  "group_overflow",
  "write_failed",
  "row_count_mismatch",
  "lease_lost",
  "lease_expired",
  "deadline_exceeded",
  "publication_unknown",
  "invalid_snapshot",
]);
const failure = (code: RollupFailure): { ok: false; code: RollupFailure } => ({ ok: false, code });
const id = (value: unknown) => typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value);
const numeric = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
const canonicalTime = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  const date = Date.parse(value);
  return Number.isFinite(date) && new Date(date).toISOString() === value;
};
function identityValues(scope: RollupIdentity): string[] {
  return [
    scope.namespace,
    scope.resourceRole,
    scope.eventSchema,
    scope.timeAxis,
    scope.campaignId,
    scope.captureGeneration,
    scope.hourStartUtc,
  ];
}
function validLease(lease: RollupLease): boolean {
  return (
    typeof lease?.hourId === "string" &&
    typeof lease.snapshotId === "string" &&
    lease.snapshotId === lease.owner &&
    Number.isSafeInteger(lease.fence) &&
    lease.fence > 0
  );
}
function changed(result: D1Result | undefined): boolean {
  return result?.success === true && result.meta?.changes === 1;
}
function rows(result: D1Result | undefined): Record<string, unknown>[] {
  return result?.success === true && Array.isArray(result.results) ? (result.results as Record<string, unknown>[]) : [];
}

function consistentCounts(events: number, lpViews: number, lpClicks: number, offerVisits: number): boolean {
  const tolerance = Math.max(Number.MIN_VALUE, events * Number.EPSILON * 8);
  return Math.abs(events - lpViews - offerVisits) <= tolerance && lpClicks - offerVisits <= tolerance;
}

/** The two slots are durable per full identity; a failed invocation never refunds one. */
export async function acquireRollup(
  db: D1Database,
  scope: RollupIdentity,
  attempt: 1 | 2,
  workerVersion: string | null,
): Promise<Acquisition> {
  if (!isRollupIdentity(scope) || (attempt !== 1 && attempt !== 2)) return failure("invalid_snapshot");
  const hourId = crypto.randomUUID();
  const snapshotId = crypto.randomUUID();
  const identity = identityValues(scope);
  try {
    const result = await db.batch([
      db
        .prepare(
          `INSERT OR IGNORE INTO progression_rollup_hours
        (id,namespace,resource_role,event_schema,time_axis,campaign_id,capture_generation,hour_start_utc)
        SELECT ?,?,?,?,?,?,?,? WHERE ?=1`,
        )
        .bind(hourId, ...identity, attempt),
      db
        .prepare(
          `UPDATE progression_rollup_hours SET fence=fence+1,lease_owner=?,lease_expires_at=${EXPIRES},latest_attempt_id=?,updated_at=${NOW}
        WHERE ${IDENTITY} AND (lease_owner IS NULL OR lease_expires_at<=${NOW})
        AND NOT EXISTS (SELECT 1 FROM progression_rollup_snapshots s WHERE s.hour_id=progression_rollup_hours.id AND s.diagnostic_slot=?)
        AND (?=1 OR EXISTS (SELECT 1 FROM progression_rollup_snapshots s WHERE s.hour_id=progression_rollup_hours.id AND s.diagnostic_slot=1 AND s.state='published'))`,
        )
        .bind(snapshotId, snapshotId, ...identity, attempt, attempt),
      db
        .prepare(
          `INSERT INTO progression_rollup_snapshots
        (id,hour_id,fence,state,diagnostic_slot,query_started_at,worker_version)
        SELECT ?,id,fence,'building',?,${NOW},? FROM progression_rollup_hours
        WHERE ${IDENTITY} AND lease_owner=? AND latest_attempt_id=? AND lease_expires_at>${NOW}`,
        )
        .bind(snapshotId, attempt, workerVersion, ...identity, snapshotId, snapshotId),
      db
        .prepare(
          `SELECT id AS hour_id,fence,lease_owner,latest_attempt_id,
        EXISTS(SELECT 1 FROM progression_rollup_snapshots s WHERE s.hour_id=progression_rollup_hours.id AND s.diagnostic_slot=?) AS slot_used,
        EXISTS(SELECT 1 FROM progression_rollup_snapshots s WHERE s.hour_id=progression_rollup_hours.id AND s.diagnostic_slot=1 AND s.state='published') AS first_published
        FROM progression_rollup_hours WHERE ${IDENTITY}`,
        )
        .bind(attempt, ...identity),
    ]);
    const row = rows(result[3])[0];
    if (
      changed(result[1]) &&
      changed(result[2]) &&
      row?.lease_owner === snapshotId &&
      row.latest_attempt_id === snapshotId &&
      Number.isSafeInteger(row.fence)
    ) {
      return {
        ok: true,
        lease: { hourId: row.hour_id as string, snapshotId, owner: snapshotId, fence: row.fence as number },
      };
    }
    return failure(
      !row || row.slot_used === 1 || (attempt === 2 && row.first_published !== 1) ? "quota_exhausted" : "lease_busy",
    );
  } catch {
    return failure("write_failed");
  }
}

const OWNED = `EXISTS (SELECT 1 FROM progression_rollup_hours h WHERE h.id=progression_rollup_snapshots.hour_id
  AND h.fence=? AND h.lease_owner=? AND h.latest_attempt_id=? AND h.lease_expires_at>${NOW})`;

/** Source metadata is recorded only once, after complete decoding and before count chunks. */
export async function recordRollupSource(db: D1Database, lease: RollupLease, source: RollupSource): Promise<Result> {
  if (!validLease(lease)) return failure("lease_lost");
  if (!Array.isArray(source?.groups) || source.groups.length > MAX_ROLLUP_GROUPS) return failure("group_overflow");
  const stats = source.statistics;
  if (
    !canonicalTime(source.queryCompletedAt) ||
    !stats ||
    ![stats.elapsed_ms, stats.rows_read, stats.bytes_read].every(numeric)
  )
    return failure("source_invalid_response");
  try {
    const result = await db
      .prepare(
        `UPDATE progression_rollup_snapshots SET expected_group_count=?,query_completed_at=?,elapsed_ms=?,rows_read=?,bytes_read=?
      WHERE id=? AND hour_id=? AND fence=? AND state='building' AND expected_group_count IS NULL AND query_completed_at IS NULL AND ${OWNED}`,
      )
      .bind(
        source.groups.length,
        source.queryCompletedAt,
        stats.elapsed_ms,
        stats.rows_read,
        stats.bytes_read,
        lease.snapshotId,
        lease.hourId,
        lease.fence,
        lease.fence,
        lease.owner,
        lease.snapshotId,
      )
      .run();
    return changed(result) ? { ok: true } : failure("lease_lost");
  } catch {
    return failure("write_failed");
  }
}

/** Reuse the source decoder's complete group semantics, exact totals and finite
 * per-Flow/hour ratios instead of maintaining a weaker second validator. */
function validGroups(groups: RollupGroup[]): boolean {
  if (
    !groups.every(
      (group) => group && typeof group.fromLanding === "boolean" && group.groupKey === rollupGroupKey(group),
    )
  )
    return false;
  return decodeRollupGroups({
    data: groups.map((group) => ({ ...group, fromLanding: group.fromLanding ? 1 : 0 })),
    rows: groups.length,
    statistics: { elapsed_ms: 0, rows_read: 0, bytes_read: 0 },
  }).ok;
}

/** No mutation or retry of existing rows; every insert is fenced by the live building owner. */
export async function writeRollupGroups(
  db: D1Database,
  lease: RollupLease,
  groups: RollupGroup[],
  deadlineAt?: number,
): Promise<Result> {
  if (!validLease(lease)) return failure("lease_lost");
  if (!Array.isArray(groups) || groups.length > MAX_ROLLUP_GROUPS) return failure("group_overflow");
  if (!validGroups(groups)) return failure("source_invalid_response");
  for (let start = 0; start < groups.length; start += CHUNK_SIZE) {
    if (deadlineAt !== undefined && Date.now() >= deadlineAt) return failure("deadline_exceeded");
    try {
      const result = await db.batch(
        groups.slice(start, start + CHUNK_SIZE).map((group) =>
          db
            .prepare(
              `INSERT INTO progression_stats_hourly
        (snapshot_id,group_key,flow_id,landing_id,actual_offer_id,source_id,flow_schema_revision,selection_stage,from_landing,events,lp_views,lp_clicks,offer_visits)
        SELECT s.id,?,?,?,?,?,?,?,?,?,?,?,? FROM progression_rollup_snapshots s JOIN progression_rollup_hours h ON h.id=s.hour_id
        WHERE s.id=? AND s.hour_id=? AND s.fence=? AND s.state='building' AND s.expected_group_count IS NOT NULL
          AND h.fence=s.fence AND h.lease_owner=? AND h.latest_attempt_id=s.id AND h.lease_expires_at>${NOW}`,
            )
            .bind(
              group.groupKey,
              group.flowId,
              group.landingId,
              group.actualOfferId,
              group.sourceId,
              group.flowSchemaRevision,
              group.selectionStage,
              group.fromLanding ? 1 : 0,
              group.events,
              group.lpViews,
              group.lpClicks,
              group.offerVisits,
              lease.snapshotId,
              lease.hourId,
              lease.fence,
              lease.owner,
            ),
        ),
      );
      if (result.length !== Math.min(CHUNK_SIZE, groups.length - start) || !result.every(changed))
        return failure("lease_lost");
    } catch {
      return failure("write_failed");
    }
  }
  return { ok: true };
}

/** CAS pointer, seal header, and inspect the result in one rollback-capable transaction. */
export async function publishRollup(db: D1Database, lease: RollupLease, deadlineAt?: number): Promise<Result> {
  if (!validLease(lease)) return failure("lease_lost");
  if (deadlineAt !== undefined && Date.now() >= deadlineAt) return failure("deadline_exceeded");
  // Inspect the bounded actual immutable candidate before attempting any CAS.
  // Validation of the caller's array alone does not prove persisted rows agree.
  try {
    const candidate = await db
      .prepare(
        `SELECT s.expected_group_count,
      r.group_key AS groupKey,r.flow_id AS flowId,r.landing_id AS landingId,r.actual_offer_id AS actualOfferId,
      r.source_id AS sourceId,r.flow_schema_revision AS flowSchemaRevision,r.selection_stage AS selectionStage,
      r.from_landing AS fromLanding,r.events,r.lp_views AS lpViews,r.lp_clicks AS lpClicks,r.offer_visits AS offerVisits
      FROM progression_rollup_snapshots s JOIN progression_rollup_hours h ON h.id=s.hour_id
      LEFT JOIN progression_stats_hourly r ON r.snapshot_id=s.id
      WHERE s.id=? AND s.hour_id=? AND s.fence=? AND s.state='building' AND s.query_completed_at IS NOT NULL
        AND h.fence=s.fence AND h.lease_owner=? AND h.latest_attempt_id=s.id AND h.lease_expires_at>${NOW}
      ORDER BY r.group_key LIMIT ${MAX_ROLLUP_GROUPS + 1}`,
      )
      .bind(lease.snapshotId, lease.hourId, lease.fence, lease.owner)
      .all<Record<string, unknown>>();
    if (candidate.success !== true || !Array.isArray(candidate.results)) return failure("write_failed");
    const records = candidate.results;
    if (records.length === 0) return failure("lease_lost");
    const stored = records[0].groupKey === null ? [] : records;
    if (stored.length !== records[0].expected_group_count) return failure("row_count_mismatch");
    if (
      stored.length > MAX_ROLLUP_GROUPS ||
      !validGroups(stored.map((row) => ({ ...row, fromLanding: row.fromLanding === 1 })) as unknown as RollupGroup[])
    )
      return failure("source_invalid_response");
  } catch {
    return failure("write_failed");
  }
  if (deadlineAt !== undefined && Date.now() >= deadlineAt) return failure("deadline_exceeded");
  try {
    const result = await db.batch([
      db
        .prepare(
          `UPDATE progression_rollup_hours SET published_snapshot_id=?,lease_owner=NULL,lease_expires_at=NULL,updated_at=${NOW}
        WHERE id=? AND fence=? AND lease_owner=? AND latest_attempt_id=? AND lease_expires_at>${NOW}
          AND EXISTS (SELECT 1 FROM progression_rollup_snapshots s WHERE s.id=? AND s.hour_id=progression_rollup_hours.id
            AND s.fence=progression_rollup_hours.fence AND s.state='building' AND s.query_completed_at IS NOT NULL
            AND s.expected_group_count BETWEEN 0 AND ${MAX_ROLLUP_GROUPS}
            AND s.expected_group_count=(SELECT COUNT(*) FROM progression_stats_hourly r WHERE r.snapshot_id=s.id)
            AND (SELECT COALESCE(SUM(r.events),0) FROM progression_stats_hourly r WHERE r.snapshot_id=s.id) BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
            AND (SELECT COALESCE(SUM(r.lp_views),0) FROM progression_stats_hourly r WHERE r.snapshot_id=s.id) BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
            AND (SELECT COALESCE(SUM(r.lp_clicks),0) FROM progression_stats_hourly r WHERE r.snapshot_id=s.id) BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
            AND (SELECT COALESCE(SUM(r.offer_visits),0) FROM progression_stats_hourly r WHERE r.snapshot_id=s.id) BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
            AND NOT EXISTS (SELECT 1 FROM progression_stats_hourly r WHERE r.snapshot_id=s.id GROUP BY r.flow_id
              HAVING SUM(r.events)>${Number.MAX_SAFE_INTEGER} OR SUM(r.lp_views)>${Number.MAX_SAFE_INTEGER}
                OR SUM(r.lp_clicks)>${Number.MAX_SAFE_INTEGER} OR SUM(r.offer_visits)>${Number.MAX_SAFE_INTEGER})
            AND NOT EXISTS (SELECT 1 FROM progression_stats_hourly r WHERE r.snapshot_id=s.id GROUP BY r.flow_id
              HAVING SUM(r.lp_views)>0 AND SUM(r.lp_clicks)>1.7976931348623157e306*SUM(r.lp_views)))`,
        )
        .bind(lease.snapshotId, lease.hourId, lease.fence, lease.owner, lease.snapshotId, lease.snapshotId),
      db
        .prepare(
          `UPDATE progression_rollup_snapshots SET state='published',published_at=${NOW},finished_at=${NOW}
        WHERE id=? AND hour_id=? AND fence=? AND state='building'
          AND EXISTS (SELECT 1 FROM progression_rollup_hours h WHERE h.id=progression_rollup_snapshots.hour_id
            AND h.fence=? AND h.published_snapshot_id=? AND h.latest_attempt_id=?)`,
        )
        .bind(lease.snapshotId, lease.hourId, lease.fence, lease.fence, lease.snapshotId, lease.snapshotId),
      db
        .prepare(
          `SELECT h.published_snapshot_id,h.fence,h.lease_owner,s.state,s.expected_group_count,
        (SELECT COUNT(*) FROM progression_stats_hourly r WHERE r.snapshot_id=s.id) AS actual_group_count
        FROM progression_rollup_hours h LEFT JOIN progression_rollup_snapshots s ON s.id=? AND s.hour_id=h.id WHERE h.id=?`,
        )
        .bind(lease.snapshotId, lease.hourId),
    ]);
    const row = rows(result[2])[0];
    if (
      changed(result[0]) &&
      changed(result[1]) &&
      row?.published_snapshot_id === lease.snapshotId &&
      row.state === "published" &&
      row.fence === lease.fence
    )
      return { ok: true };
    if (changed(result[0]) || changed(result[1])) return failure("publication_unknown");
    return failure(
      row?.lease_owner === lease.owner &&
        row.fence === lease.fence &&
        row.expected_group_count !== row.actual_group_count
        ? "row_count_mismatch"
        : "lease_lost",
    );
  } catch {
    // A thrown transport error cannot prove that the transaction did not commit.
    return failure("publication_unknown");
  }
}

/** Best effort bounded failure bookkeeping; never turns a real publication into a failure. */
export async function failRollup(db: D1Database, lease: RollupLease, code: RollupFailure): Promise<void> {
  if (!validLease(lease)) return;
  try {
    await db.batch([
      db
        .prepare(
          `UPDATE progression_rollup_snapshots SET state=?,failure_code=?,finished_at=${NOW}
        WHERE id=? AND id=? AND hour_id=? AND fence=? AND state='building'`,
        )
        .bind(
          code === "lease_lost" ? "lost_lease" : "failed",
          code,
          lease.snapshotId,
          lease.owner,
          lease.hourId,
          lease.fence,
        ),
      db
        .prepare(
          `UPDATE progression_rollup_hours SET lease_owner=NULL,lease_expires_at=NULL,updated_at=${NOW}
        WHERE id=? AND fence=? AND lease_owner=? AND latest_attempt_id=?
          AND EXISTS (SELECT 1 FROM progression_rollup_snapshots s WHERE s.id=? AND s.hour_id=progression_rollup_hours.id AND s.state IN ('failed','lost_lease'))`,
        )
        .bind(lease.hourId, lease.fence, lease.owner, lease.snapshotId, lease.snapshotId),
    ]);
  } catch {
    // No retry: the lease expires in DB time, and an unknown commit stays unknown.
  }
}

export interface RollupRead {
  state: "not_published" | "pending" | "published" | "unavailable";
  reason: RollupFailure | null;
  counts: { events: number; lpViews: number; lpClicks: number; offerVisits: number; lpCtr: number | null } | null;
  published: {
    snapshotId: string;
    fence: number;
    groupCount: number;
    queryCompletedAt: string;
    publishedAt: string;
    statistics: RollupStatistics;
    workerVersion: string | null;
  } | null;
  latestAttempt: {
    snapshotId: string;
    fence: number;
    state: string;
    failureCode: string | null;
    finishedAt: string | null;
    leaseExpired: boolean;
  } | null;
  staleDueToLatestAttemptFailure: boolean;
}
const emptyRead = (state: RollupRead["state"], reason: RollupFailure | null = null): RollupRead => ({
  state,
  reason,
  counts: null,
  published: null,
  latestAttempt: null,
  staleDueToLatestAttemptFailure: false,
});

/** One SELECT observes pointer, immutable counts/source and the latest attempt together. */
export async function readRollup(db: D1Database, scope: RollupIdentity, flowId: string): Promise<RollupRead> {
  if (!isRollupIdentity(scope) || !id(flowId)) return emptyRead("unavailable", "invalid_snapshot");
  try {
    const row = await db
      .prepare(
        `WITH current AS (
      SELECT h.id AS hour_id,h.published_snapshot_id,h.latest_attempt_id,
        p.id AS valid_snapshot_id,p.fence AS published_fence,p.expected_group_count,p.query_completed_at,p.published_at,p.elapsed_ms,p.rows_read,p.bytes_read,p.worker_version,
        a.id AS valid_attempt_id,a.fence AS attempt_fence,a.state AS attempt_state,a.failure_code,a.finished_at,
        CASE WHEN a.state='building' AND (h.lease_owner IS NULL OR h.lease_expires_at<=${NOW} OR h.fence<>a.fence OR h.lease_owner<>a.id) THEN 1 ELSE 0 END AS lease_expired
      FROM progression_rollup_hours h
      LEFT JOIN progression_rollup_snapshots p ON p.id=h.published_snapshot_id AND p.hour_id=h.id AND p.state='published'
      LEFT JOIN progression_rollup_snapshots a ON a.id=h.latest_attempt_id AND a.hour_id=h.id
      WHERE ${IDENTITY}
    ), totals AS (
      SELECT COUNT(r.group_key) AS actual_group_count,
        COALESCE(SUM(CASE WHEN r.flow_id=? THEN r.events ELSE 0 END),0) AS events,
        COALESCE(SUM(CASE WHEN r.flow_id=? THEN r.lp_views ELSE 0 END),0) AS lp_views,
        COALESCE(SUM(CASE WHEN r.flow_id=? THEN r.lp_clicks ELSE 0 END),0) AS lp_clicks,
        COALESCE(SUM(CASE WHEN r.flow_id=? THEN r.offer_visits ELSE 0 END),0) AS offer_visits,
        COALESCE(SUM(r.events),0) AS total_events,COALESCE(SUM(r.lp_views),0) AS total_lp_views,
        COALESCE(SUM(r.lp_clicks),0) AS total_lp_clicks,COALESCE(SUM(r.offer_visits),0) AS total_offer_visits
      FROM current c LEFT JOIN progression_stats_hourly r ON r.snapshot_id=c.valid_snapshot_id
    ) SELECT current.*,totals.* FROM current CROSS JOIN totals`,
      )
      .bind(...identityValues(scope), flowId, flowId, flowId, flowId)
      .first<Record<string, unknown>>();
    if (!row) return emptyRead("not_published");
    const result = emptyRead("not_published");
    if (row.latest_attempt_id !== null) {
      if (
        row.valid_attempt_id !== row.latest_attempt_id ||
        !Number.isSafeInteger(row.attempt_fence) ||
        !["building", "published", "failed", "lost_lease"].includes(row.attempt_state as string) ||
        (row.failure_code !== null && !SAFE_FAILURES.has(row.failure_code as RollupFailure))
      )
        return emptyRead("unavailable", "invalid_snapshot");
      result.latestAttempt = {
        snapshotId: row.valid_attempt_id as string,
        fence: row.attempt_fence as number,
        state: row.attempt_state as string,
        failureCode: row.failure_code as string | null,
        finishedAt: row.finished_at as string | null,
        leaseExpired: row.lease_expired === 1,
      };
    }
    const attempt = result.latestAttempt;
    result.staleDueToLatestAttemptFailure = Boolean(
      attempt && (attempt.state === "failed" || attempt.state === "lost_lease" || attempt.leaseExpired),
    );
    if (row.published_snapshot_id === null) {
      if (!attempt) return result;
      result.state = attempt.state === "building" && !attempt.leaseExpired ? "pending" : "unavailable";
      result.reason = attempt.leaseExpired
        ? "lease_expired"
        : attempt.state === "building"
          ? null
          : ((attempt.failureCode as RollupFailure | null) ?? "invalid_snapshot");
      return result;
    }
    const groupCount = row.expected_group_count;
    if (
      row.valid_snapshot_id !== row.published_snapshot_id ||
      !Number.isSafeInteger(groupCount) ||
      (groupCount as number) < 0 ||
      (groupCount as number) > MAX_ROLLUP_GROUPS ||
      groupCount !== row.actual_group_count ||
      !Number.isSafeInteger(row.published_fence) ||
      !canonicalTime(row.query_completed_at) ||
      !canonicalTime(row.published_at) ||
      ![
        row.elapsed_ms,
        row.rows_read,
        row.bytes_read,
        row.events,
        row.lp_views,
        row.lp_clicks,
        row.offer_visits,
        row.total_events,
        row.total_lp_views,
        row.total_lp_clicks,
        row.total_offer_visits,
      ].every(numeric)
    )
      return emptyRead("unavailable", "invalid_snapshot");
    if (
      !consistentCounts(
        row.events as number,
        row.lp_views as number,
        row.lp_clicks as number,
        row.offer_visits as number,
      ) ||
      !consistentCounts(
        row.total_events as number,
        row.total_lp_views as number,
        row.total_lp_clicks as number,
        row.total_offer_visits as number,
      )
    )
      return emptyRead("unavailable", "invalid_snapshot");
    const lpViews = row.lp_views as number,
      lpClicks = row.lp_clicks as number;
    const lpCtr = lpViews === 0 ? null : (100 * lpClicks) / lpViews;
    if (lpCtr !== null && !Number.isFinite(lpCtr)) return emptyRead("unavailable", "invalid_snapshot");
    return {
      ...result,
      state: "published",
      counts: { events: row.events as number, lpViews, lpClicks, offerVisits: row.offer_visits as number, lpCtr },
      published: {
        snapshotId: row.valid_snapshot_id as string,
        fence: row.published_fence as number,
        groupCount: groupCount as number,
        queryCompletedAt: row.query_completed_at,
        publishedAt: row.published_at,
        statistics: {
          elapsed_ms: row.elapsed_ms as number,
          rows_read: row.rows_read as number,
          bytes_read: row.bytes_read as number,
        },
        workerVersion: row.worker_version as string | null,
      },
    };
  } catch {
    return emptyRead("unavailable", "invalid_snapshot");
  }
}
