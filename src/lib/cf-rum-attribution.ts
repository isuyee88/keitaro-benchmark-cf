/**
 * cf-rum-attribution.ts —— D1 归因上下文加载与 `(request_host, request_path)` 归因解析。
 *
 * 从 `cf-rum-sync.ts` 拆出以保持单文件与单函数复杂度受控：
 *   1. `/c/<campaignIdOrSlug>` → `campaign_id` + 主关联 `landing_id`
 *   2. `/lp/site/<landingId>` / `/lp/<alias>` → `landing_id` + 唯一关联 `campaign_id`
 *   3. `(request_host, request_path)` 匹配 `domains` / `landings`（含 `alias`、`url`、`routing_rules`）
 */
import { queryAll, type DbLike } from "../infra/db";
import { parseLandingRoutingRules } from "../../shared/landing-routing";

export interface DomainRecord {
  id: string;
  campaignId: string | null;
  defaultCampaignId: string | null;
}

export interface AttributionContext {
  campaignIds: Set<string>;
  campaignByAlias: Map<string, string>;
  campaignByDomainAlias: Map<string, string>;
  domainByHost: Map<string, DomainRecord>;
  landingIds: Set<string>;
  landingByDomainAlias: Map<string, string>;
  landingByGlobalAlias: Map<string, string>;
  landingByHostPath: Map<string, string>;
  uniqueCampaignByLanding: Map<string, string>;
  primaryLandingByCampaign: Map<string, string>;
}

const key2 = (a: string, b: string) => `${a}\0${b}`;

export function normalizeHost(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw.trim().toLowerCase().replace(/\.$/, "");
  const colon = cleaned.indexOf(":");
  return colon >= 0 ? cleaned.slice(0, colon) : cleaned;
}

function normalizeMatchPath(raw: string): string {
  const base = (raw.split("#")[0] ?? "").split("?")[0]?.trim() ?? "";
  if (!base || base === "/") return "/";
  const withLead = base.startsWith("/") ? base : `/${base}`;
  return withLead.length > 1 && withLead.endsWith("/") ? withLead.slice(0, -1) : withLead;
}

function safeDecode(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

function strOrNull(v: unknown): string | null {
  return v == null || v === "" ? null : String(v);
}

function parseUrlHostPath(rawUrl: string | null | undefined): { host: string; path: string } | null {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = normalizeHost(parsed.hostname);
    return host ? { host, path: normalizeMatchPath(parsed.pathname) } : null;
  } catch {
    return null;
  }
}

async function queryOptionalTable<T>(db: DbLike, sql: string): Promise<T[]> {
  try {
    return await queryAll<T>(db, sql);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/no such table/i.test(msg)) return [];
    throw err;
  }
}

function addSetEntry(map: Map<string, Set<string>>, key: string, value: string): void {
  if (!key || !value) return;
  const set = map.get(key) ?? new Set<string>();
  set.add(value);
  map.set(key, set);
}

function indexCampaignRows(
  rows: Array<{ id: unknown; alias?: string | null; domain_id?: unknown; state?: string | null }>,
) {
  const campaignIds = new Set<string>();
  const campaignByAlias = new Map<string, string>();
  const campaignByDomainAlias = new Map<string, string>();
  for (const row of rows) {
    const id = strOrNull(row.id);
    if (!id) continue;
    campaignIds.add(id);
    const alias = typeof row.alias === "string" ? row.alias.trim() : "";
    if (!alias) continue;
    const domainId = strOrNull(row.domain_id);
    if (domainId) {
      const dk = key2(domainId, alias);
      if (!campaignByDomainAlias.has(dk) || row.state === "active") campaignByDomainAlias.set(dk, id);
    }
    if (!campaignByAlias.has(alias) || row.state === "active") campaignByAlias.set(alias, id);
  }
  return { campaignIds, campaignByAlias, campaignByDomainAlias };
}

function indexDomainRows(
  rows: Array<{ id: unknown; hostname: string; campaign_id?: unknown; default_campaign_id?: unknown }>,
): Map<string, DomainRecord> {
  const domainByHost = new Map<string, DomainRecord>();
  for (const row of rows) {
    const id = strOrNull(row.id);
    const hostname = normalizeHost(row.hostname);
    if (id && hostname) {
      domainByHost.set(hostname, {
        id,
        campaignId: strOrNull(row.campaign_id),
        defaultCampaignId: strOrNull(row.default_campaign_id),
      });
    }
  }
  return domainByHost;
}

function indexLandingUrls(
  id: string,
  url: unknown,
  routingRules: unknown,
  landingByHostPath: Map<string, string>,
): void {
  const urls: Array<string | null | undefined> = [typeof url === "string" ? url : null];
  if (typeof routingRules === "string" && routingRules) {
    for (const rule of parseLandingRoutingRules(routingRules)) {
      if (!rule.enabled) continue;
      for (const variant of rule.variants) urls.push(variant.url);
    }
  }
  for (const u of urls) {
    const parsed = parseUrlHostPath(u);
    if (parsed) {
      const k = key2(parsed.host, parsed.path);
      if (!landingByHostPath.has(k)) landingByHostPath.set(k, id);
    }
  }
}

function indexLandingRows(
  rows: Array<{
    id: unknown;
    campaign_id?: unknown;
    domain_id?: unknown;
    alias?: string | null;
    url?: string | null;
    routing_rules?: string | null;
    state?: string | null;
  }>,
) {
  const sorted = [...rows].sort((a, b) => (a.state === "active" ? 0 : 1) - (b.state === "active" ? 0 : 1));
  const landingIds = new Set<string>();
  const landingByDomainAlias = new Map<string, string>();
  const landingByGlobalAlias = new Map<string, string>();
  const landingByHostPath = new Map<string, string>();
  const campaignsPerLanding = new Map<string, Set<string>>();
  const landingsPerCampaign = new Map<string, Set<string>>();

  for (const row of sorted) {
    const id = strOrNull(row.id);
    if (!id) continue;
    landingIds.add(id);
    const campaignId = strOrNull(row.campaign_id);
    addSetEntry(campaignsPerLanding, id, campaignId ?? "");
    addSetEntry(landingsPerCampaign, campaignId ?? "", id);
    const alias = typeof row.alias === "string" ? row.alias.trim() : "";
    const domainId = strOrNull(row.domain_id);
    if (alias) {
      const target = domainId ? landingByDomainAlias : landingByGlobalAlias;
      const k = domainId ? key2(domainId, alias) : alias;
      if (!target.has(k)) target.set(k, id);
    }
    indexLandingUrls(id, row.url, row.routing_rules, landingByHostPath);
  }
  return {
    landingIds,
    landingByDomainAlias,
    landingByGlobalAlias,
    landingByHostPath,
    campaignsPerLanding,
    landingsPerCampaign,
  };
}

function ingestFlowLinks(
  landingIds: Set<string>,
  flowLinks: Array<{ campaign_id: unknown; landing_id?: unknown; is_default?: unknown; state?: string | null }>,
  campaignsPerLanding: Map<string, Set<string>>,
  landingsPerCampaign: Map<string, Set<string>>,
) {
  const forced = new Map<string, string>();
  const defaults = new Map<string, string>();
  for (const row of flowLinks) {
    if (row.state !== "active") continue;
    const cid = strOrNull(row.campaign_id);
    const lid = strOrNull(row.landing_id);
    if (!cid || !lid || !landingIds.has(lid)) continue;
    addSetEntry(campaignsPerLanding, lid, cid);
    addSetEntry(landingsPerCampaign, cid, lid);
    const def = Number(row.is_default ?? 0);
    if (def === 2 && !forced.has(cid)) forced.set(cid, lid);
    if (def === 1 && !defaults.has(cid)) defaults.set(cid, lid);
  }
  return { forced, defaults };
}

function buildPrimaryLandings(
  campaignIds: Set<string>,
  landingIds: Set<string>,
  flowLinks: Array<{ campaign_id: unknown; landing_id?: unknown; is_default?: unknown; state?: string | null }>,
  poolLinks: Array<{ landing_id: unknown; campaign_id: unknown }>,
  campaignsPerLanding: Map<string, Set<string>>,
  landingsPerCampaign: Map<string, Set<string>>,
) {
  const { forced, defaults } = ingestFlowLinks(landingIds, flowLinks, campaignsPerLanding, landingsPerCampaign);
  for (const row of poolLinks) {
    const cid = strOrNull(row.campaign_id);
    const lid = strOrNull(row.landing_id);
    if (!cid || !lid || !landingIds.has(lid)) continue;
    addSetEntry(campaignsPerLanding, lid, cid);
    addSetEntry(landingsPerCampaign, cid, lid);
  }
  const uniqueCampaignByLanding = new Map<string, string>();
  for (const [lid, set] of campaignsPerLanding) {
    if (set.size === 1) uniqueCampaignByLanding.set(lid, [...set][0]);
  }
  const primaryLandingByCampaign = new Map<string, string>();
  for (const cid of campaignIds) {
    const single = landingsPerCampaign.get(cid);
    const picked = forced.get(cid) ?? defaults.get(cid) ?? (single?.size === 1 ? [...single][0] : undefined);
    if (picked) primaryLandingByCampaign.set(cid, picked);
  }
  return { uniqueCampaignByLanding, primaryLandingByCampaign };
}

export async function loadAttributionContext(db: DbLike): Promise<AttributionContext> {
  const [campaignsRaw, domainsRaw, landingsRaw, flowLinksRaw, poolLinksRaw] = await Promise.all([
    queryAll<{ id: unknown; alias?: string | null; domain_id?: unknown; state?: string | null }>(
      db,
      "SELECT id, alias, domain_id, state FROM campaigns WHERE archived_at IS NULL",
    ),
    queryAll<{ id: unknown; hostname: string; campaign_id?: unknown; default_campaign_id?: unknown }>(
      db,
      "SELECT id, hostname, campaign_id, default_campaign_id FROM domains WHERE archived_at IS NULL",
    ),
    queryAll<{
      id: unknown;
      campaign_id?: unknown;
      domain_id?: unknown;
      alias?: string | null;
      url?: string | null;
      routing_rules?: string | null;
      state?: string | null;
    }>(
      db,
      "SELECT id, campaign_id, domain_id, alias, url, routing_rules, state FROM landings WHERE archived_at IS NULL",
    ),
    queryOptionalTable<{ campaign_id: unknown; landing_id?: unknown; is_default?: unknown; state?: string | null }>(
      db,
      `SELECT cf.campaign_id, f.landing_id, cf.is_default, cf.state
         FROM campaign_flows cf
         JOIN flows f ON CAST(f.id AS TEXT) = CAST(cf.flow_id AS TEXT)
        WHERE f.archived_at IS NULL`,
    ),
    queryOptionalTable<{ landing_id: unknown; campaign_id: unknown }>(
      db,
      `SELECT flp.landing_id, cf.campaign_id
         FROM flow_landing_pool flp
         JOIN campaign_flows cf ON CAST(cf.flow_id AS TEXT) = CAST(flp.flow_id AS TEXT)
         JOIN flows f ON CAST(f.id AS TEXT) = CAST(cf.flow_id AS TEXT)
        WHERE f.archived_at IS NULL AND cf.state = 'active'`,
    ),
  ]);

  const campaigns = indexCampaignRows(campaignsRaw);
  const domainByHost = indexDomainRows(domainsRaw);
  const landings = indexLandingRows(landingsRaw);
  const links = buildPrimaryLandings(
    campaigns.campaignIds,
    landings.landingIds,
    flowLinksRaw,
    poolLinksRaw,
    landings.campaignsPerLanding,
    landings.landingsPerCampaign,
  );
  return { ...campaigns, domainByHost, ...landings, ...links };
}

const EMPTY_ATTR = { campaignId: "", landingId: "" };

function attrFromCampaign(cid: string, ctx: AttributionContext) {
  return cid ? { campaignId: cid, landingId: ctx.primaryLandingByCampaign.get(cid) ?? "" } : EMPTY_ATTR;
}

function attrFromLanding(lid: string, ctx: AttributionContext) {
  return lid ? { campaignId: ctx.uniqueCampaignByLanding.get(lid) ?? "", landingId: lid } : EMPTY_ATTR;
}

function lookupLandingAlias(ctx: AttributionContext, domain: DomainRecord | undefined, alias: string): string {
  return (
    (domain ? ctx.landingByDomainAlias.get(key2(domain.id, alias)) : undefined) ??
    ctx.landingByGlobalAlias.get(alias) ??
    ""
  );
}

function resolveKnownPrefixPath(
  cleanPath: string,
  domain: DomainRecord | undefined,
  ctx: AttributionContext,
): { campaignId: string; landingId: string } | null {
  const clickMatch = /^\/c\/([^/]+)/.exec(cleanPath);
  if (clickMatch) {
    const k = safeDecode(clickMatch[1]);
    const cid =
      (ctx.campaignIds.has(k) ? k : undefined) ??
      (domain ? ctx.campaignByDomainAlias.get(key2(domain.id, k)) : undefined) ??
      ctx.campaignByAlias.get(k) ??
      "";
    return attrFromCampaign(cid, ctx);
  }
  const siteMatch = /^\/lp\/site\/([^/]+)/.exec(cleanPath);
  if (siteMatch) {
    const lid = safeDecode(siteMatch[1]);
    return ctx.landingIds.has(lid) ? attrFromLanding(lid, ctx) : EMPTY_ATTR;
  }
  const lpAliasMatch = /^\/lp\/([^/]+)$/.exec(cleanPath);
  if (lpAliasMatch) {
    const lid = lookupLandingAlias(ctx, domain, safeDecode(lpAliasMatch[1]));
    if (lid) return attrFromLanding(lid, ctx);
  }
  return null;
}

function resolveDomainPath(
  cleanPath: string,
  domain: DomainRecord,
  ctx: AttributionContext,
): { campaignId: string; landingId: string } | null {
  if (cleanPath === "/") {
    const cid = domain.campaignId ?? domain.defaultCampaignId ?? "";
    return cid && ctx.campaignIds.has(cid) ? attrFromCampaign(cid, ctx) : null;
  }
  const seg = cleanPath.slice(1);
  if (seg.includes("/")) return null;
  const decoded = safeDecode(seg);
  const lid = lookupLandingAlias(ctx, domain, decoded);
  if (lid) return attrFromLanding(lid, ctx);
  const cid = ctx.campaignByDomainAlias.get(key2(domain.id, decoded));
  return cid ? attrFromCampaign(cid, ctx) : null;
}

export function resolveAttribution(
  requestHost: string,
  requestPath: string,
  ctx: AttributionContext,
): { campaignId: string; landingId: string } {
  const cleanPath = normalizeMatchPath(requestPath);
  const domain = requestHost ? ctx.domainByHost.get(requestHost) : undefined;

  const prefixHit = resolveKnownPrefixPath(cleanPath, domain, ctx);
  if (prefixHit) return prefixHit;

  if (domain) {
    const domainHit = resolveDomainPath(cleanPath, domain, ctx);
    if (domainHit) return domainHit;
  }

  if (requestHost) {
    const lid = ctx.landingByHostPath.get(key2(requestHost, cleanPath));
    if (lid) return attrFromLanding(lid, ctx);
  }

  return EMPTY_ATTR;
}
