/**
 * @module src/cron/offer-dead-link-probe
 * Scheduled hourly dead-link health probe for active Offers.
 * Probes a bounded batch of active offers whose last probe is stale (default > 6h),
 * auto-pausing broken offers with `pause_and_fallback` and alerting via Feishu.
 */
import type { Env } from "../types";
import { queryAll } from "../infra/db";
import { handleOfferProbeOutcome, probeOfferLink } from "../lib/offer-link-probe";

interface ActiveOfferProbeRow {
  id: string | number;
  name: string;
  url: string;
  on_dead_link: string | null;
  alternative_offer_id: string | number | null;
  probe_status_json: string | null;
}

export interface ScheduledOfferProbeSummary {
  scanned: number;
  probed: number;
  failed: number;
  paused: number;
  alerted: number;
}

export interface ScheduledOfferProbeOptions {
  /** Maximum offers to probe per cron tick (default: 10). */
  limit?: number;
  /** Skip offers probed more recently than this many hours (default: 6). */
  staleHours?: number;
  /** Per-hop HTTP timeout in milliseconds (default: 4000). */
  timeoutMs?: number;
  now?: () => Date;
  fetchImpl?: typeof fetch;
}

function parseLastCheckedMs(raw: string | null): number {
  if (!raw) return 0;
  try {
    const parsed = JSON.parse(raw) as { checkedAt?: unknown };
    if (typeof parsed?.checkedAt !== "string") return 0;
    const ms = Date.parse(parsed.checkedAt);
    return Number.isFinite(ms) ? ms : 0;
  } catch {
    return 0;
  }
}

/**
 * Probes stale active offers (excluding `on_dead_link = 'ignore'`) and applies
 * dead-link policy (`pause_and_fallback` / `alert_only`).
 */
export async function runScheduledOfferDeadLinkProbes(
  env: Pick<Env, "DB" | "FEISHU_WEBHOOK_URL"> & { DOMAIN_CONFIG_CACHE?: KVNamespace },
  options: ScheduledOfferProbeOptions = {},
): Promise<ScheduledOfferProbeSummary> {
  if (!env.DB) return { scanned: 0, probed: 0, failed: 0, paused: 0, alerted: 0 };

  const limit = Math.max(1, Math.min(25, options.limit ?? 10));
  const staleMs = Math.max(1, options.staleHours ?? 6) * 3_600_000;
  const timeoutMs = options.timeoutMs ?? 4000;
  const nowFn = options.now ?? (() => new Date());
  const nowMs = nowFn().getTime();
  const fetchImpl = options.fetchImpl ?? fetch;

  const rows = await queryAll<ActiveOfferProbeRow>(
    env.DB,
    `SELECT id, name, url, on_dead_link, alternative_offer_id, probe_status_json
     FROM offers
     WHERE status = 'active'
       AND archived_at IS NULL
       AND COALESCE(on_dead_link, 'pause_and_fallback') != 'ignore'
       AND url LIKE 'http%'
     ORDER BY id ASC
     LIMIT 100`,
  );

  const due = rows.filter((row) => nowMs - parseLastCheckedMs(row.probe_status_json) >= staleMs).slice(0, limit);

  let probed = 0;
  let failed = 0;
  let paused = 0;
  let alerted = 0;

  for (const row of due) {
    const probe = await probeOfferLink(row.url, { fetchImpl, timeoutMs, now: nowFn });
    const outcome = await handleOfferProbeOutcome(
      env.DB,
      env.DOMAIN_CONFIG_CACHE,
      env,
      {
        id: String(row.id),
        name: row.name,
        url: row.url,
        on_dead_link: row.on_dead_link,
        alternative_offer_id: row.alternative_offer_id,
      },
      probe,
      fetchImpl,
    );
    probed++;
    if (!probe.ok) failed++;
    if (outcome.paused) paused++;
    if (outcome.alerted) alerted++;
  }

  return { scanned: rows.length, probed, failed, paused, alerted };
}
