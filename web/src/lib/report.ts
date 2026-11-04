import { apiFetch } from "./api";

// 与 src/lib/report.ts 的 DIMS 保持一致（后端白名单的镜像）。
export type Dim =
  | "campaignId"
  | "offerId"
  | "flowId"
  | "landingId"
  | "sourceId"
  | "country"
  | "device"
  | "os"
  | "browser";

export const DIMS: Dim[] = [
  "campaignId",
  "offerId",
  "flowId",
  "landingId",
  "sourceId",
  "country",
  "device",
  "os",
  "browser",
];

export const DIM_LABEL: Record<Dim, string> = {
  campaignId: "Campaign",
  offerId: "Offer",
  flowId: "Flow",
  landingId: "Landing",
  sourceId: "Source",
  country: "Country",
  device: "Device",
  os: "OS",
  browser: "Browser",
};

export interface DimensionRow {
  name: string;
  clicks: number;
  uniques: number;
}

/** G7b：时间桶。后端用 toStartOfInterval 分组，白名单 hour|day。 */
export type Bucket = "hour" | "day";

export const BUCKETS: Array<{ key: Bucket; label: string }> = [
  { key: "hour", label: "按小时" },
  { key: "day", label: "按天" },
];

export function isBucket(v: string | null | undefined): v is Bucket {
  return v === "hour" || v === "day";
}

export interface TimeSeriesPoint {
  bucket: string;
  clicks: number;
  uniques: number;
}

interface RawDimensionReport {
  ok: true;
  dim?: Dim;
  since: string;
  bucket?: Bucket | null;
  rows: Array<Record<string, unknown>>;
}

/** 调用 /api/report/over 并把「维度值 + clicks/uniques」归一成图表行。 */
export async function fetchDimensionReport(dim: Dim, sinceIso: string): Promise<DimensionRow[]> {
  const qs = new URLSearchParams({ dim, since_iso: sinceIso });
  const data = await apiFetch<RawDimensionReport>(`/api/report/over?${qs.toString()}`);
  return (data.rows ?? []).map((r) => ({
    name: String(r[dim] ?? "(unknown)"),
    clicks: Number(r.clicks) || 0,
    uniques: Number(r.uniques) || 0,
  }));
}

/**
 * G7b 时间序列：/api/report/over?bucket=hour|day 返回全局时间桶聚合（后端 toStartOfInterval）。
 * 只做字段归一，不在前端重算加权口径。
 */
export async function fetchTimeSeriesReport(bucket: Bucket, sinceIso: string): Promise<TimeSeriesPoint[]> {
  const qs = new URLSearchParams({ bucket, since_iso: sinceIso });
  const data = await apiFetch<RawDimensionReport>(`/api/report/over?${qs.toString()}`);
  return (data.rows ?? [])
    .filter((r) => r.bucket != null)
    .map((r) => ({
      bucket: String(r.bucket),
      clicks: Number(r.clicks) || 0,
      uniques: Number(r.uniques) || 0,
    }))
    .sort((a, b) => a.bucket.localeCompare(b.bucket));
}

export const RANGES = [
  { key: "24h", hours: 24, label: "近 24 小时" },
  { key: "7d", hours: 24 * 7, label: "近 7 天" },
  { key: "30d", hours: 24 * 30, label: "近 30 天" },
] as const;

export type RangeKey = (typeof RANGES)[number]["key"];

export function rangeHours(key: string | null): number {
  return RANGES.find((r) => r.key === key)?.hours ?? 24;
}

// PERF1：时间窗起点按 5 分钟向下取整，让同一窗口的请求共享 URL/查询键，
// 浏览器缓存与后端 KV 才能命中（否则每次进入页面 Date.now() 都不同）。
const SINCE_BUCKET_MS = 5 * 60_000;

export function sinceFromHours(hours: number, now = Date.now()): string {
  const start = now - hours * 3600_000;
  return new Date(Math.floor(start / SINCE_BUCKET_MS) * SINCE_BUCKET_MS).toISOString();
}

export function isDim(v: string | null | undefined): v is Dim {
  return !!v && (DIMS as string[]).includes(v);
}
