/**
 * @module src/lib/landing-alias-lookup
 * D1 query helpers for resolving active Landings by URL alias (case-insensitive, trim-safe),
 * preferring host-bound matches before unbound or optional cross-domain `/lp/<alias>` fallback.
 */
import type { D1Database } from "@cloudflare/workers-types";
import { queryOne } from "../infra/db";
import type { LandingAliasRow } from "./landing-alias";

const ALIAS_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

export function isValidLandingAlias(raw: string): boolean {
  return ALIAS_PATTERN.test(raw);
}

const LANDING_ALIAS_COLS =
  "id, campaign_id, name, type, html, url, redirect_type, action_type, action_payload, domain_id, alias, routing_rules, gate_enabled, gate_mode, gate_block_action, gate_fallback_url, gate_safe_html, gate_ttl_seconds, state";

/** 按请求 Host 与 alias 解析激活态着陆页（绑定当前域名的记录优先，其次全局未绑定域名的 alias；可选任意域兜底用于 /lp/<alias>）。 */
export async function resolveLandingByAlias(
  db: D1Database | undefined,
  alias: string,
  host: string,
  options: { allowAnyDomainFallback?: boolean } = {},
): Promise<LandingAliasRow | null> {
  const cleanAlias = alias.trim();
  if (!db || !isValidLandingAlias(cleanAlias)) return null;
  const lowerAlias = cleanAlias.toLowerCase();
  const cleanHost = host.toLowerCase().trim();
  if (cleanHost) {
    const domainBound = await queryOne<LandingAliasRow>(
      db,
      `SELECT l.id, l.campaign_id, l.name, l.type, l.html, l.url, l.redirect_type, l.action_type, l.action_payload, l.domain_id, l.alias, l.routing_rules, l.gate_enabled, l.gate_mode, l.gate_block_action, l.gate_fallback_url, l.gate_safe_html, l.gate_ttl_seconds, l.state
         FROM landings l
         JOIN domains d ON CAST(d.id AS TEXT) = CAST(l.domain_id AS TEXT)
        WHERE LOWER(TRIM(l.alias)) = ? AND l.state = 'active' AND l.archived_at IS NULL
          AND LOWER(TRIM(d.hostname)) = ? AND d.archived_at IS NULL
        LIMIT 1`,
      [lowerAlias, cleanHost],
    );
    if (domainBound) return domainBound;
  }
  const unbound = await queryOne<LandingAliasRow>(
    db,
    `SELECT ${LANDING_ALIAS_COLS}
       FROM landings
      WHERE LOWER(TRIM(alias)) = ? AND (domain_id IS NULL OR domain_id = '')
        AND state = 'active' AND archived_at IS NULL
      LIMIT 1`,
    [lowerAlias],
  );
  if (unbound || !options.allowAnyDomainFallback) return unbound;
  return queryOne<LandingAliasRow>(
    db,
    `SELECT ${LANDING_ALIAS_COLS}
       FROM landings
      WHERE LOWER(TRIM(alias)) = ?
        AND state = 'active' AND archived_at IS NULL
      LIMIT 1`,
    [lowerAlias],
  );
}
