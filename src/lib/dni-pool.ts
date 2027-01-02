/**
 * Pay-Per-Call CSR async DNI phone number pool (LRU 20-minute lease + fallback static number, #1955 Phase 3).
 *
 * Strictly uses `src/infra/db` facade (`AGENTS.md §3.2 #1`) and never runs on `/c/*` hot click paths.
 *
 * @module lib/dni-pool
 */
import { dbSession, executeSql, queryOne, type DbLike } from "../infra/db";

export const DEFAULT_DNI_LEASE_SECONDS = 1200;

export interface DniLeaseResult {
  phoneNumber: string;
  isFallback: boolean;
  leaseExpiresAt: number;
}

interface PhonePoolRow {
  phone_number: string;
  assigned_click_id: string | null;
  lease_expires_at: number;
}

/** Normalizes a phone number string to E.164 (`+<digits>`). Returns null if invalid. */
export function normalizeE164Phone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.trim().replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  return `+${digits}`;
}

/** Inserts or updates a phone number in `phone_pool` for a campaign. */
export async function upsertPhonePoolNumber(
  db: DbLike,
  input: { phoneNumber: string; campaignId: string; isFallback?: boolean },
  nowIso: string = new Date().toISOString(),
): Promise<boolean> {
  const normalized = normalizeE164Phone(input.phoneNumber);
  if (!normalized || !input.campaignId.trim()) return false;
  const res = await executeSql(
    dbSession(db, "first-primary"),
    `INSERT INTO phone_pool (phone_number, campaign_id, is_fallback, assigned_click_id, lease_expires_at, last_used_at, updated_at)
     VALUES (?, ?, ?, NULL, 0, 0, ?)
     ON CONFLICT(phone_number) DO UPDATE SET
       campaign_id = excluded.campaign_id,
       is_fallback = excluded.is_fallback,
       updated_at = excluded.updated_at`,
    [normalized, input.campaignId.trim(), input.isFallback ? 1 : 0, nowIso],
  );
  return res.success;
}

/**
 * Leases an LRU phone number for `(campaignId, clickId)` for `leaseSeconds` (default 20 min).
 * Falls back to the campaign's static fallback number when the pool is exhausted (never throws on saturation).
 */
export async function leaseDniPhoneNumber(
  db: DbLike,
  campaignId: string,
  clickId: string,
  options?: { nowSec?: number; leaseSeconds?: number },
): Promise<DniLeaseResult | null> {
  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  const leaseSeconds = Math.max(60, Math.min(7200, options?.leaseSeconds ?? DEFAULT_DNI_LEASE_SECONDS));
  const expiresAt = nowSec + leaseSeconds;
  const nowIso = new Date(nowSec * 1000).toISOString();
  const primary = dbSession(db, "first-primary");

  const existing = await queryOne<PhonePoolRow>(
    primary,
    `SELECT phone_number, assigned_click_id, lease_expires_at
     FROM phone_pool
     WHERE campaign_id = ? AND is_fallback = 0 AND assigned_click_id = ? AND lease_expires_at >= ?
     LIMIT 1`,
    [campaignId, clickId, nowSec],
  );
  if (existing) {
    return { phoneNumber: existing.phone_number, isFallback: false, leaseExpiresAt: existing.lease_expires_at };
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    const candidate = await queryOne<PhonePoolRow>(
      primary,
      `SELECT phone_number, assigned_click_id, lease_expires_at
       FROM phone_pool
       WHERE campaign_id = ? AND is_fallback = 0 AND lease_expires_at < ?
       ORDER BY last_used_at ASC, phone_number ASC
       LIMIT 1`,
      [campaignId, nowSec],
    );
    if (!candidate) break;
    const claimed = await executeSql(
      primary,
      `UPDATE phone_pool
       SET assigned_click_id = ?, lease_expires_at = ?, last_used_at = ?, updated_at = ?
       WHERE phone_number = ? AND campaign_id = ? AND is_fallback = 0 AND lease_expires_at < ?`,
      [clickId, expiresAt, nowSec, nowIso, candidate.phone_number, campaignId, nowSec],
    );
    if (claimed.changes > 0) {
      return { phoneNumber: candidate.phone_number, isFallback: false, leaseExpiresAt: expiresAt };
    }
  }

  const fallback = await queryOne<PhonePoolRow>(
    primary,
    `SELECT phone_number, assigned_click_id, lease_expires_at
     FROM phone_pool
     WHERE campaign_id = ? AND is_fallback = 1
     ORDER BY phone_number ASC
     LIMIT 1`,
    [campaignId],
  );
  if (!fallback) return null;
  return { phoneNumber: fallback.phone_number, isFallback: true, leaseExpiresAt: 0 };
}

/** Resolves the most recently assigned `click_id` for a dialed E.164 phone number (Pay-Per-Call attribution). */
export async function resolveClickIdByDialedNumber(db: DbLike, rawDialedNumber: string): Promise<string | null> {
  const normalized = normalizeE164Phone(rawDialedNumber);
  if (!normalized) return null;
  const row = await queryOne<PhonePoolRow>(
    dbSession(db, "first-primary"),
    `SELECT phone_number, assigned_click_id, lease_expires_at
     FROM phone_pool
     WHERE phone_number = ? AND is_fallback = 0 AND assigned_click_id IS NOT NULL
     LIMIT 1`,
    [normalized],
  );
  return row?.assigned_click_id ?? null;
}
