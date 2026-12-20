/**
 * Shared low-level helpers for storage error wrapping, deterministic hashing, macro validation, and offer responses.
 *
 * @module lib/landing-delivery/helpers
 */

import { INBOUND_PARAMETER_KEYS } from "../../../shared/inbound-parameters";
import { hotPathSession } from "../../infra/db";
import { hash32, pickWeightedByHash, sortByPosition } from "../click-flow-select";
import type { CtaDeliveryTokenPayload } from "../cta-token";
import { prepareRuntimeOfferResponse, RuntimeStorageError } from "../independent-runtime";
import { mainSettingsSchema, privacySettingsSchema } from "../settings";
import type { VisitorPairedRow } from "../visitor-binding";
import type { CurrentFlow, DeliveryRuntimeResult, Pair } from "./types";

/** Default `allowCollectingData` flag from privacy settings schema. */
export const defaultPrivacy = privacySettingsSchema.parse({}).allowCollectingData;

/** Default `trackingCookies` flag from main settings schema. */
export const defaultTrackingCookies = mainSettingsSchema.parse({}).trackingCookies;

/** Returns a hot-path D1 session when `withSession` is available on `db`. */
export const primary = (db: D1Database) => (typeof db.withSession === "function" ? hotPathSession(db) : db);

/** Returns a canonical `{ ok: false, reason: "unavailable" }` delivery failure. */
export const unavailable = () => ({ ok: false as const, reason: "unavailable" as const });

/** Executes a D1 read and wraps any thrown error in `RuntimeStorageError`. */
export async function storage<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch {
    throw new RuntimeStorageError("Landing delivery storage unavailable");
  }
}

/** Maps a caught delivery error to `storage_unavailable` or `unavailable`. */
export function failure(error: unknown) {
  return error instanceof RuntimeStorageError
    ? { ok: false as const, reason: "storage_unavailable" as const }
    : unavailable();
}

/** Evaluates a boolean flag from an `app_settings` JSON row with fallback when absent. */
export function settingAllowed(key: string | null, value: unknown, field: string, fallback: boolean): boolean {
  if (key === null) return fallback;
  if (typeof value !== "string" || value.length > 65536) return false;
  try {
    const parsed: unknown = JSON.parse(value);
    return (
      !!parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>)[field] === true
    );
  } catch {
    return false;
  }
}

/** Computes effective privacy, click collection, observation, and cookie-binding flags. */
export function controls(current: CurrentFlow, input: { privacy: boolean; collectClicks: boolean }) {
  const privacy =
    input.privacy && settingAllowed(current.privacy_key, current.privacy_value, "allowCollectingData", defaultPrivacy);
  const collectClicks = input.collectClicks && current.collect_clicks === 1;
  const observe = privacy && collectClicks;
  return {
    privacy,
    collectClicks,
    observe,
    bind: observe && settingAllowed(current.main_key, current.main_value, "trackingCookies", defaultTrackingCookies),
  };
}

/** Computes an unsigned 32-bit FNV-1a hash used for deterministic weighted target selection. */
export function seed(value: string): number {
  return hash32(value);
}

/** Picks a weighted row deterministically from `rows` using `value`. */
export function weighted<T extends { weight: number }>(rows: readonly T[], value: number): T | undefined {
  return pickWeightedByHash(rows, value) ?? undefined;
}

/** Validates and normalizes delivery/runtime token macros against inbound key, size, and numeric cost limits. */
export function validateDeliveryMacros(
  input: Record<string, unknown>,
  errorMessage = "Invalid Landing delivery macros",
): Record<string, string> {
  const entries = Object.entries(input);
  const cost = input.cost;
  if (
    entries.some(
      ([key, value]) => !INBOUND_PARAMETER_KEYS.includes(key) || typeof value !== "string" || value.length > 512,
    ) ||
    new TextEncoder().encode(JSON.stringify(input)).length > 4096 ||
    (cost !== undefined &&
      (typeof cost !== "string" || !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(cost) || !Number.isFinite(Number(cost))))
  )
    throw new Error(errorMessage);
  return Object.fromEntries(entries as [string, string][]);
}

/** Validates and normalizes CTA delivery token macros against inbound key and size limits. */
export function macrosChecked(input: CtaDeliveryTokenPayload["macros"]): Record<string, string> {
  return validateDeliveryMacros(input, "Invalid Landing delivery macros");
}

/** Sorts pool rows by `position` ascending with tie-breaking by `id(row)`. */
export function ordered<T extends { position: number }>(rows: readonly T[], id: (row: T) => string): T[] {
  return sortByPosition(rows, id);
}

/** Sorts paired routing rows stably by `position` ascending. */
export function orderedPairs(rows: readonly Pair[]): Pair[] {
  return [...rows].sort((a, b) => a.position - b.position);
}

/** Projects paired routing rows into visitor-binding descriptors. */
export function pairedRows(pairs: readonly Pair[]): VisitorPairedRow[] {
  return pairs.map(({ landingId, offerId, weight }) => ({ landingId, offerId, weight }));
}

/** Deduplicates and filters non-empty IDs while preserving first-seen order. */
export function uniqueIds(ids: readonly string[]): string[] {
  return [...new Set(ids.filter(Boolean))];
}

/** Wraps `prepareRuntimeOfferResponse` with `Referrer-Policy: no-referrer` and resolved delivery controls. */
export async function prepareDeliveryOfferResponse(
  flags: ReturnType<typeof controls>,
  ...input: Parameters<typeof prepareRuntimeOfferResponse>
): Promise<DeliveryRuntimeResult> {
  const result = await prepareRuntimeOfferResponse(...input);
  if (!result.ok) return result;
  const headers = new Headers(result.response.headers);
  headers.set("Referrer-Policy", "no-referrer");
  return {
    ...result,
    deliveryControls: { privacy: flags.privacy, observe: flags.observe, cookies: flags.bind },
    response: new Response(result.response.body, {
      status: result.response.status,
      statusText: result.response.statusText,
      headers,
    }),
  };
}
