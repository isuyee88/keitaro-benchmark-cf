/**
 * @module src/lib/landing-alias-lookup
 * Single-query D1 helper for resolving active Landings by URL alias (case-insensitive, trim-safe),
 * preferring host-bound matches before unbound or optional cross-domain `/lp/<alias>` fallback.
 */
import type { D1Database } from "@cloudflare/workers-types";
import { queryOne } from "../infra/db";
import type { LandingAliasRow } from "./landing-alias";

const ALIAS_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

export function isValidLandingAlias(raw: string): boolean {
  return ALIAS_PATTERN.test(raw);
}

const LANDING_ALIAS_SELECT =
  "l.id, l.campaign_id, l.name, l.type, l.html, l.url, l.redirect_type, l.action_type, l.action_payload, l.domain_id, l.alias, l.routing_rules, l.gate_enabled, l.gate_mode, l.gate_block_action, l.gate_fallback_url, l.gate_safe_html, l.gate_ttl_seconds, l.state";

/**
 * 按请求 Host 与 alias 单次 SQL 解析激活态着陆页：
 * 优先级 0 = 绑定当前域名，1 = 未绑定域名（全局），2 = 任意域兜底（仅 allowAnyDomainFallback=true）。
 */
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
  const allowAny = Boolean(options.allowAnyDomainFallback);

  if (cleanHost) {
    const scopeClause = allowAny ? "" : "AND (LOWER(TRIM(d.hostname)) = ? OR l.domain_id IS NULL OR l.domain_id = '')";
    return queryOne<LandingAliasRow>(
      db,
      `SELECT ${LANDING_ALIAS_SELECT}
         FROM landings l
         LEFT JOIN domains d
           ON CAST(d.id AS TEXT) = CAST(l.domain_id AS TEXT) AND d.archived_at IS NULL
        WHERE LOWER(TRIM(l.alias)) = ? AND l.state = 'active' AND l.archived_at IS NULL
          ${scopeClause}
        ORDER BY CASE
          WHEN LOWER(TRIM(d.hostname)) = ? THEN 0
          WHEN l.domain_id IS NULL OR l.domain_id = '' THEN 1
          ELSE 2
        END ASC
        LIMIT 1`,
      [lowerAlias, ...(allowAny ? [] : [cleanHost]), cleanHost],
    );
  }

  const scopeClause = allowAny ? "" : "AND (l.domain_id IS NULL OR l.domain_id = '')";
  return queryOne<LandingAliasRow>(
    db,
    `SELECT ${LANDING_ALIAS_SELECT}
       FROM landings l
      WHERE LOWER(TRIM(l.alias)) = ? AND l.state = 'active' AND l.archived_at IS NULL
        ${scopeClause}
      ORDER BY CASE WHEN l.domain_id IS NULL OR l.domain_id = '' THEN 0 ELSE 1 END ASC
      LIMIT 1`,
    [lowerAlias],
  );
}
