import { CLICK_COLUMNS, type ClickRow } from "./clicks";
import { CONVERSION_COLUMNS, type ConversionRow } from "./conversions";
import type { LogColumn } from "./log-columns";

export interface LogDetailField {
  key: string;
  label: string;
  value: string;
  state: "available" | "empty" | "not_collected" | "unavailable";
}

// These fields belong to the event itself, not its original visitor context.
const EVENT_KEYS = new Set([
  "clickId",
  "ts",
  "campaignId",
  "flowId",
  "landingId",
  "offerId",
  "sourceId",
  "isUnique",
  "cost",
  "eventType",
  "landingPageId",
  "offerEntityId",
  "trafficSourceId",
  "year",
  "month",
  "day",
  "hour",
]);
const VISITOR_KEYS = new Set([
  ...CLICK_COLUMNS.filter((column) => !EVENT_KEYS.has(column.key)).map((column) => column.key),
  "contextCapturedAt",
]);

/** Explicit readers are the only display surface; never serialize a raw row or context. */
export function buildLogDetails<Row>(
  columns: ReadonlyArray<LogColumn<Row>>,
  row: Row,
  unavailable: ReadonlySet<string> = new Set(),
): LogDetailField[] {
  return columns.map((column) => {
    const identity = { key: column.key, label: column.label };
    if (column.missing) return { ...identity, value: "Not collected", state: "not_collected" };
    if (unavailable.has(column.key)) return { ...identity, value: "Unavailable", state: "unavailable" };
    const raw = column.value(row);
    const value = raw == null || (typeof raw === "number" && !Number.isFinite(raw)) ? "" : String(raw).trim();
    return !value || value === "—"
      ? { ...identity, value: "No value", state: "empty" }
      : { ...identity, value, state: "available" };
  });
}

export const clickDetails = (row: ClickRow) => buildLogDetails(CLICK_COLUMNS, row);
export const conversionDetails = (row: ConversionRow) =>
  buildLogDetails(CONVERSION_COLUMNS, row, row.contextState === "captured" ? new Set() : VISITOR_KEYS);
