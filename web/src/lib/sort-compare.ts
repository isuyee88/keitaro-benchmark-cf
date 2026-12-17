/**
 * @module web/src/lib/sort-compare
 * Shared numeric-aware, null-last, stable cell comparator for tables and grids.
 */

const FORMATTED_NUMBER_RE = /^([+-]?)[$€£¥]?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?%?$/;

/**
 * Extracts a finite number from raw numbers or formatted numeric strings
 * (e.g. `"1,234"`, `"-$12.50"`, `"12.3%"`), returning `null` for non-numeric text or non-finite values.
 */
export function parseSortableNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "-" || trimmed === "—") return null;

  // Handle currency-before-sign like "$-12.50" as well as "-$12.50"
  const normalized = trimmed.replace(/^([$€£¥])\s*([+-])/, "$2$1");
  const match = FORMATTED_NUMBER_RE.exec(normalized);
  if (!match) return null;

  const [, sign, intPart, fracPart] = match;
  const num = Number(`${sign}${intPart.replace(/,/g, "")}${fracPart ? `.${fracPart}` : ""}`);
  return Number.isFinite(num) ? num : null;
}

/** Returns true when a cell value should be treated as missing and sorted last. */
export function isMissingSortValue(value: unknown): boolean {
  if (value == null) return true;
  if (typeof value === "number") return !Number.isFinite(value);
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed === "" || trimmed === "-" || trimmed === "—";
  }
  return false;
}

/**
 * Compares two cell values with:
 * - missing/non-finite values always sorted last regardless of direction
 * - numeric comparison for finite numbers and formatted numeric strings
 * - `localeCompare` fallback for text
 */
export function compareSortValues(a: unknown, b: unknown, direction: "asc" | "desc" = "asc"): number {
  const aMissing = isMissingSortValue(a);
  const bMissing = isMissingSortValue(b);
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;

  const factor = direction === "desc" ? -1 : 1;
  const numA = parseSortableNumber(a);
  const numB = parseSortableNumber(b);
  if (numA !== null && numB !== null) {
    return (numA - numB) * factor;
  }
  return String(a).localeCompare(String(b)) * factor;
}
