/**
 * @module src/lib/campaign-alias
 * Resolves an active Campaign ID by its URL alias (case-insensitive, trim-safe),
 * preferring a domain-bound match on the current request host before falling back
 * to unbound or any active Campaign with that alias.
 */
import type { D1Database } from "@cloudflare/workers-types";
import { normalizeEntityAlias } from "../../shared/entity-alias";
import { queryOne } from "../infra/db";

interface CampaignAliasRow {
  id: number | string;
}

/**
 * Resolves an active, non-archived Campaign ID by `alias`.
 * Returns `null` for invalid aliases, `ct3.` tokens, or missing/inactive campaigns.
 */
export async function resolveCampaignIdByAlias(
  db: D1Database | undefined,
  rawAlias: string,
  host: string,
  options: { allowAnyDomainFallback?: boolean } = {},
): Promise<string | null> {
  if (!db) return null;
  const cleanAlias = normalizeEntityAlias(rawAlias);
  if (!cleanAlias || cleanAlias.startsWith("ct3.")) return null;
  const lowerAlias = cleanAlias.toLowerCase();
  const cleanHost = host.toLowerCase().trim();

  if (cleanHost) {
    const domainBound = await queryOne<CampaignAliasRow>(
      db,
      `SELECT c.id
         FROM campaigns c
         JOIN domains d ON CAST(d.id AS TEXT) = CAST(c.domain_id AS TEXT)
        WHERE LOWER(TRIM(c.alias)) = ? AND c.state = 'active' AND c.archived_at IS NULL
          AND LOWER(TRIM(d.hostname)) = ? AND d.archived_at IS NULL
        LIMIT 1`,
      [lowerAlias, cleanHost],
    );
    if (domainBound?.id != null) return String(domainBound.id);
  }

  const unbound = await queryOne<CampaignAliasRow>(
    db,
    `SELECT id
       FROM campaigns
      WHERE LOWER(TRIM(alias)) = ? AND (domain_id IS NULL OR domain_id = '')
        AND state = 'active' AND archived_at IS NULL
      LIMIT 1`,
    [lowerAlias],
  );
  if (unbound?.id != null) return String(unbound.id);

  if (!options.allowAnyDomainFallback) return null;

  const anyActive = await queryOne<CampaignAliasRow>(
    db,
    `SELECT id
       FROM campaigns
      WHERE LOWER(TRIM(alias)) = ?
        AND state = 'active' AND archived_at IS NULL
      LIMIT 1`,
    [lowerAlias],
  );
  return anyActive?.id != null ? String(anyActive.id) : null;
}
