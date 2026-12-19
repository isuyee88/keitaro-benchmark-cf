/**
 * @module shared/inbound-parameters
 * Inbound click query parameter keys, alias normalization, and validation.
 */
/** Sub ID slots supported system-wide (sub_id_1..sub_id_10). */
export const SUB_ID_COUNT = 10;

/** sub_id_11..sub_id_30 were removed; stored data carrying them is dropped on read, never rejected. */
export function isRemovedSubIdKey(key: string): boolean {
  const match = /^sub_id_([1-9]\d?)$/.exec(key);
  return match !== null && Number(match[1]) > SUB_ID_COUNT && Number(match[1]) <= 30;
}

/** Canonical list of supported inbound click parameter keys. */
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
/** Normalized map from canonical parameter key to accepted query parameter aliases. */
export type InboundAliases = Readonly<Record<string, readonly string[]>>;
/** Raw user-editable map of inbound parameter alias strings or arrays. */
export type InboundAliasInput = Readonly<Record<string, string | readonly string[]>>;
const inboundKeys = new Set(INBOUND_PARAMETER_KEYS);
const safeParameter = /^[A-Za-z0-9_.~-]{1,64}$/;

/**
 * 归一化别名列表的分隔符。
 *
 * 为什么要 NFKC：中文输入法下用户会打出全角逗号 `，`(U+FF0C)、全角字母等。
 * NFKC 会把全角形式折叠成 ASCII（，→ , ，ｓｕｂ→sub），因此这类输入可直接生效，
 * 而不是让整份别名映射校验失败后被静默丢弃（历史事故：一个全角逗号导致 17 个槽位全部失效）。
 * 另外接受中文顿号 `、` 与分号/换行作为分隔符。
 */
function splitAliasList(raw: string): string[] {
  return raw.normalize("NFKC").split(/[,;\n\r]+|、/);
}

/**
 * Parses and validates inbound parameter aliases with NFKC normalization and conflict detection.
 * @param raw - Raw alias mapping input.
 * @returns Validated aliases or error details.
 */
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
        ? splitAliasList(raw)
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
