import { PROGRESSION_DATASETS } from "../../shared/progression-constants";
import {
  MAX_ROLLUP_GROUPS,
  isRollupId,
  isRollupIdentity,
  isRollupRecord,
  isRollupRevision,
  rollupGroupKey,
  type RollupDimensions,
  type RollupFailure,
  type RollupGroup,
  type RollupIdentity,
  type RollupSource,
  type RollupStatistics,
} from "./progression-rollup-contract";

export const ROLLUP_QUERY_TIMEOUT_MS = 4000;
type DecodeResult =
  | { ok: true; groups: RollupGroup[]; statistics: RollupStatistics }
  | { ok: false; code: "source_invalid_response" | "group_overflow" };
export type RollupSourceRead = { ok: true; source: RollupSource } | { ok: false; code: RollupFailure };

/** Fixed server-side SQL shape. One query; LIMIT bounds output rather than scan cost. */
export function buildRollupQuery(identity: RollupIdentity): AnalyticsSQLQuery {
  if (!isRollupIdentity(identity)) throw new Error("invalid rollup identity");
  return {
    query: `SELECT blob5 AS flowId, blob6 AS landingId, blob7 AS actualOfferId,
  blob8 AS sourceId, blob10 AS flowSchemaRevision,
  blob11 AS selectionStage, double2 AS fromLanding,
  COUNT() AS events,
  SUM(CASE WHEN blob2 = $landingKind THEN 1 ELSE 0 END) AS lpViews,
  SUM(CASE WHEN blob2 = $offerKind AND double2 = 1 THEN 1 ELSE 0 END) AS lpClicks,
  SUM(CASE WHEN blob2 = $offerKind THEN 1 ELSE 0 END) AS offerVisits
FROM events.analyticsEngine."${PROGRESSION_DATASETS[identity.resourceRole]}"
WHERE timestamp >= $since AND timestamp < $until
  AND index1 = $campaignId AND blob1 = $schema AND blob12 = $generation
  AND (blob2 = $landingKind OR blob2 = $offerKind)
  AND blob12 ${identity.namespace.startsWith("synthetic:") ? "LIKE" : "NOT LIKE"} $probePrefix
GROUP BY blob5, blob6, blob7, blob8, blob10, blob11, double2
ORDER BY blob5, blob6, blob7, blob8, blob10, blob11, double2
LIMIT 1001`,
    params: {
      since: identity.hourStartUtc,
      until: new Date(Date.parse(identity.hourStartUtc) + 3_600_000).toISOString(),
      campaignId: identity.campaignId,
      schema: identity.eventSchema,
      generation: identity.captureGeneration,
      landingKind: "landing_view",
      offerKind: "offer_visit",
      probePrefix: "probe:%",
    },
  };
}

function numeric(value: unknown): number | null {
  if (
    typeof value !== "number" &&
    (typeof value !== "string" || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(value))
  )
    return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 && number <= Number.MAX_SAFE_INTEGER ? number : null;
}

function close(left: number, right: number): boolean {
  return Math.abs(left - right) <= Math.max(Number.MIN_VALUE, Math.max(left, right) * Number.EPSILON * 8);
}

// All finite nonnegative doubles are integer multiples of 2^-1074. Summing in
// these units preserves fractions that ordinary addition loses near MAX_SAFE.
// This runs only on the bounded (<=1000 group) cold-path source response.
function exactUnits(value: number): bigint {
  const bytes = new DataView(new ArrayBuffer(8));
  bytes.setFloat64(0, value);
  const bits = bytes.getBigUint64(0);
  const exponent = Number((bits >> 52n) & 0x7ffn);
  const fraction = bits & ((1n << 52n) - 1n);
  return exponent === 0 ? fraction : ((1n << 52n) | fraction) << BigInt(exponent - 1);
}
const MAX_TOTAL_UNITS = BigInt(Number.MAX_SAFE_INTEGER) << 1074n;
const MAX_FINITE_INTEGER = (1n << 1024n) - (1n << 971n);
type ExactTotals = { events: bigint; lpViews: bigint; lpClicks: bigint; offerVisits: bigint };
const zeroTotals = (): ExactTotals => ({ events: 0n, lpViews: 0n, lpClicks: 0n, offerVisits: 0n });

function decodeGroup(value: unknown): RollupGroup | null {
  if (
    !isRollupRecord(value) ||
    !isRollupId(value.flowId) ||
    !isRollupId(value.landingId, true) ||
    !isRollupId(value.actualOfferId, true) ||
    !isRollupId(value.sourceId, true) ||
    !isRollupRevision(value.flowSchemaRevision) ||
    (value.selectionStage !== "before" && value.selectionStage !== "after") ||
    (value.fromLanding !== 0 && value.fromLanding !== 1 && value.fromLanding !== "0" && value.fromLanding !== "1")
  )
    return null;
  const events = numeric(value.events);
  const lpViews = numeric(value.lpViews);
  const lpClicks = numeric(value.lpClicks);
  const offerVisits = numeric(value.offerVisits);
  if (events === null || events === 0 || lpViews === null || lpClicks === null || offerVisits === null) return null;
  const fromLanding = value.fromLanding === 1 || value.fromLanding === "1";
  // The complete grouping includes the target and fromLanding dimensions, so a
  // group cannot mix LP and Offer events or only partially count CTA observations.
  const landingGroup = value.actualOfferId === "";
  if (
    !close(events, lpViews + offerVisits) ||
    (landingGroup
      ? value.landingId === "" ||
        fromLanding ||
        lpViews === 0 ||
        !close(events, lpViews) ||
        lpClicks !== 0 ||
        offerVisits !== 0
      : fromLanding !== (value.landingId !== "") ||
        lpViews !== 0 ||
        offerVisits === 0 ||
        !close(events, offerVisits) ||
        !close(lpClicks, fromLanding ? offerVisits : 0))
  )
    return null;
  const dimensions: RollupDimensions = {
    flowId: value.flowId,
    landingId: value.landingId,
    actualOfferId: value.actualOfferId,
    sourceId: value.sourceId,
    flowSchemaRevision: value.flowSchemaRevision,
    selectionStage: value.selectionStage,
    fromLanding,
  };
  return { ...dimensions, groupKey: rollupGroupKey(dimensions), events, lpViews, lpClicks, offerVisits };
}

/** Decode the whole hour before exposing any rows to a writer. Errors are never zero. */
export function decodeRollupGroups(value: unknown): DecodeResult {
  const invalid = (): DecodeResult => ({ ok: false, code: "source_invalid_response" });
  if (
    !isRollupRecord(value) ||
    !Array.isArray(value.data) ||
    !Number.isInteger(value.rows) ||
    value.rows !== value.data.length ||
    value.data.length > MAX_ROLLUP_GROUPS + 1 ||
    !isRollupRecord(value.statistics)
  )
    return invalid();
  const elapsed = numeric(value.statistics.elapsed_ms);
  const rowsRead = numeric(value.statistics.rows_read);
  const bytesRead = numeric(value.statistics.bytes_read);
  if (elapsed === null || rowsRead === null || bytesRead === null) return invalid();
  if (value.data.length > MAX_ROLLUP_GROUPS) return { ok: false, code: "group_overflow" };
  const groups: RollupGroup[] = [];
  const keys = new Set<string>();
  let totals = zeroTotals();
  const flowTotals = new Map<string, typeof totals>();
  for (const row of value.data) {
    const group = decodeGroup(row);
    if (!group || keys.has(group.groupKey)) return invalid();
    const flow = flowTotals.get(group.flowId) ?? zeroTotals();
    const add = (before: typeof totals) => ({
      events: before.events + exactUnits(group.events),
      lpViews: before.lpViews + exactUnits(group.lpViews),
      lpClicks: before.lpClicks + exactUnits(group.lpClicks),
      offerVisits: before.offerVisits + exactUnits(group.offerVisits),
    });
    const next = add(totals);
    const nextFlow = add(flow);
    if ([...Object.values(next), ...Object.values(nextFlow)].some((units) => units > MAX_TOTAL_UNITS)) return invalid();
    keys.add(group.groupKey);
    groups.push(group);
    totals = next;
    flowTotals.set(group.flowId, nextFlow);
  }
  const finiteRatio = (counts: typeof totals) =>
    counts.lpViews === 0n || 100n * counts.lpClicks <= MAX_FINITE_INTEGER * counts.lpViews;
  if (!finiteRatio(totals) || [...flowTotals.values()].some((counts) => !finiteRatio(counts))) return invalid();
  return { ok: true, groups, statistics: { elapsed_ms: elapsed, rows_read: rowsRead, bytes_read: bytesRead } };
}

class RollupSourceTimeout extends Error {}

/** Local timeout ends the wait; it does not promise backend query cancellation. */
export async function readRollupSource(
  sql: AnalyticsSQLBinding | undefined,
  identity: RollupIdentity,
): Promise<RollupSourceRead> {
  if (!isRollupIdentity(identity)) return { ok: false, code: "source_invalid_response" };
  if (typeof sql?.query !== "function") return { ok: false, code: "source_binding_missing" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result: unknown = await Promise.race([
      sql.query(buildRollupQuery(identity)),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new RollupSourceTimeout()), ROLLUP_QUERY_TIMEOUT_MS);
      }),
    ]);
    const decoded = decodeRollupGroups(result);
    return decoded.ok
      ? {
          ok: true,
          source: {
            groups: decoded.groups,
            statistics: decoded.statistics,
            queryCompletedAt: new Date().toISOString(),
          },
        }
      : decoded;
  } catch (error) {
    return { ok: false, code: error instanceof RollupSourceTimeout ? "source_timeout" : "source_query_failed" };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
