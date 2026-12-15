import {
  decodeFlowClickGroups,
  FLOW_CLICK_HOUR_MS,
  FLOW_CLICK_LEDGER_TIMEOUT_MS,
  flowClickDeadline,
  FlowClickLedgerTimeout,
  ledgerFailure,
  ledgerHour,
  ledgerNumber,
  ledgerTime,
  MAX_FLOW_CLICK_GROUPS,
  validFlowClickScope,
  type FlowClickLedgerFailure,
  type FlowClickLedgerScope,
  type FlowClickSource,
} from "./flow-click-ledger-query";
import { executeBatch, prepareStmt } from "../infra/db";

type LedgerDb = Pick<D1Database, "prepare" | "batch">;
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const CHUNK_SIZE = 40; // 84 bindings per statement; at most 29 publication statements.
const SAFE = Number.MAX_SAFE_INTEGER;
interface FlowClickHourLease {
  scope: FlowClickLedgerScope;
  hourKey: string;
  hourStartUtc: string;
  fence: number;
  attemptId: string;
  queryStartedAt: string;
}
export interface FlowClickHourReceipt {
  snapshotId: string;
  fence: number;
  hourStartUtc: string;
  groupCount: number;
  totalClicks: number;
  queryCompletedAt: string;
  publishedAt: string;
}
export interface FlowClickHistory {
  ok: true;
  state: "available" | "partial" | "unavailable";
  counts: ReadonlyMap<string, number> | null;
  coverage: {
    complete: boolean;
    sinceHourUtc: string;
    cutoffUtc: string;
    expectedHours: number;
    coveredHours: number;
    missingHours: number;
  };
  tail: { sinceIso: string; untilIso: string };
}
function resultRows(result: D1Result | undefined): Record<string, unknown>[] | null {
  return result?.success === true && Array.isArray(result.results)
    ? (result.results as Record<string, unknown>[])
    : null;
}

/** Allocate the fence BEFORE reading AE. An older delayed query cannot replace a newer attempt. */
export async function acquireFlowClickHour(
  db: LedgerDb,
  scope: FlowClickLedgerScope,
  hourStartUtc: string,
): Promise<{ ok: true; lease: FlowClickHourLease } | FlowClickLedgerFailure> {
  const hourKey = JSON.stringify([scope.resourceRole, scope.campaignId, hourStartUtc]);
  const attemptId = crypto.randomUUID();
  const queryStartedAt = new Date().toISOString();
  try {
    const result = await executeBatch(db, [
      prepareStmt(
        db,
        `INSERT OR IGNORE INTO flow_click_ledger_hours
        (hour_key,resource_role,campaign_id,hour_start_utc) VALUES (?,?,?,?)`,
        [hourKey, scope.resourceRole, scope.campaignId, hourStartUtc],
      ),
      prepareStmt(
        db,
        `UPDATE flow_click_ledger_hours SET fence=fence+1,latest_attempt_id=?
        WHERE hour_key=? AND fence<${SAFE}`,
        [attemptId, hourKey],
      ),
      prepareStmt(db, "SELECT fence,latest_attempt_id FROM flow_click_ledger_hours WHERE hour_key=?", [hourKey]),
    ]);
    const row = resultRows(result[2])?.[0];
    if (
      result[1]?.success !== true ||
      result[1].meta?.changes !== 1 ||
      !row ||
      row.latest_attempt_id !== attemptId ||
      !Number.isSafeInteger(row.fence) ||
      Number(row.fence) < 1
    )
      return ledgerFailure("write_failed");
    return {
      ok: true,
      lease: { scope: { ...scope }, hourKey, hourStartUtc, fence: Number(row.fence), attemptId, queryStartedAt },
    };
  } catch {
    return ledgerFailure("write_failed");
  }
}

/** Receipt validity is checked again when reading. SQL null becomes zero only after a row-count receipt. */
export const VALID_RECEIPT = `s.id IS NOT NULL AND s.hour_key=h.hour_key AND s.fence<=h.fence
  AND s.group_count=(SELECT COUNT(*) FROM flow_click_ledger_counts v WHERE v.snapshot_id=s.id)
  AND (SELECT COALESCE(SUM(v.clicks),0) FROM flow_click_ledger_counts v WHERE v.snapshot_id=s.id) BETWEEN 0 AND ${SAFE}
  AND ABS(s.total_clicks-(SELECT COALESCE(SUM(v.clicks),0) FROM flow_click_ledger_counts v WHERE v.snapshot_id=s.id))
    <= MAX(1e-8,ABS(s.total_clicks)*1.7763568394002505e-15)`;

/** Header, ALL count rows, publication pointer and acknowledgement are one rollback-capable batch. */
function buildSnapshotInsert(
  db: LedgerDb,
  lease: FlowClickHourLease,
  source: FlowClickSource,
  snapshotId: string,
  queryCompletedAt: string,
): D1PreparedStatement {
  return prepareStmt(
    db,
    `INSERT INTO flow_click_ledger_snapshots
    (id,hour_key,fence,group_count,total_clicks,query_started_at,query_completed_at,published_at,elapsed_ms,rows_read,bytes_read)
    SELECT ?,?,?,?,?,?,?,${NOW},?,?,? FROM flow_click_ledger_hours
    WHERE hour_key=? AND fence=? AND latest_attempt_id=?`,
    [
      snapshotId,
      lease.hourKey,
      lease.fence,
      source.groups.length,
      source.totalClicks,
      lease.queryStartedAt,
      queryCompletedAt,
      source.statistics.elapsed_ms,
      source.statistics.rows_read,
      source.statistics.bytes_read,
      lease.hourKey,
      lease.fence,
      lease.attemptId,
    ],
  );
}

function buildCountInserts(
  db: LedgerDb,
  lease: FlowClickHourLease,
  source: FlowClickSource,
  snapshotId: string,
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  for (let start = 0; start < source.groups.length; start += CHUNK_SIZE) {
    const chunk = source.groups.slice(start, start + CHUNK_SIZE);
    const supplied = chunk
      .map((_, i) => (i === 0 ? "SELECT ? AS flow_id, ? AS clicks" : "SELECT ?, ?"))
      .join(" UNION ALL ");
    statements.push(
      prepareStmt(
        db,
        `INSERT INTO flow_click_ledger_counts (snapshot_id,flow_id,clicks)
      SELECT ?,v.flow_id,v.clicks FROM (${supplied}) v
      WHERE EXISTS (SELECT 1 FROM flow_click_ledger_snapshots WHERE id=? AND hour_key=? AND fence=?)`,
        [snapshotId, ...chunk.flatMap((row) => [row.flowId, row.clicks]), snapshotId, lease.hourKey, lease.fence],
      ),
    );
  }
  return statements;
}

function verifyPublicationOutcome(
  row: Record<string, unknown> | undefined,
  pointerResult: D1Result | undefined,
  lease: FlowClickHourLease,
  source: FlowClickSource,
  snapshotId: string,
): FlowClickLedgerFailure | null {
  if (
    pointerResult?.success !== true ||
    pointerResult.meta?.changes !== 1 ||
    row?.published_snapshot_id !== snapshotId ||
    row.fence !== lease.fence
  )
    return ledgerFailure(row && row.fence !== lease.fence ? "superseded" : "write_failed");
  if (
    row.group_count !== source.groups.length ||
    row.total_clicks !== source.totalClicks ||
    !ledgerTime(row.query_completed_at) ||
    !ledgerTime(row.published_at)
  )
    return ledgerFailure("publication_unknown");
  return null;
}

export async function publishFlowClickHour(
  db: LedgerDb,
  lease: FlowClickHourLease,
  source: FlowClickSource,
): Promise<{ ok: true; receipt: FlowClickHourReceipt } | FlowClickLedgerFailure> {
  const parsed = decodeFlowClickGroups(source.groups);
  if (!parsed || parsed.totalClicks !== source.totalClicks) return ledgerFailure("source_invalid_response");
  const snapshotId = lease.attemptId;
  const queryCompletedAt = new Date().toISOString();
  const statements: D1PreparedStatement[] = [
    buildSnapshotInsert(db, lease, source, snapshotId, queryCompletedAt),
    ...buildCountInserts(db, lease, source, snapshotId),
  ];
  const pointerIndex = statements.length;
  statements.push(
    prepareStmt(
      db,
      `UPDATE flow_click_ledger_hours AS h SET published_snapshot_id=?
      WHERE hour_key=? AND fence=? AND latest_attempt_id=? AND EXISTS (
        SELECT 1 FROM flow_click_ledger_snapshots s WHERE s.id=? AND ${VALID_RECEIPT})`,
      [snapshotId, lease.hourKey, lease.fence, lease.attemptId, snapshotId],
    ),
    prepareStmt(
      db,
      `SELECT h.fence,h.published_snapshot_id,s.group_count,s.total_clicks,s.query_completed_at,s.published_at
      FROM flow_click_ledger_hours h LEFT JOIN flow_click_ledger_snapshots s ON s.id=h.published_snapshot_id
      WHERE h.hour_key=?`,
      [lease.hourKey],
    ),
  );
  try {
    const result = await executeBatch(db, statements);
    const row = resultRows(result.at(-1))?.[0];
    const failure = verifyPublicationOutcome(row, result[pointerIndex], lease, source, snapshotId);
    if (failure) return failure;
    return {
      ok: true,
      receipt: {
        snapshotId,
        fence: lease.fence,
        hourStartUtc: lease.hourStartUtc,
        groupCount: source.groups.length,
        totalClicks: source.totalClicks,
        queryCompletedAt: row!.query_completed_at as string,
        publishedAt: row!.published_at as string,
      },
    };
  } catch {
    // D1 might have committed before a transport failed. Never claim that no receipt exists.
    return ledgerFailure("publication_unknown");
  }
}

type HistoryRange = { sinceHourUtc: string; untilIso: string };
type HistoryParams = { ok: true; cutoffUtc: string; expectedHours: number; bindings: string[]; where: string };

function buildHistoryParams(
  scope: FlowClickLedgerScope,
  range: HistoryRange,
  now: number,
  timeoutMs: number,
): HistoryParams | FlowClickLedgerFailure {
  if (
    !range ||
    !ledgerHour(range.sinceHourUtc) ||
    !ledgerTime(range.untilIso) ||
    !Number.isFinite(now) ||
    Date.parse(range.untilIso) > now ||
    Date.parse(range.sinceHourUtc) > Date.parse(range.untilIso) ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > FLOW_CLICK_LEDGER_TIMEOUT_MS
  )
    return ledgerFailure("invalid_range");
  const cutoffUtc = new Date(
    Math.floor(Date.parse(range.untilIso) / FLOW_CLICK_HOUR_MS) * FLOW_CLICK_HOUR_MS,
  ).toISOString();
  const expectedHours = (Date.parse(cutoffUtc) - Date.parse(range.sinceHourUtc)) / FLOW_CLICK_HOUR_MS;
  return {
    ok: true,
    cutoffUtc,
    expectedHours,
    bindings: [scope.resourceRole, scope.campaignId, range.sinceHourUtc, cutoffUtc],
    where: "h.resource_role=? AND h.campaign_id=? AND h.hour_start_utc>=? AND h.hour_start_utc<?",
  };
}

type HistoryRows = { ok: true; coverageRows: Record<string, unknown>[]; countRows: Record<string, unknown>[] };

async function loadHistoryRows(
  db: LedgerDb,
  params: HistoryParams,
  timeoutMs: number,
): Promise<HistoryRows | FlowClickLedgerFailure> {
  // A single D1 batch makes coverage and aggregates observe the SAME publication pointers.
  try {
    const result = await flowClickDeadline(
      executeBatch(db, [
        prepareStmt(
          db,
          `SELECT COUNT(*) AS observedHours,
        SUM(CASE WHEN ${VALID_RECEIPT} THEN 1 ELSE 0 END) AS coveredHours
        FROM flow_click_ledger_hours h LEFT JOIN flow_click_ledger_snapshots s ON s.id=h.published_snapshot_id
        WHERE ${params.where}`,
          params.bindings,
        ),
        prepareStmt(
          db,
          `SELECT v.flow_id AS flowId,SUM(v.clicks) AS clicks
        FROM flow_click_ledger_hours h JOIN flow_click_ledger_snapshots s ON s.id=h.published_snapshot_id
        JOIN flow_click_ledger_counts v ON v.snapshot_id=s.id WHERE ${params.where} AND ${VALID_RECEIPT}
        GROUP BY v.flow_id ORDER BY v.flow_id LIMIT ${MAX_FLOW_CLICK_GROUPS + 1}`,
          params.bindings,
        ),
      ]),
      timeoutMs,
    );
    const coverageRows = resultRows(result[0]);
    const countRows = resultRows(result[1]);
    if (coverageRows?.length !== 1 || !countRows) return ledgerFailure("history_invalid_response");
    if (countRows.length > MAX_FLOW_CLICK_GROUPS) return ledgerFailure("group_overflow");
    return { ok: true, coverageRows, countRows };
  } catch (error) {
    return ledgerFailure(error instanceof FlowClickLedgerTimeout ? "timeout" : "query_failed");
  }
}

type HistoryCoverage = {
  ok: true;
  observed: number;
  covered: number;
  counts: NonNullable<ReturnType<typeof decodeFlowClickGroups>>;
};

function decodeHistoryCoverage(
  coverageRows: Record<string, unknown>[],
  countRows: Record<string, unknown>[],
  expectedHours: number,
): HistoryCoverage | FlowClickLedgerFailure {
  const coverage = coverageRows[0];
  const observed = ledgerNumber(coverage.observedHours);
  const covered = observed === 0 && coverage.coveredHours === null ? 0 : ledgerNumber(coverage.coveredHours);
  const counts = decodeFlowClickGroups(countRows);
  if (
    observed === null ||
    covered === null ||
    !Number.isSafeInteger(observed) ||
    !Number.isSafeInteger(covered) ||
    observed > expectedHours ||
    covered > observed ||
    !counts ||
    (covered === 0 && counts.groups.length !== 0)
  )
    return ledgerFailure("history_invalid_response");
  return { ok: true, observed, covered, counts };
}

/** Persistent history only. The caller must query the returned disjoint tail from AE once. */
export async function readFlowClickHistory(
  db: LedgerDb | undefined,
  scope: FlowClickLedgerScope,
  range: { sinceHourUtc: string; untilIso: string },
  options: { nowMs?: number; timeoutMs?: number } = {},
): Promise<FlowClickHistory | FlowClickLedgerFailure> {
  if (!validFlowClickScope(scope)) return ledgerFailure("invalid_scope");
  const now = options.nowMs ?? Date.now();
  const timeoutMs = options.timeoutMs ?? FLOW_CLICK_LEDGER_TIMEOUT_MS;
  const params = buildHistoryParams(scope, range, now, timeoutMs);
  if (!params.ok) return params;
  if (typeof db?.prepare !== "function" || typeof db?.batch !== "function") return ledgerFailure("binding_missing");
  const rows = await loadHistoryRows(db, params, timeoutMs);
  if (!rows.ok) return rows;
  const decoded = decodeHistoryCoverage(rows.coverageRows, rows.countRows, params.expectedHours);
  if (!decoded.ok) return decoded;
  const complete = decoded.covered === params.expectedHours;
  return {
    ok: true,
    state: complete ? "available" : decoded.covered > 0 ? "partial" : "unavailable",
    counts: complete ? new Map(decoded.counts.groups.map((row) => [row.flowId, row.clicks])) : null,
    coverage: {
      complete,
      sinceHourUtc: range.sinceHourUtc,
      cutoffUtc: params.cutoffUtc,
      expectedHours: params.expectedHours,
      coveredHours: decoded.covered,
      missingHours: params.expectedHours - decoded.covered,
    },
    tail: { sinceIso: params.cutoffUtc, untilIso: range.untilIso },
  };
}
