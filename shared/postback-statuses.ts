/**
 * @module shared/postback-statuses
 * Postback status alias normalization and traffic-source status scope parsing.
 */
/** Existing outbound status choices; custom Conversion Types have a separate policy.
 * #348（A1 #21）：补 rebill（续费转化，Keitaro 有独立 metric；OpenAPI metrics 含 rebills）。
 * 保留 new：存量转化行的「未确认」态仍在使用，移除属独立决策（expand-only）。 */
export const POSTBACK_STATUSES = [
  "new",
  "sale",
  "lead",
  "rejected",
  "trash",
  "registration",
  "deposit",
  "rebill",
] as const;

/** Parsed traffic-source postback status filter scope. */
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
