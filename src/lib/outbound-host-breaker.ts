/**
 * Lightweight per-host in-isolate circuit breaker for outbound S2S delivery (#1746 C2-10).
 *
 * Prevents a persistently failing downstream host (5xx / network errors) from wasting
 * worker subrequests or head-of-line blocking healthy hosts across concurrent outbox drains.
 *
 * @module lib/outbound-host-breaker
 */

export const HOST_BREAKER_FAILURE_THRESHOLD = 5;
export const HOST_BREAKER_OPEN_MS = 60_000;
const MAX_TRACKED_HOSTS = 256;

interface HostBreakerEntry {
  consecutiveFailures: number;
  openUntilMs: number;
}

const hostStates = new Map<string, HostBreakerEntry>();

/** Extracts normalized lowercase hostname from an outbound URL, or `null` if invalid. */
export function hostOfUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname ? parsed.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Checks whether the circuit for `rawUrl`'s host is currently open. */
export function checkOutboundHostBreaker(rawUrl: string, nowMs = Date.now()): { open: boolean; openUntilMs?: number } {
  const host = hostOfUrl(rawUrl);
  if (!host) return { open: false };
  const entry = hostStates.get(host);
  if (!entry) return { open: false };
  if (entry.openUntilMs > nowMs) return { open: true, openUntilMs: entry.openUntilMs };
  return { open: false };
}

/** Resets consecutive failure state on a successful or non-5xx downstream response. */
export function recordOutboundHostSuccess(rawUrl: string): void {
  const host = hostOfUrl(rawUrl);
  if (!host) return;
  hostStates.delete(host);
}

/** Records a transient 5xx / transport failure and opens the host circuit once threshold is reached. */
export function recordOutboundHostFailure(
  rawUrl: string,
  nowMs = Date.now(),
  threshold = HOST_BREAKER_FAILURE_THRESHOLD,
  openMs = HOST_BREAKER_OPEN_MS,
): { opened: boolean; consecutiveFailures: number; openUntilMs: number } {
  const host = hostOfUrl(rawUrl);
  if (!host) return { opened: false, consecutiveFailures: 0, openUntilMs: 0 };
  const prev = hostStates.get(host);
  const consecutiveFailures = (prev?.consecutiveFailures ?? 0) + 1;
  const opened = consecutiveFailures >= threshold;
  const openUntilMs = opened ? nowMs + openMs : 0;
  if (!prev && hostStates.size >= MAX_TRACKED_HOSTS) {
    const oldest = hostStates.keys().next().value;
    if (oldest !== undefined) hostStates.delete(oldest);
  }
  hostStates.set(host, { consecutiveFailures, openUntilMs });
  return { opened, consecutiveFailures, openUntilMs };
}

/** Clears all tracked host breaker entries (for unit test isolation). */
export function resetOutboundHostBreaker(): void {
  hostStates.clear();
}
