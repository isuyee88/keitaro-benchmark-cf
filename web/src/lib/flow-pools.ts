export interface FlowPoolEntry {
  target: string;
  weight: number;
  position: number;
}

export interface FlowPoolDraft {
  landingPool: readonly FlowPoolEntry[];
  offerPool: readonly FlowPoolEntry[];
  revision?: string;
  runtimeRevision?: string;
  allowLegacyAfter?: boolean;
}

export function parseFlowPool(value: unknown, targetKey: "landing_id" | "offer_id"): FlowPoolEntry[] {
  if (!Array.isArray(value)) throw new Error("Complete Landing and Offer pools are required. Reload the Flow.");
  return value.map((entry) => {
    if (!entry || typeof entry !== "object") throw new Error("Invalid pool entry.");
    const row = entry as Record<string, unknown>;
    return {
      target: String(row[targetKey] ?? ""),
      weight: Number(row.weight ?? 100),
      position: Number(row.position ?? 0),
    };
  });
}

export function flowPoolError(rows: readonly FlowPoolEntry[], label: string): string {
  if (rows.length > 50) return `${label} pool allows at most 50 targets.`;
  const targets = rows.map((row) => row.target.trim());
  if (targets.some((target) => !target || target.length > 128)) return `Choose a target for every ${label} pool entry.`;
  if (new Set(targets).size !== targets.length) return `${label} pool targets must be unique.`;
  if (rows.some((row) => !Number.isInteger(row.weight) || row.weight < 0 || row.weight > 10000))
    return `${label} pool weights must be integers from 0 to 10000.`;
  if (rows.some((row) => !Number.isInteger(row.position) || row.position < 0 || row.position > 10000))
    return `${label} pool positions must be integers from 0 to 10000.`;
  return "";
}

export function flowPoolPayload(rows: readonly FlowPoolEntry[], targetKey: "landing_id" | "offer_id") {
  const error = flowPoolError(rows, targetKey === "landing_id" ? "Landing" : "Offer");
  if (error) throw new Error(error);
  return rows.map((row) => ({ [targetKey]: row.target.trim(), weight: row.weight, position: row.position }));
}
