/** Existing outbound status choices; custom Conversion Types have a separate policy. */
export const POSTBACK_STATUSES = ["new", "sale", "lead", "rejected", "trash", "registration", "deposit"] as const;

export type SourcePostbackScope = { ok: true; statuses: string[] } | { ok: false };

/** Missing historical scope is unrestricted; malformed explicit scope must never broaden delivery. */
export function readSourcePostbackScope(raw: unknown): SourcePostbackScope {
  if (raw === undefined || raw === null || raw === "") return { ok: true, statuses: [] };
  if (typeof raw !== "string" || raw.length > 512) return { ok: false };
  if (!raw.trim()) return { ok: true, statuses: [] };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      !Array.isArray(parsed) ||
      parsed.length > POSTBACK_STATUSES.length ||
      parsed.some((status) => typeof status !== "string" || !POSTBACK_STATUSES.includes(status as never))
    )
      return { ok: false };
    return { ok: true, statuses: parsed };
  } catch {
    return { ok: false };
  }
}
