import type { EntityQuery } from "./entities";
import { queryAll, queryOne } from "../infra/db";
import { MAX_ALTERNATIVE_HOPS } from "./offer-capacity";
import { loadFlowDetail } from "./flow-config";
import { flowCampaignLinkSql } from "./flow-visibility";
import { safeIndependentOfferUrl } from "./independent-offer-url";

type Row = Record<string, unknown>;
type TargetSnapshot = { offers: Row[]; campaigns: Row[]; domains: Row[] };
type Guard = { sql: string; params: unknown[]; snapshot: TargetSnapshot };
export interface IndependentTargetContext {
  trackerOrigin?: string;
  /** Campaign whose routing is being validated; wins over `detail.campaign_id`. */
  campaignId?: string;
  campaign?: Row;
  offer?: Row;
  domain?: Row;
}

const offerFields = [
  "id",
  "url",
  "status",
  "archived_at",
  "conversion_cap_enabled",
  "daily_cap",
  "total_cap",
  "alternative_offer_id",
];
const domainFields = ["id", "hostname", "status", "archived_at"];
const targetSnapshotGuard = (snapshot: TargetSnapshot): Guard => ({
  sql: `EXISTS (WITH checked(data) AS (VALUES (?)) SELECT 1 FROM checked WHERE
    NOT EXISTS (SELECT 1 FROM json_each(checked.data,'$.offers') ref WHERE NOT EXISTS (SELECT 1 FROM offers WHERE ${offerFields.map((field) => `${field} IS json_extract(ref.value,'$.${field}')`).join(" AND ")}))
    AND NOT EXISTS (SELECT 1 FROM json_each(checked.data,'$.campaigns') ref WHERE (SELECT json_array(id,domain_id) FROM campaigns WHERE id=json_extract(ref.value,'$.id')) IS NOT json_extract(ref.value,'$.value'))
    AND NOT EXISTS (SELECT 1 FROM json_each(checked.data,'$.domains') ref WHERE (SELECT json_array(${domainFields.join(",")}) FROM domains WHERE id=json_extract(ref.value,'$.id')) IS NOT json_extract(ref.value,'$.value')))`,
  params: [JSON.stringify(snapshot)],
  snapshot,
});

/** One JSON parameter regardless of the number of Flows sharing an Offer or Campaign. */
export function combineIndependentTargetGuards(guards: Guard[]): Guard {
  const snapshots = guards.map((guard) => guard.snapshot);
  const unique = (rows: Row[]) => [...new Map(rows.map((row) => [JSON.stringify(row), row])).values()];
  return targetSnapshotGuard({
    offers: unique(snapshots.flatMap((snapshot) => snapshot.offers)),
    campaigns: unique(snapshots.flatMap((snapshot) => snapshot.campaigns)),
    domains: unique(snapshots.flatMap((snapshot) => snapshot.domains)),
  });
}

/** 审计受众源构造：请求域 + tracker 域 + Campaign 绑定域；URL 非法 → 错误。 */
function independentAudienceOrigins(
  requestUrl: string,
  trackerOrigin: string | undefined,
  hostname: string | undefined,
): string[] | { error: string } {
  try {
    const audiences = [new URL(requestUrl).origin];
    if (trackerOrigin) audiences.push(new URL(trackerOrigin).origin);
    if (hostname) audiences.push(new URL(`https://${hostname}`).origin);
    return audiences;
  } catch {
    return { error: "independent Offer URL validation requires a valid tracker origin and Campaign domain" };
  }
}

/** 单 Offer 守卫：active/未归档、外部无凭证 URL、零容量须备选；返回备选是否可耗尽。 */
function independentOfferGuardError(
  offerId: string,
  next: Row,
  audiences: readonly string[],
): { error: string } | { canExhaust: boolean } {
  if (next.status !== "active" || next.archived_at)
    return { error: `independent Offer ${offerId} target is missing, inactive or archived` };
  if (
    typeof next.url !== "string" ||
    audiences.some((audience) => !safeIndependentOfferUrl(next.url as string, audience))
  )
    return {
      error: `independent Offer ${offerId} URL must be an external HTTP(S) URL without credentials, outside the tracker and Campaign domains`,
    };
  const canExhaust = Number(next.conversion_cap_enabled) === 1 && (next.daily_cap != null || next.total_cap != null);
  if (canExhaust && (next.daily_cap === 0 || next.total_cap === 0) && !next.alternative_offer_id)
    return { error: `independent Offer ${offerId} zero capacity requires an active external alternative Offer` };
  return { canExhaust };
}

/** 校验用 Campaign + 绑定域的数据获取（不含受众/错误语义）。 */
async function resolveCampaignAndDomain(
  db: D1Database,
  context: IndependentTargetContext,
  detail: Row,
): Promise<{ campaignId: string; domainId: string; campaign: Row | null; domain: Row | null }> {
  // The Campaign whose routing is being validated, not `flows.campaign_id`: that column is a derived
  // mirror naming one arbitrary association, so validating a shared Independent Flow against it
  // checked the wrong domain audience and bound the wrong Campaign's domain_id for durability.
  const campaignId = String(context.campaignId ?? context.campaign?.id ?? detail.campaign_id ?? "");
  const campaign = campaignId
    ? await queryOne<Row>(db, "SELECT id,domain_id FROM campaigns WHERE id=?", [campaignId])
    : null;
  const nextCampaign = context.campaign ?? campaign;
  const domainId = String(nextCampaign?.domain_id || "");
  const domain = domainId
    ? await queryOne<Row>(db, `SELECT ${domainFields.join(",")} FROM domains WHERE id=?`, [domainId])
    : null;
  return { campaignId, domainId, campaign: campaign ?? null, domain: domain ?? null };
}

/** 受众域解析：校验用 Campaign + 绑定域名 + 请求/tracker 源（含错误包）。 */
async function resolveIndependentAudiences(
  db: D1Database,
  context: IndependentTargetContext,
  detail: Row,
  requestUrl: string,
): Promise<
  | { error: string }
  | { campaignId: string; domainId: string; audiences: string[]; campaign: Row | null; domain: Row | null }
> {
  const cd = await resolveCampaignAndDomain(db, context, detail);
  if (cd.domainId && !cd.domain)
    return {
      error:
        "independent Offer URL validation requires the selected Campaign domain to exist; select an existing domain or clear the selection",
    };
  const nextDomain = context.domain && String(context.domain.id) === cd.domainId ? context.domain : cd.domain;
  const origins = independentAudienceOrigins(
    requestUrl,
    context.trackerOrigin,
    nextDomain ? String(nextDomain.hostname || "") : undefined,
  );
  if ("error" in origins) return origins;
  return {
    campaignId: cd.campaignId,
    domainId: cd.domainId,
    audiences: origins,
    campaign: cd.campaign,
    domain: cd.domain,
  };
}

/** Offer 池逐项 + 容量备选链校验；返回被检查到的 Offer 快照。 */
async function resolveIndependentOfferTargets(
  db: D1Database,
  offerPool: unknown,
  audiences: readonly string[],
  context: IndependentTargetContext,
): Promise<{ error: string } | { checked: Map<string, Row> }> {
  const checked = new Map<string, Row>();
  const pool = (offerPool as Row[] | undefined) ?? [];
  for (const root of pool.filter((row) => Number(row.weight ?? 100) > 0)) {
    let offerId = String(root.offer_id || "");
    const visited = new Set<string>();
    for (let hop = 0; offerId; hop++) {
      if (visited.has(offerId) || hop >= MAX_ALTERNATIVE_HOPS)
        return { error: "independent Offer capacity alternatives must not loop or exceed the runtime hop limit" };
      visited.add(offerId);
      const stored =
        checked.get(offerId) ??
        (await queryOne<Row>(db, `SELECT ${offerFields.join(",")} FROM offers WHERE id=?`, [offerId]));
      if (!stored) return { error: `independent Offer ${offerId} target is missing, inactive or archived` };
      checked.set(offerId, stored);
      const next = context.offer && String(context.offer.id) === offerId ? context.offer : stored;
      const guard = independentOfferGuardError(offerId, next, audiences);
      if ("error" in guard) return guard;
      offerId = guard.canExhaust ? String(next.alternative_offer_id || "") : "";
    }
  }
  return { checked };
}

/** Validate every configured reachable Offer before enabling it; capture the exact checked D1 dependencies. */
export async function prepareIndependentOfferTargets(
  db: D1Database,
  detail: Row,
  requestUrl: string,
  context: IndependentTargetContext = {},
): Promise<{ error: string } | Guard> {
  const probe = await resolveIndependentAudiences(db, context, detail, requestUrl);
  if ("error" in probe) return probe;
  const targets = await resolveIndependentOfferTargets(db, detail.offer_pool, probe.audiences, context);
  if ("error" in targets) return targets;
  // Preserve the exact Campaign/domain selection checked above until the write commits.
  return targetSnapshotGuard({
    offers: [...targets.checked.values()],
    campaigns: probe.campaignId
      ? [
          {
            id: probe.campaignId,
            value: probe.campaign ? JSON.stringify([probe.campaign.id, probe.campaign.domain_id]) : null,
          },
        ]
      : [],
    domains: probe.domain
      ? [{ id: probe.domainId, value: JSON.stringify(domainFields.map((key) => probe.domain![key])) }]
      : [],
  });
}

// One row per (Flow, Campaign) pair that can actually execute it. The mirror column names only one
// arbitrary association, so a shared Flow's other Campaigns were unaudited and their publication
// generation was read from the wrong Campaign.
const liveIndependent = `SELECT f.id,link.campaign_id AS campaign_id,f.schema_revision,f.runtime_revision,
  (SELECT generation FROM flow_campaign_publications WHERE campaign_id=link.campaign_id) AS generation
  FROM flows f
  JOIN (${flowCampaignLinkSql()}) link ON link.flow_id=CAST(f.id AS TEXT)
  JOIN campaigns c ON CAST(c.id AS TEXT)=link.campaign_id
  WHERE f.state='active' AND f.archived_at IS NULL AND f.landing_offer_mode='independent'
  AND c.state='active' AND c.archived_at IS NULL AND (link.linked=0 OR link.state='active')`;

/** A reverse dependency includes configured capacity alternatives, even before the cap fills. */
const offerScope = `${liveIndependent} AND f.id IN (WITH RECURSIVE reachable(flow_id,offer_id,depth) AS (
  SELECT flow_id,offer_id,0 FROM flow_offer_pool WHERE weight>0
  UNION ALL SELECT r.flow_id,o.alternative_offer_id,r.depth+1 FROM reachable r JOIN offers o ON o.id=r.offer_id
  WHERE r.depth<${MAX_ALTERNATIVE_HOPS - 1} AND o.conversion_cap_enabled=1 AND (o.daily_cap IS NOT NULL OR o.total_cap IS NOT NULL) AND COALESCE(o.alternative_offer_id,'')<>''
) SELECT flow_id FROM reachable WHERE CAST(offer_id AS TEXT)=?) ORDER BY f.id`;
const domainScope = `${liveIndependent} AND c.domain_id=? ORDER BY f.id`;

/** Revalidate a shared object against its live dependants, then atomically bind the full dependant set. */
export async function prepareIndependentTargetEdit(
  db: D1Database,
  entity: "offers" | "domains",
  id: string,
  next: Row,
  requestUrl: string,
  trackerOrigin?: string,
): Promise<{ error: string } | { guard: (query: EntityQuery) => EntityQuery }> {
  const scope = entity === "offers" ? offerScope : domainScope;
  const rows = await queryAll<Row>(db, scope, [id]);
  const guards: Guard[] = [];
  for (const row of rows) {
    const detail = await loadFlowDetail(db, String(row.id));
    if (!detail || detail.schema_revision !== row.schema_revision || detail.runtime_revision !== row.runtime_revision)
      return { error: "dependent independent Flow changed; reload before saving" };
    const result = await prepareIndependentOfferTargets(db, detail, requestUrl, {
      trackerOrigin,
      // The live pair's Campaign, never the mirror: a shared Flow's per-Campaign domain is what
      // this dependant actually serves traffic through.
      campaignId: String(row.campaign_id),
      ...(entity === "offers" ? { offer: { ...next, id, archived_at: null } } : { domain: { ...next, id } }),
    });
    if ("error" in result) return result;
    guards.push(result);
  }
  const joined = combineIndependentTargetGuards(guards);
  return {
    guard(query) {
      return {
        sql: `${query.sql} AND (SELECT json_group_array(json_array(id,campaign_id,schema_revision,runtime_revision,generation)) FROM (${scope}))=? AND ${joined.sql}`,
        params: [
          ...query.params,
          id,
          JSON.stringify(
            rows.map((row) => [row.id, row.campaign_id, row.schema_revision, row.runtime_revision, row.generation]),
          ),
          ...joined.params,
        ],
      };
    },
  };
}

/** Lifecycle writes must also preserve Offers that a live capacity fallback can execute. */
export function guardIndependentOfferLifecycle(query: EntityQuery, id: string): EntityQuery {
  return { sql: `${query.sql} AND NOT EXISTS (${offerScope})`, params: [...query.params, id] };
}

export async function independentOfferIsReferenced(db: D1Database, id: string): Promise<boolean> {
  return Boolean(await queryOne(db, offerScope, [id]));
}
