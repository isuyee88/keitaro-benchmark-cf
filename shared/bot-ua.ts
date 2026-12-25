/**
 * @module shared/bot-ua
 * Literal-only User-Agent bot detection rules shared between editor and runtime.
 */
/** Literal-only UA rules shared by the editor and runtime. No remote regex executes on clicks. */
export interface BotUaRule {
  id: string;
  pattern: string;
  match: "exact" | "prefix" | "contains";
  enabled: boolean;
  category: string;
  source: string;
  comment: string;
}

/** Maximum number of structured bot UA rules permitted in settings. */
export const BOT_UA_RULE_LIMIT = 1000;
/** Maximum UTF-8 byte size for serialized UA rule arrays. */
export const BOT_UA_CATALOG_BYTE_LIMIT = 400_000;
// Two complete snapshots share one audit row. Leave room for other fields and metadata.
/** Maximum UTF-8 byte size for combined bot settings snapshots. */
export const BOT_SETTINGS_BYTE_LIMIT = 500_000;

/**
 * Validates a list of bot UA rules for ID uniqueness, pattern bounds, and size limits.
 * @param rules - Candidate UA rule definitions.
 * @returns Validation error message, or `null` if valid.
 */
export function validateUaRules(rules: readonly BotUaRule[]): string | null {
  if (rules.length > BOT_UA_RULE_LIMIT) return `Use at most ${BOT_UA_RULE_LIMIT} UA rules.`;
  const ids = new Set<string>();
  for (const rule of rules) {
    if (!/^[A-Za-z0-9:_-]{1,100}$/.test(rule.id) || ids.has(rule.id)) return "Rule IDs must be unique.";
    ids.add(rule.id);
    if (!rule.pattern.trim() || rule.pattern.length > 256 || /[\u0000-\u001f\u007f]/.test(rule.pattern))
      return "Patterns must contain 1–256 printable characters.";
    if (!["exact", "prefix", "contains"].includes(rule.match)) return "Choose a supported match type.";
    if (typeof rule.enabled !== "boolean") return "Each rule needs an enabled flag.";
    if (rule.category.length > 100 || rule.source.length > 160 || rule.comment.length > 500)
      return "Category, source or comment is too long.";
  }
  if (new TextEncoder().encode(JSON.stringify(rules)).length > BOT_UA_CATALOG_BYTE_LIMIT)
    return `UA rules must use at most ${BOT_UA_CATALOG_BYTE_LIMIT} UTF-8 bytes.`;
  return null;
}

/** Import only new IDs: local edits and disabled rows survive repeated imports. */
export function mergeUaRules(existing: readonly BotUaRule[], incoming: readonly BotUaRule[]): BotUaRule[] {
  const ids = new Set(existing.map((rule) => rule.id));
  return [
    ...existing,
    ...incoming.filter((rule) => {
      if (ids.has(rule.id)) return false;
      ids.add(rule.id);
      return true;
    }),
  ];
}

/** Explicit import transfers identical legacy entries to the editable catalog. */
export function importUaRules(existing: readonly BotUaRule[], incoming: readonly BotUaRule[], legacy: string) {
  const rules = mergeUaRules(existing, incoming);
  const patterns = new Set(rules.map((rule) => rule.pattern.trim().toLowerCase()));
  const extraSignatures = legacy
    .split(/\r?\n/)
    .filter((line) => !patterns.has(line.trim().toLowerCase()))
    .join("\n");
  return { rules, extraSignatures };
}

/** Campaign caches need matching data, not disabled rows or editor metadata. */
export function routingUaRules(rules: readonly BotUaRule[]): BotUaRule[] {
  return rules.filter((rule) => rule.enabled).map((rule) => ({ ...rule, category: "", source: "", comment: "" }));
}

interface CompiledRules {
  exact: Map<string, BotUaRule>;
  other: Array<{ needle: string; rule: BotUaRule }>;
}

// Cached by immutable config-array identity; old snapshots can be garbage-collected.
const compiled = new WeakMap<readonly BotUaRule[], CompiledRules>();

/**
 * Matches a User-Agent string against enabled literal UA rules (exact, prefix, or contains).
 * @param ua - Incoming User-Agent header value.
 * @param rules - Configured bot UA rules.
 * @returns First matching rule, or `null` if none matched.
 */
export function matchUaRule(ua: string, rules: readonly BotUaRule[] = []): BotUaRule | null {
  if (!ua || rules.length === 0) return null;
  let index = compiled.get(rules);
  if (!index) {
    index = { exact: new Map(), other: [] };
    for (const rule of rules) {
      if (!rule.enabled || !rule.pattern.trim()) continue;
      const needle = rule.pattern.toLowerCase();
      if (rule.match === "exact") {
        if (!index.exact.has(needle)) index.exact.set(needle, rule);
      } else if (rule.match === "prefix" || rule.match === "contains") {
        index.other.push({ needle, rule });
      }
    }
    compiled.set(rules, index);
  }
  const haystack = ua.toLowerCase();
  const exact = index.exact.get(haystack);
  if (exact) return exact;
  for (const { needle, rule } of index.other) {
    if (rule.match === "prefix" ? haystack.startsWith(needle) : haystack.includes(needle)) return rule;
  }
  return null;
}

/** Preserve the original newline-separated substring list alongside the structured catalog. */
export function matchesConfiguredUa(
  ua: string,
  settings: {
    enableUserAgentList: boolean;
    extraSignatures: string;
    uaRules?: readonly BotUaRule[];
  },
): boolean {
  if (!settings.enableUserAgentList || !ua) return false;
  if (matchUaRule(ua, settings.uaRules)) return true;
  if (!settings.extraSignatures.trim()) return false;
  const haystack = ua.toLowerCase();
  return settings.extraSignatures.split(/\r?\n/).some((line) => {
    const needle = line.trim().toLowerCase();
    return needle !== "" && haystack.includes(needle);
  });
}
