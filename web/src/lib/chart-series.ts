import type { Bucket, TimeSeriesPoint } from "./report";

function ordinal(value: string, bucket: Bucket): number {
  if (bucket === "weekday") return Number(value);
  const match = /^(\d{4})-(\d{2})(?:-(\d{2}))?(?:[ T](\d{2}))?/.exec(value);
  if (!match) return NaN;
  const [, year, month, day = "1", hour = "0"] = match;
  if (bucket === "month") return Number(year) * 12 + Number(month) - 1;
  return (
    Date.UTC(Number(year), Number(month) - 1, Number(day), bucket === "hour" ? Number(hour) : 0) /
    (bucket === "hour" ? 3600_000 : 86400_000)
  );
}

function bucketKey(index: number, bucket: Bucket): string {
  if (bucket === "weekday") return String(index);
  if (bucket === "month") return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
  const iso = new Date(index * (bucket === "hour" ? 3600_000 : 86400_000)).toISOString();
  return bucket === "hour" ? iso.slice(0, 19).replace("T", " ") : iso.slice(0, 10);
}

/** Fill each API UTC bucket before comparison alignment, including empty window edges. */
export function fillChartBuckets(
  points: TimeSeriesPoint[],
  bucket: Bucket,
  sinceIso?: string,
  untilIso?: string,
): TimeSeriesPoint[] {
  const entries = points
    .map((point) => [ordinal(point.bucket, bucket), point] as const)
    .filter(([key]) => Number.isFinite(key));
  const byBucket = new Map(entries);
  const bound = (iso: string, end: boolean) => ordinal(new Date(Date.parse(iso) - (end ? 1 : 0)).toISOString(), bucket);
  const start = bucket === "weekday" ? 1 : sinceIso ? bound(sinceIso, false) : Math.min(...byBucket.keys());
  const end = bucket === "weekday" ? 7 : untilIso ? bound(untilIso, true) : Math.max(...byBucket.keys());
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > 10_000) return points;
  return Array.from({ length: end - start + 1 }, (_, offset) => {
    const index = start + offset;
    return (
      byBucket.get(index) ?? {
        name: "",
        bucket: bucketKey(index, bucket),
        clicks: 0,
        uniques: 0,
        cost: 0,
        conversions: 0,
        sales: 0,
        leads: 0,
        rejected: 0,
        cpc: 0,
        offers: 0,
        revenue: 0,
        payout: 0,
        profit: 0,
        cr: 0,
        epc: 0,
        roi: 0,
      }
    );
  });
}
