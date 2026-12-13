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

type GroupDimensions = { dimensions: RollupDimensions; fromLanding: boolean; landingGroup: boolean } | null;

function readGroupDimensions(value: unknown): GroupDimensions {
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
  const fromLanding = value.fromLanding === 1 || value.fromLanding === "1";
  return {
    fromLanding,
    landingGroup: value.actualOfferId === "",
    dimensions: {
      flowId: value.flowId,
      landingId: value.landingId,
      actualOfferId: value.actualOfferId,
      sourceId: value.sourceId,
      flowSchemaRevision: value.flowSchemaRevision,
      selectionStage: value.selectionStage,
      fromLanding,
    },
  };
}

type GroupCounts = { events: number; lpViews: number; lpClicks: number; offerVisits: number } | null;

function readGroupCounts(value: unknown): GroupCounts {
  if (!isRollupRecord(value)) return null;
  const events = numeric(value.events);
  const lpViews = numeric(value.lpViews);
  const lpClicks = numeric(value.lpClicks);
  const offerVisits = numeric(value.offerVisits);
  if (events === null || events === 0 || lpViews === null || lpClicks === null || offerVisits === null) return null;
  return { events, lpViews, lpClicks, offerVisits };
}

function validLandingGroupInvariants(counts: NonNullable<GroupCounts>, dimensions: RollupDimensions): boolean {
  if (dimensions.landingId === "" || dimensions.fromLanding || counts.lpViews === 0) return false;
  return close(counts.events, counts.lpViews) && counts.lpClicks === 0 && counts.offerVisits === 0;
}

function validOfferGroupInvariants(counts: NonNullable<GroupCounts>, dimensions: RollupDimensions): boolean {
  if (dimensions.fromLanding !== (dimensions.landingId !== "") || counts.lpViews !== 0) return false;
  if (counts.offerVisits === 0 || !close(counts.events, counts.offerVisits)) return false;
  return close(counts.lpClicks, dimensions.fromLanding ? counts.offerVisits : 0);
}

function decodeGroup(value: unknown): RollupGroup | null {
  const parsed = readGroupDimensions(value);
  if (!parsed) return null;
  const counts = readGroupCounts(value);
  if (!counts) return null;
  if (!close(counts.events, counts.lpViews + counts.offerVisits)) return null;
  // The complete grouping includes the target and fromLanding dimensions, so a
  // group cannot mix LP and Offer events or only partially count CTA observations.
  const invariant = parsed.landingGroup
    ? validLandingGroupInvariants(counts, parsed.dimensions)
    : validOfferGroupInvariants(counts, parsed.dimensions);
  if (!invariant) return null;
  return {
    ...parsed.dimensions,
    groupKey: rollupGroupKey(parsed.dimensions),
    events: counts.events,
    lpViews: counts.lpViews,
    lpClicks: counts.lpClicks,
    offerVisits: counts.offerVisits,
  };
}

function accumulateTotals(
  totals: ExactTotals,
  flow: ExactTotals,
  group: RollupGroup,
): { next: ExactTotals; nextFlow: ExactTotals } {
  const add = (before: ExactTotals): ExactTotals => ({
    events: before.events + exactUnits(group.events),
    lpViews: before.lpViews + exactUnits(group.lpViews),
    lpClicks: before.lpClicks + exactUnits(group.lpClicks),
    offerVisits: before.offerVisits + exactUnits(group.offerVisits),
  });
  return { next: add(totals), nextFlow: add(flow) };
}

function rollupEnvelopeValid(value: Record<string, unknown>): boolean {
  return (
    Array.isArray(value.data) &&
    Number.isInteger(value.rows) &&
    value.rows === value.data.length &&
    value.data.length <= MAX_ROLLUP_GROUPS + 1 &&
    isRollupRecord(value.statistics)
  );
}

function readRollupStatistics(
  value: Record<string, unknown>,
): { elapsed: number; rowsRead: number; bytesRead: number } | null {
  if (!isRollupRecord(value.statistics)) return null;
  const elapsed = numeric(value.statistics.elapsed_ms);
  const rowsRead = numeric(value.statistics.rows_read);
  const bytesRead = numeric(value.statistics.bytes_read);
  return elapsed === null || rowsRead === null || bytesRead === null ? null : { elapsed, rowsRead, bytesRead };
}

function hasFiniteClickRatio(counts: ExactTotals): boolean {
  return counts.lpViews === 0n || 100n * counts.lpClicks <= MAX_FINITE_INTEGER * counts.lpViews;
}

/** Decode the whole hour before exposing any rows to a writer. Errors are never zero. */
export function decodeRollupGroups(value: unknown): DecodeResult {
  const invalid = (): DecodeResult => ({ ok: false, code: "source_invalid_response" });
  if (!isRollupRecord(value) || !rollupEnvelopeValid(value)) return invalid();
  const envelope = value as { data: unknown[]; rows: number; statistics: Record<string, unknown> };
  const stats = readRollupStatistics(envelope);
  if (!stats) return invalid();
  if (envelope.data.length > MAX_ROLLUP_GROUPS) return { ok: false, code: "group_overflow" };
  const groups: RollupGroup[] = [];
  const keys = new Set<string>();
  let totals = zeroTotals();
  const flowTotals = new Map<string, typeof totals>();
  for (const row of envelope.data) {
    const group = decodeGroup(row);
    if (!group || keys.has(group.groupKey)) return invalid();
    const flow = flowTotals.get(group.flowId) ?? zeroTotals();
    const { next, nextFlow } = accumulateTotals(totals, flow, group);
    if ([...Object.values(next), ...Object.values(nextFlow)].some((units) => units > MAX_TOTAL_UNITS)) return invalid();
    keys.add(group.groupKey);
    groups.push(group);
    totals = next;
    flowTotals.set(group.flowId, nextFlow);
  }
  if (!hasFiniteClickRatio(totals) || [...flowTotals.values()].some((counts) => !hasFiniteClickRatio(counts)))
    return invalid();
  return {
    ok: true,
    groups,
    statistics: { elapsed_ms: stats.elapsed, rows_read: stats.rowsRead, bytes_read: stats.bytesRead },
  };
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
