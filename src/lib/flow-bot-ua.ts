// Flow-level User-Agent classification. Stored patterns are untrusted configuration.
export interface CustomBotUaPattern {
  pattern: string;
  enabled: boolean;
  comment: string;
}

const MAX_JSON_LENGTH = 20_000;
const MAX_PATTERNS = 100;
const MAX_PATTERN_LENGTH = 500;
const MAX_ALTERNATIVES = 8;
const MAX_UA_LENGTH = 2048;
const SYNTAX = "\\^$|.*+?()[]{}";

interface Alternative {
  literal: string;
  start: boolean;
  end: boolean;
}

/** Small non-backtracking subset of existing regex syntax; unsupported patterns fail closed. */
function parsePattern(pattern: string): Alternative[] | null {
  if (!pattern.trim() || pattern.length > MAX_PATTERN_LENGTH) return null;
  const alternatives: Alternative[] = [];
  let literal = "";
  let start = false;
  let end = false;
  let atStart = true;
  for (let i = 0; i <= pattern.length; i++) {
    const char = pattern[i];
    if (char === undefined || char === "|") {
      if (!literal.trim() || alternatives.length >= MAX_ALTERNATIVES) return null;
      alternatives.push({ literal: literal.toLowerCase(), start, end });
      literal = "";
      start = false;
      end = false;
      atStart = true;
      continue;
    }
    if (char === "^" && atStart) start = true;
    else if (char === "$" && (i === pattern.length - 1 || pattern[i + 1] === "|")) end = true;
    else if (char === "\\") {
      const escaped = pattern[++i];
      if (!escaped || !SYNTAX.includes(escaped)) return null;
      literal += escaped;
    } else if (SYNTAX.includes(char) || char < " " || char > "~") return null;
    else literal += char;
    atStart = false;
  }
  return alternatives;
}

export function isSupportedFlowBotUaPattern(pattern: string): boolean {
  return parsePattern(pattern) !== null;
}

/** Parse existing records without interpreting invalid JSON or logging configured text. */
export function parseFlowBotUaPatterns(raw: string | null | undefined): CustomBotUaPattern[] {
  if (!raw || raw.length > MAX_JSON_LENGTH || !raw.trim()) return [];
  try {
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr) || arr.length > MAX_PATTERNS) return [];
    return arr.filter(
      (item): item is CustomBotUaPattern =>
        item &&
        typeof item === "object" &&
        item.enabled === true &&
        typeof item.pattern === "string" &&
        typeof item.comment === "string",
    );
  } catch {
    return [];
  }
}

/** Match ASCII case-insensitive literals with optional start/end anchors; never execute a regex. */
export function matchesFlowBotUa(ua: string, patterns: CustomBotUaPattern[]): boolean {
  if (!ua || ua.length > MAX_UA_LENGTH || patterns.length > MAX_PATTERNS) return false;
  const haystack = ua.replace(/[A-Z]/g, (char) => char.toLowerCase());
  for (const item of patterns) {
    if (!item.enabled) continue;
    const alternatives = parsePattern(item.pattern);
    if (
      alternatives?.some(({ literal, start, end }) =>
        start && end
          ? haystack === literal
          : start
            ? haystack.startsWith(literal)
            : end
              ? haystack.endsWith(literal)
              : haystack.includes(literal),
      )
    )
      return true;
  }
  return false;
}
