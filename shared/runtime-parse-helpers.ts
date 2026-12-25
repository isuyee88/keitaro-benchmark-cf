/**
 * Lightweight zero-Zod runtime validation primitives shared by Worker A data-plane parsers.
 *
 * @module shared/runtime-parse-helpers
 */

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

export function parseJsonObjectInput(raw: unknown): Record<string, unknown> | null {
  if (raw == null || raw === "") return null;
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return isPlainObject(value) ? value : null;
}

export function readStrField(raw: unknown, fallback: string, max: number, min = 0, trim = true): string | null {
  if (raw === undefined) return fallback;
  if (typeof raw !== "string") return null;
  const s = trim ? raw.trim() : raw;
  return s.length >= min && s.length <= max ? s : null;
}

export function readRequiredStr(raw: unknown, min: number, max: number, trim = true): string | null {
  if (typeof raw !== "string") return null;
  const s = trim ? raw.trim() : raw;
  return s.length >= min && s.length <= max ? s : null;
}

export function readNullableStr(raw: unknown, max: number, min = 0, trim = false): string | null | undefined {
  if (raw === undefined || raw === null) return null;
  const s = readRequiredStr(raw, min, max, trim);
  return s === null ? undefined : s;
}

export function readBoolField(raw: unknown, fallback: boolean): boolean | null {
  if (raw === undefined) return fallback;
  return typeof raw === "boolean" ? raw : null;
}

export function readIntField(raw: unknown, fallback: number, min: number, max: number): number | null {
  if (raw === undefined) return fallback;
  return typeof raw === "number" && Number.isInteger(raw) && raw >= min && raw <= max ? raw : null;
}

export function readEnumField<T extends string>(raw: unknown, allowed: ReadonlySet<string>, fallback: T): T | null {
  if (raw === undefined) return fallback;
  return typeof raw === "string" && allowed.has(raw) ? (raw as T) : null;
}

export function readRequiredEnum<T extends string>(raw: unknown, allowed: ReadonlySet<string>): T | null {
  return typeof raw === "string" && allowed.has(raw) ? (raw as T) : null;
}

export function readNullableEnum<T extends string>(raw: unknown, allowed: ReadonlySet<string>): T | null | undefined {
  if (raw === undefined || raw === null) return null;
  return typeof raw === "string" && allowed.has(raw) ? (raw as T) : undefined;
}

export function readTypedArray<T>(
  raw: unknown,
  minItems: number,
  maxItems: number,
  itemParser: (item: unknown) => T | null,
  defaultEmpty = true,
): T[] | null {
  if (raw === undefined) return defaultEmpty && minItems === 0 ? [] : null;
  if (!Array.isArray(raw) || raw.length < minItems || raw.length > maxItems) return null;
  const out: T[] = [];
  for (const item of raw) {
    const parsed = itemParser(item);
    if (parsed === null) return null;
    out.push(parsed);
  }
  return out;
}

export function allPresent(values: readonly unknown[]): boolean {
  return values.every((v) => v !== null && v !== undefined);
}
