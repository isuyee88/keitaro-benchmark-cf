/**
 * Zero-Zod runtime landing conditional routing & A/B variant parser/selector.
 *
 * @module shared/landing-routing-runtime
 */

import { parseFlowFilters } from "./flow-filters";
import { FLOW_ACTION_TYPES, type FlowActionType } from "./flow-schema";
import {
  allPresent,
  isPlainObject,
  readBoolField,
  readEnumField,
  readIntField,
  readNullableEnum,
  readNullableStr,
  readStrField,
  readTypedArray,
} from "./runtime-parse-helpers";

/** Supported landing variant delivery types. */
export const LANDING_VARIANT_TYPES = ["local", "redirect", "action", "preload"] as const;
/** Supported redirect mechanisms for landing routing variants. */
export const LANDING_REDIRECT_TYPES = ["302", "meta", "js", "double_meta", "without_referrer", "middleware"] as const;

export type LandingVariantType = (typeof LANDING_VARIANT_TYPES)[number];
export type LandingRedirectType = (typeof LANDING_REDIRECT_TYPES)[number];

/** Runtime landing routing variant configuration. */
export interface LandingVariant {
  id: string;
  name: string;
  weight: number;
  type: LandingVariantType;
  html: string | null;
  url: string | null;
  redirect_type: LandingRedirectType;
  action_type: FlowActionType | null;
  action_payload: string | null;
  offer_id?: string | null;
  hide_referer?: boolean;
}

/** Runtime conditional landing routing rule. */
export interface LandingRoutingRule {
  id: string;
  name: string;
  enabled: boolean;
  filters: string;
  variants: LandingVariant[];
}

const VARIANT_TYPE_SET: ReadonlySet<string> = new Set(LANDING_VARIANT_TYPES);
const REDIRECT_TYPE_SET: ReadonlySet<string> = new Set(LANDING_REDIRECT_TYPES);
const ACTION_TYPE_SET: ReadonlySet<string> = new Set(FLOW_ACTION_TYPES);

function parseVariantExtras(o: Record<string, unknown>): { offer_id?: string | null; hide_referer?: boolean } | null {
  const offerId = o.offer_id === undefined ? undefined : readNullableStr(o.offer_id, 64);
  if (o.offer_id !== undefined && offerId === undefined) return null;
  if (o.hide_referer !== undefined && typeof o.hide_referer !== "boolean") return null;
  return {
    ...(offerId !== undefined ? { offer_id: offerId } : {}),
    ...(o.hide_referer !== undefined ? { hide_referer: o.hide_referer } : {}),
  };
}

function parseVariant(raw: unknown): LandingVariant | null {
  if (!isPlainObject(raw)) return null;
  const id = readStrField(raw.id, "v1", 64, 1, false);
  const name = readStrField(raw.name, "Variant", 100, 0, true);
  const weight = readIntField(raw.weight, 100, 0, 10_000);
  const type = readEnumField<LandingVariantType>(raw.type, VARIANT_TYPE_SET, "local");
  const html = readNullableStr(raw.html, 524_288);
  const url = readNullableStr(raw.url, 4096);
  const redirectType = readEnumField<LandingRedirectType>(raw.redirect_type, REDIRECT_TYPE_SET, "302");
  const actionType = readNullableEnum<FlowActionType>(raw.action_type, ACTION_TYPE_SET);
  const actionPayload = readNullableStr(raw.action_payload, 65_536);
  const extras = parseVariantExtras(raw);
  if (
    !allPresent([id, name, weight, type, redirectType, extras]) ||
    [html, url, actionType, actionPayload].includes(undefined)
  ) {
    return null;
  }
  return {
    id: id!,
    name: name!,
    weight: weight!,
    type: type!,
    html: html!,
    url: url!,
    redirect_type: redirectType!,
    action_type: actionType!,
    action_payload: actionPayload!,
    ...extras!,
  };
}

function parseRule(raw: unknown): LandingRoutingRule | null {
  if (!isPlainObject(raw)) return null;
  const id = readStrField(raw.id, "r1", 64, 1, false);
  const name = readStrField(raw.name, "Rule", 120, 0, true);
  const enabled = readBoolField(raw.enabled, true);
  const filters = readStrField(raw.filters, "", 32_768, 0, false);
  const variants = readTypedArray(raw.variants, 1, 20, parseVariant, false);
  if (!allPresent([id, name, enabled, filters, variants])) return null;
  if (filters !== "" && !parseFlowFilters(filters!).ok) return null;
  return { id: id!, name: name!, enabled: enabled!, filters: filters!, variants: variants! };
}

/** Parses raw input into validated `LandingRoutingRule[]`, returning `[]` if invalid. */
export function parseLandingRoutingRules(raw: unknown): LandingRoutingRule[] {
  if (raw == null || raw === "") return [];
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  return readTypedArray(value, 0, 30, parseRule, false) ?? [];
}

/** FNV-1a 32-bit 哈希归一化到 [0, 1)，用于访客维度确定性 A/B 分流。 */
export function fnv1aUnitHash(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) / 0x100000000;
}

/** 按权重选取 A/B 变体；`rand` 默认取 Math.random()，单测或确定性分流可注入固定值 [0, 1)。 */
export function pickWeightedVariant(variants: readonly LandingVariant[], rand = Math.random()): LandingVariant | null {
  const active = variants.filter((v) => v.weight > 0);
  if (!active.length) return null;
  const total = active.reduce((sum, v) => sum + v.weight, 0);
  if (total <= 0) return null;
  const clamped = Math.min(0.999999999, Math.max(0, rand));
  let remaining = clamped * total;
  for (const variant of active) {
    remaining -= variant.weight;
    if (remaining < 0) return variant;
  }
  return active[active.length - 1] ?? null;
}
