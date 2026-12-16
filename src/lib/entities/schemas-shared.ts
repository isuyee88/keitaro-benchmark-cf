/**
 * @module entities/schemas-shared
 * @description Shared Zod field primitives and JSON-column validators used across entity schemas.
 */
import { z } from "zod";
import { parseInboundAliases } from "../../../shared/flow-filters";
import { POSTBACK_STATUSES } from "../../../shared/postback-statuses";
import { LIST_RULE_TYPES, ruleError, type ListRule } from "../list-rules";
import { isAllowedOutboundPostbackUrlTemplate, MAX_POSTBACK_TARGETS } from "../outbound-url";

/** Nullable foreign-key reference ID string (1..128 chars). */
export const idRef = z.string().trim().min(1).max(128).nullable().default(null);

/** Optional entity notes text (max 2000 chars). */
export const notes = z.string().trim().max(2000).nullable().default(null);

/** Required entity display name (1..200 chars). */
export const name = z.string().trim().min(1).max(200);

/** Standard active/paused/archived lifecycle status. */
export const status = z.enum(["active", "paused", "archived"]).default("active");

/** SQLite integer boolean (0 | 1), defaulting to 0. */
export const bool01 = z.union([z.literal(0), z.literal(1)]).default(0);

/** SQLite integer boolean (0 | 1), defaulting to 1. */
export const bool01On = z.union([z.literal(0), z.literal(1)]).default(1);

/** Inbound parameter alias mapping JSON string (or object coerced to JSON). */
export const inboundParameters = z.preprocess(
  (value) => (value !== null && typeof value === "object" && !Array.isArray(value) ? JSON.stringify(value) : value),
  z
    .string()
    .trim()
    .max(20000)
    .nullable()
    .default(null)
    .refine((value) => {
      if (!value) return true;
      try {
        return parseInboundAliases(JSON.parse(value)).ok;
      } catch {
        return false;
      }
    }, "inbound_parameters must map canonical parameter names to safe query parameter aliases"),
);

/**
 * Creates a nullable public HTTP(S) postback URL template validator.
 *
 * @returns Zod schema validating optional outbound postback URL templates.
 */
export const postbackUrl = () =>
  z
    .string()
    .trim()
    .max(2048)
    .nullable()
    .default(null)
    .refine(
      (v) => v == null || v === "" || isAllowedOutboundPostbackUrlTemplate(v),
      "must be a public http(s) callback URL without credentials or a custom port",
    );

/**
 * Creates a validator for structured `[{name, value}]` JSON row arrays.
 * Rejects duplicate row names to avoid silent last-wins configuration loss.
 *
 * @param opts - Optional validation flags (`urlValues` enforces public HTTP(S) URLs in `value`).
 * @returns Zod schema validating nullable JSON string arrays of `{name, value}` rows.
 */
export const jsonRows = (opts: { urlValues?: boolean } = {}) =>
  z
    .string()
    .trim()
    .max(20000)
    .nullable()
    .default(null)
    .refine(
      (v) => {
        if (v == null || v === "") return true;
        try {
          const o = JSON.parse(v);
          return (
            Array.isArray(o) &&
            o.length <= 50 &&
            o.every(
              (r) =>
                r &&
                typeof r === "object" &&
                typeof r.name === "string" &&
                r.name.trim().length > 0 &&
                r.name.length <= 100 &&
                typeof r.value === "string" &&
                r.value.length <= 2048 &&
                (!opts.urlValues || r.value === "" || isAllowedOutboundPostbackUrlTemplate(r.value)),
            )
          );
        } catch {
          return false;
        }
      },
      opts.urlValues
        ? "rows must be JSON array of {name, value: http(s) URL}"
        : "rows must be JSON array of {name, value}",
    )
    .superRefine((v, ctx) => {
      if (v == null || v === "") return;
      try {
        const o: unknown = JSON.parse(v);
        if (!Array.isArray(o)) return;
        const seen = new Map<string, number>();
        for (let i = 0; i < o.length; i++) {
          const rowName = String((o[i] as { name?: unknown } | null)?.name ?? "").trim();
          const prev = seen.get(rowName);
          if (prev !== undefined) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `duplicate row name at row ${i + 1}: "${rowName}" (first seen at row ${prev + 1})`,
            });
          } else {
            seen.set(rowName, i);
          }
        }
      } catch {
        /* 结构合法性由上方 refine 承担 */
      }
    });

function isValidS2SParam(p: unknown): boolean {
  if (!p || typeof p !== "object") return false;
  const q = p as { name?: unknown; value?: unknown };
  return (
    typeof q.name === "string" &&
    q.name.trim().length > 0 &&
    q.name.length <= 100 &&
    typeof q.value === "string" &&
    q.value.length <= 256
  );
}

function isValidS2SBase(name: unknown, value: unknown): boolean {
  if (typeof name !== "string" || name.trim().length === 0 || name.length > 100) return false;
  if (typeof value !== "string" || value.length > 2048) return false;
  return value === "" || isAllowedOutboundPostbackUrlTemplate(value);
}

function isValidS2SStatuses(statuses: unknown): boolean {
  if (statuses === undefined) return true;
  return (
    Array.isArray(statuses) &&
    statuses.length <= POSTBACK_STATUSES.length &&
    statuses.every((s: unknown) => POSTBACK_STATUSES.includes(String(s) as never))
  );
}

function isValidS2SRow(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as { name?: unknown; value?: unknown; method?: unknown; statuses?: unknown; params?: unknown };
  if (!isValidS2SBase(r.name, r.value)) return false;
  if (r.method !== undefined && r.method !== "GET" && r.method !== "POST") return false;
  if (!isValidS2SStatuses(r.statuses)) return false;
  if (r.params !== undefined && (!Array.isArray(r.params) || r.params.length > 20 || !r.params.every(isValidS2SParam)))
    return false;
  return true;
}

/**
 * S2S postback target rows JSON validator (`[{name, value, method?, statuses?, params?}]`).
 */
export const s2sRows = z
  .string()
  .trim()
  .max(20000)
  .nullable()
  .default(null)
  .refine((v) => {
    if (v == null || v === "") return true;
    try {
      const o = JSON.parse(v);
      return Array.isArray(o) && o.length <= MAX_POSTBACK_TARGETS && o.every(isValidS2SRow);
    } catch {
      return false;
    }
  }, "rows must be JSON array of {name, value: http(s) URL, method?, statuses?, params?}");

/**
 * Creates a validator for note-only 2-letter ISO country code JSON arrays (max 100 items, no duplicates).
 *
 * @returns Zod schema validating optional country code list JSON strings.
 */
export function countryList() {
  return z
    .string()
    .trim()
    .max(1200)
    .nullable()
    .default(null)
    .refine((v) => {
      if (v == null || v === "") return true;
      try {
        const o = JSON.parse(v);
        return Array.isArray(o) && o.length <= 100 && o.every((c) => typeof c === "string" && /^[A-Za-z]{2}$/.test(c));
      } catch {
        return false;
      }
    }, "country must be JSON array of 2-letter codes (note-only, targeting via flow filters)")
    .superRefine((v, ctx) => {
      if (v == null || v === "") return;
      try {
        const o: unknown = JSON.parse(v);
        if (!Array.isArray(o)) return;
        const seen = new Set<string>();
        for (let i = 0; i < o.length; i++) {
          const code = String(o[i]).toUpperCase();
          if (seen.has(code)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `country must not contain duplicate codes: "${String(o[i])}" at row ${i + 1}`,
            });
          }
          seen.add(code);
        }
      } catch {
        /* 结构合法性由上方 refine 承担 */
      }
    });
}

/** Blacklist/whitelist JSON array validator (`[{type, value}]`). */
export const listRulesJson = z
  .string()
  .trim()
  .max(20000)
  .nullable()
  .default(null)
  .refine((v) => {
    if (v == null || v === "") return true;
    try {
      const o = JSON.parse(v);
      return (
        Array.isArray(o) &&
        o.every(
          (r) =>
            r &&
            typeof r === "object" &&
            LIST_RULE_TYPES.includes(r.type) &&
            typeof r.value === "string" &&
            ruleError(r as ListRule) === null,
        )
      );
    } catch {
      return false;
    }
  }, "blacklist/whitelist must be JSON array of {type:ip|country|ua|referrer|ip_class, value}");

/** Flow filter configuration JSON string validator (max 32768 chars). */
export const flowFilters = z
  .string()
  .refine((value) => value.length <= 32768, "filters must contain no more than 32768 characters")
  .trim()
  .nullable()
  .default(null);
