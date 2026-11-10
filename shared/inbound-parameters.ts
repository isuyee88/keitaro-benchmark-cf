export const INBOUND_PARAMETER_KEYS: readonly string[] = Object.freeze([
  "keyword",
  "cost",
  "currency",
  "external_id",
  "creative_id",
  "ad_campaign_id",
  "source",
  ...Array.from({ length: 30 }, (_, i) => `sub_id_${i + 1}`),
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
  if (typeof input !== "object" || Array.isArray(input) || Object.keys(input).length > 37) return fail();
  const entries: Array<[string, string[]]> = [];
  for (const [key, raw] of Object.entries(input)) {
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
