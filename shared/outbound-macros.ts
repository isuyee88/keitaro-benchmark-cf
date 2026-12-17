/**
 * @module shared/outbound-macros
 * Supported outbound URL macro tokens and template validation.
 */
// shared/outbound-macros.ts —— Outbound Tracking Link macro catalog and renderer.
// A macro is an inbound canonical key (shared with the inbound alias table). When placed in the
// outbound Tracking Link the traffic source substitutes the literal {macro} placeholder with a
// per-click value, mirroring Keitaro's outbound macro builder. Pure functions, no bindings.
import { INBOUND_PARAMETER_KEYS } from "./inbound-parameters";

/** Canonical macro keys available for outbound Tracking Links. */
export const OUTBOUND_MACRO_KEYS: readonly string[] = INBOUND_PARAMETER_KEYS;

/** First sub ID key, used to split the catalog into base params and Sub ID params. */
export const OUTBOUND_SUBID_FIRST_KEY = "sub_id_1" as const;

const outboundKeySet = new Set<string>(OUTBOUND_MACRO_KEYS);

/** Validation result for outbound URL macro placeholders. */
export type OutboundMacroValidation =
  { ok: true; macros: string[] } | { ok: false; reason: "invalid_outbound_macro" | "duplicate_outbound_macro" };

/** Validate a user-selected macro list against the canonical catalog. */
export function validateOutboundMacros(input: unknown): OutboundMacroValidation {
  if (input == null) return { ok: true, macros: [] };
  if (!Array.isArray(input) || input.length > OUTBOUND_MACRO_KEYS.length) {
    return { ok: false, reason: "invalid_outbound_macro" };
  }
  const macros: string[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    if (typeof item !== "string" || !outboundKeySet.has(item)) {
      return { ok: false, reason: "invalid_outbound_macro" };
    }
    if (seen.has(item)) return { ok: false, reason: "duplicate_outbound_macro" };
    seen.add(item);
    macros.push(item);
  }
  return { ok: true, macros };
}

/** Literal macro placeholder a traffic source expands, e.g. keyword -> {keyword}. */
export function outboundMacroPlaceholder(name: string): string {
  return `{${name}}`;
}

/** Build the query string (macro=name) without URL-encoding the braces traffic sources expand. */
export function buildOutboundMacroQuery(macros: readonly string[]): string {
  const validated = validateOutboundMacros(macros);
  if (!validated.ok) throw new Error(`invalid outbound macros: ${validated.reason}`);
  return validated.macros.map((key) => `${key}=${outboundMacroPlaceholder(key)}`).join("&");
}

/** Append selected macro query params to a tracking base URL, preserving literal braces. */
export function renderOutboundTrackingLink(baseUrl: string, macros: readonly string[]): string {
  const validated = validateOutboundMacros(macros);
  if (!validated.ok) throw new Error(`invalid outbound macros: ${validated.reason}`);

  const fragmentIndex = baseUrl.indexOf("#");
  const withoutFragment = fragmentIndex === -1 ? baseUrl : baseUrl.slice(0, fragmentIndex);
  const fragment = fragmentIndex === -1 ? "" : baseUrl.slice(fragmentIndex);
  const existingKeys = new Set(new URL(withoutFragment).searchParams.keys());
  const selected = validated.macros.filter((key) => !existingKeys.has(key));
  const query = buildOutboundMacroQuery(selected);
  if (!query) return baseUrl;
  return `${withoutFragment}${withoutFragment.includes("?") ? "&" : "?"}${query}${fragment}`;
}
