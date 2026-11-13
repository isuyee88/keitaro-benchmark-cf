/** Values keys retain their stored spelling and case; the last valid duplicate wins. */
export interface OfferLandingMetadata {
  offerName?: string;
  offerValues?: Readonly<Record<string, string>>;
}

function valueEntries(rows: unknown): [string, string][] {
  if (!Array.isArray(rows) || rows.length > 50) return [];
  return rows.flatMap((row: unknown) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return [];
    const { name, value } = row as Record<string, unknown>;
    if (
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 100 ||
      typeof value !== "string" ||
      value.length > 2048
    )
      return [];
    return [[name, value] as [string, string]];
  });
}

/** Revalidate legacy/direct D1 writes before publication or actual-Offer selection. */
export function offerLandingMetadata(row: { name?: unknown; values_json?: unknown }): OfferLandingMetadata {
  let rows = row.values_json;
  if (typeof rows === "string") {
    if (rows.length > 20_000) rows = null;
    else {
      try {
        rows = JSON.parse(rows);
      } catch {
        rows = null;
      }
    }
  }
  return {
    offerName: typeof row.name === "string" && row.name.length <= 200 ? row.name : "",
    offerValues: Object.fromEntries(valueEntries(rows)),
  };
}

/** KV snapshots may predate the projection; never inherit stale or malformed metadata. */
export function normalizeOfferLandingMetadata(value: OfferLandingMetadata): OfferLandingMetadata {
  const entries =
    value.offerValues && typeof value.offerValues === "object" && !Array.isArray(value.offerValues)
      ? Object.entries(value.offerValues)
      : [];
  return {
    offerName: typeof value.offerName === "string" && value.offerName.length <= 200 ? value.offerName : "",
    offerValues: Object.fromEntries(valueEntries(entries.map(([name, entry]) => ({ name, value: entry })))),
  };
}
