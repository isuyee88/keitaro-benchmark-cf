/**
 * PII normalization (Email + E.164 phone), SHA-256 hashing (idempotent for pre-hashed values),
 * and Event Match Quality (EMQ) coverage telemetry (#1955 Phase 4).
 *
 * @module lib/capi/pii-normalize
 */

import type { CapiConversionEventInput } from "./types";

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const EMAIL_BASIC_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Normalizes an email address (trim + lowercase) and rejects structurally invalid values. */
export function normalizeEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned || cleaned.length > 254) return null;
  if (SHA256_HEX_RE.test(cleaned)) return cleaned;
  return EMAIL_BASIC_RE.test(cleaned) ? cleaned : null;
}

/**
 * Normalizes a phone number to digits-only E.164 (without leading `+` for Meta/TikTok/Google SHA-256 spec).
 * Preserves pre-hashed 64-hex values without double-hashing.
 */
export function normalizePhoneE164Digits(raw: string | null | undefined, defaultCountryCode = "1"): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (SHA256_HEX_RE.test(trimmed)) return trimmed.toLowerCase();
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  const normalized = !hasPlus && digits.length === 10 && defaultCountryCode ? `${defaultCountryCode}${digits}` : digits;
  return normalized.length >= 7 && normalized.length <= 15 ? normalized : null;
}

/** Hashes a normalized PII string with SHA-256 hex, skipping re-hashing if already a 64-char hex digest. */
export async function sha256PiiHex(normalized: string): Promise<string> {
  const cleaned = normalized.trim().toLowerCase();
  if (SHA256_HEX_RE.test(cleaned)) return cleaned;
  const bytes = new TextEncoder().encode(cleaned);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface CapiEmqCoverage {
  total: number;
  withClickId: number;
  withEmail: number;
  withPhone: number;
  withIpUa: number;
  withExternalId: number;
  /** Heuristic 0..10 Event Match Quality estimate based on field coverage. */
  emqScore: number;
}

/** Computes EMQ signal coverage across a batch of CAPI conversion events for observability. */
export function computeCapiEmqCoverage(events: readonly CapiConversionEventInput[]): CapiEmqCoverage {
  const total = events.length;
  if (total === 0) {
    return { total: 0, withClickId: 0, withEmail: 0, withPhone: 0, withIpUa: 0, withExternalId: 0, emqScore: 0 };
  }
  let withClickId = 0;
  let withEmail = 0;
  let withPhone = 0;
  let withIpUa = 0;
  let withExternalId = 0;
  for (const e of events) {
    if (e.fbclid || e.fbc || e.ttclid || e.gclid || e.wbraid || e.gbraid || e.rdtCid) withClickId++;
    if (normalizeEmail(e.email)) withEmail++;
    if (normalizePhoneE164Digits(e.phone)) withPhone++;
    if (e.clientIp && e.clientUserAgent) withIpUa++;
    if (e.externalId) withExternalId++;
  }
  const score =
    (withClickId / total) * 3.5 +
    (withEmail / total) * 2.5 +
    (withPhone / total) * 2.0 +
    (withIpUa / total) * 1.2 +
    (withExternalId / total) * 0.8;
  return {
    total,
    withClickId,
    withEmail,
    withPhone,
    withIpUa,
    withExternalId,
    emqScore: Number(Math.min(10, score).toFixed(2)),
  };
}
