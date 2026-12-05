/**
 * src/lib/clicks-export.ts —— #494 / #537 S2 服务端游标分页流式导出（支持 ≥100k 行 CSV / HTML）。
 * 每次游标取一块（500 行）并立即写入 ReadableStream，不把全量结果集常驻 Worker 内存，也不受 D1 2MB 限制。
 */
import type { D1Database } from "@cloudflare/workers-types";
import type { FilterRule } from "../../shared/table-filters";
import { CSV_BOM, csvCell, escapeHtmlCell } from "../../shared/export-format";
import type { Env } from "../types";
import { clickAeDataset } from "./ae-dataset";
import { clickDetailQuery, mapClickRows } from "./clicks";
import { loadEntityLabels, rowEntityLabels } from "./entity-labels";
import { queryReport } from "./report";
import type { resolveClickNetworkFilters } from "./table-filters";

type ClickRow = ReturnType<typeof mapClickRows>[number];
type ClickNetworkFilter = Awaited<ReturnType<typeof resolveClickNetworkFilters>>[number];

export const CLICK_EXPORT_MAX_ROWS = 100_000;
export const CLICK_EXPORT_CHUNK_SIZE = 500;
export type ClickExportFormat = "csv" | "html";

export interface ClickExportQuery {
  environment?: string;
  since: string;
  until?: string;
  before?: string;
  beforeId?: string;
  campaignId?: string;
  offerId?: string;
  country?: string;
  subId?: string;
  idSearch?: string;
  filters: FilterRule[];
  networkFilters: ClickNetworkFilter[];
  format: ClickExportFormat;
  maxRows: number;
}

const HEADERS = [
  "clickId",
  "ts",
  "campaign",
  "campaignId",
  "offer",
  "offerId",
  "flow",
  "flowId",
  "landing",
  "landingId",
  "source",
  "sourceId",
  "subId",
  "country",
  "device",
  "os",
  "browser",
  "isBot",
  "isUnique",
  "cost",
] as const;

type ExportedRow = ClickRow & { labels: ReturnType<typeof rowEntityLabels> };

function rowValues(row: ExportedRow): Array<string | number | boolean> {
  return [
    row.clickId,
    row.ts,
    row.labels.campaign ?? "",
    row.campaignId,
    row.labels.offer ?? "",
    row.offerId,
    row.labels.flow ?? "",
    row.flowId ?? "",
    row.labels.landing ?? "",
    row.landingId ?? "",
    row.labels.source ?? "",
    row.sourceId ?? "",
    row.subId ?? "",
    row.country ?? "",
    row.device ?? "",
    row.os ?? "",
    row.browser ?? "",
    row.isBot,
    row.isUnique,
    row.cost,
  ];
}

function formatChunk(rows: ExportedRow[], format: ClickExportFormat): string {
  if (format === "csv") {
    return rows.map((row) => rowValues(row).map(csvCell).join(",") + "\r\n").join("");
  }
  return rows
    .map(
      (row) =>
        `<tr>${rowValues(row)
          .map((v) => `<td>${escapeHtmlCell(v)}</td>`)
          .join("")}</tr>\n`,
    )
    .join("");
}

function formatPrefix(format: ClickExportFormat): string {
  if (format === "csv") return `${CSV_BOM}${HEADERS.join(",")}\r\n`;
  const th = HEADERS.map((h) => `<th>${escapeHtmlCell(h)}</th>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Clicks Export</title></head><body><table><thead><tr>${th}</tr></thead><tbody>\n`;
}

function formatSuffix(format: ClickExportFormat): string {
  return format === "html" ? "</tbody></table></body></html>\n" : "";
}

export function createClicksExportStream(
  analytics: Env["ANALYTICS_SQL"],
  db: D1Database,
  q: ClickExportQuery,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const dataset = clickAeDataset(q.environment);
  let cursorTs = q.before;
  let cursorId = q.beforeId;
  let written = 0;

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        controller.enqueue(encoder.encode(formatPrefix(q.format)));
        while (written < q.maxRows) {
          const batchLimit = Math.min(CLICK_EXPORT_CHUNK_SIZE, q.maxRows - written);
          const rawRows = await queryReport<Record<string, unknown>>(
            analytics,
            clickDetailQuery({
              dataset,
              sinceISO: q.since,
              beforeISO: cursorTs,
              beforeId: cursorId,
              campaignId: q.campaignId,
              offerId: q.offerId,
              country: q.country,
              subId: q.subId,
              idSearch: q.idSearch,
              filters: q.filters,
              networkFilters: q.networkFilters,
              limit: batchLimit,
              untilISO: q.until,
            }),
          );
          const hasMore = rawRows.length > batchLimit;
          const page = mapClickRows(hasMore ? rawRows.slice(0, batchLimit) : rawRows);
          if (page.length === 0) break;

          const labels = await loadEntityLabels(db, {
            campaigns: page.map((r) => r.campaignId),
            offers: page.map((r) => r.offerId),
            flows: page.map((r) => r.flowId ?? ""),
            landings: page.map((r) => r.landingId ?? ""),
            sources: page.map((r) => r.sourceId ?? ""),
          });
          const enriched: ExportedRow[] = page.map((r) => ({ ...r, labels: rowEntityLabels(labels, r) }));
          controller.enqueue(encoder.encode(formatChunk(enriched, q.format)));
          written += page.length;
          if (!hasMore) break;

          const tail = page[page.length - 1]!;
          cursorTs = tail.ts;
          cursorId = tail.clickId;
        }
        const suffix = formatSuffix(q.format);
        if (suffix) controller.enqueue(encoder.encode(suffix));
        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
  });
}
