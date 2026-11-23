/** Sub ID slots supported system-wide (sub_id_1..sub_id_10). */
export const SUB_ID_COUNT = 10;

/** sub_id_11..sub_id_30 were removed; stored data carrying them is dropped on read, never rejected. */
export function isRemovedSubIdKey(key: string): boolean {
  const match = /^sub_id_([1-9]\d?)$/.exec(key);
  return match !== null && Number(match[1]) > SUB_ID_COUNT && Number(match[1]) <= 30;
}

export const INBOUND_PARAMETER_KEYS: readonly string[] = Object.freeze([
  "keyword",
  "cost",
  "currency",
  "external_id",
  "creative_id",
  "ad_campaign_id",
  "source",
  ...Array.from({ length: SUB_ID_COUNT }, (_, i) => `sub_id_${i + 1}`),
]);
export type InboundAliases = Readonly<Record<string, readonly string[]>>;
export type InboundAliasInput = Readonly<Record<string, string | readonly string[]>>;
const inboundKeys = new Set(INBOUND_PARAMETER_KEYS);
const safeParameter = /^[A-Za-z0-9_.~-]{1,64}$/;

export function parseInboundAliases(
  input: unknown,
): { ok: true; aliases: InboundAliases } | { ok: false; reason: "invalid_inbound_aliases" } {
  const fail = () => ({ ok: false, reason: "invalid_inbound_aliases" }) as const;
  if (input === undefined || input === null) return { ok: true, aliases: {} };
  // Raw bound keeps the former 37-slot ceiling so stored rows that still carry removed sub IDs parse.
  if (typeof input !== "object" || Array.isArray(input) || Object.keys(input).length > 37) return fail();
  const entries: Array<[string, string[]]> = [];
  for (const [key, raw] of Object.entries(input)) {
    if (isRemovedSubIdKey(key)) continue;
    if (!inboundKeys.has(key)) return fail();
    const parts =
      typeof raw === "string"
        ? raw
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean)
        : raw;
    if (
      !Array.isArray(parts) ||
      parts.length > 30 ||
      !parts.every(
        (part) =>
          typeof part === "string" &&
          safeParameter.test(part) &&
          !["__proto__", "prototype", "constructor"].includes(part),
      )
    )
      return fail();
    entries.push([key, [...new Set(parts as string[])]]);
  }
  return { ok: true, aliases: Object.fromEntries(entries) };
}
