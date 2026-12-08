import { loadFlowDetail, toFlowConfig, type FlowConfig } from "./flow-config";
import { queryAll, queryOne } from "../infra/db";
import { saveFlowRuntimeVersion, saveLandingRuntimeVersion, type LandingRuntimeVersion } from "./runtime-versions";
import { independentLandingShapeError } from "./independent-activation";
import {
  saveFlowDeliveryVersion,
  saveLandingDeliveryVersion,
  loadFlowDeliveryVersion,
  loadLandingDeliveryVersion,
  type LandingDeliveryVersion,
  type FlowDeliveryVersion,
} from "./runtime-delivery-versions";
import { isLandingRedirectTemplate } from "./click-response";
import {
  landingPublicationGuard,
  saveLandingPublicationSnapshot,
  publicationContextReference,
  combineLandingPublicationGuards,
  type LandingPublicationGuard,
} from "./landing-publication-guard";
import { canPublishLandingDeliveryV2 } from "../../shared/landing-delivery-release";
import { activeFlowCampaignScopeSql, landingFlowCampaignScopeSql } from "./flow-visibility";

type Row = Record<string, unknown>;
type WriteGuard = { sql: string; params: unknown[] };
type LandingRow = {
  id: unknown;
  html: unknown;
  type?: unknown;
  url?: unknown;
  redirect_type?: unknown;
  action_type?: unknown;
  action_payload?: unknown;
};
export type LandingPublicationEnvironment = { LANDING_DELIVERY_PUBLISHER?: string };
export interface DeliveryPublicationContext extends LandingPublicationEnvironment {
  fallbackOfferId?: string;
  requestUrl?: string;
  trackerOrigin?: string;
  campaign?: Row;
  domain?: Row;
}

export class LandingDeliveryPublisherRequiredError extends Error {
  readonly code = "landing_delivery_publisher_required";
  constructor() {
    super(
      "This delivery change requires Landing publisher 2; save an inactive draft until the compatibility release is complete",
    );
    this.name = "LandingDeliveryPublisherRequiredError";
  }
}

function detailedFlow(detail: Row): FlowConfig {
  return {
    ...toFlowConfig(detail),
    rows: ((detail.schema_rows as Row[]) ?? []).map((row) => ({
      landingId: (row.landing_id as string) || null,
      offerId: (row.offer_id as string) || null,
      weight: Number(row.weight),
      position: Number(row.position),
    })),
    landingPool: ((detail.landing_pool as Row[]) ?? []).map((row) => ({
      landingId: String(row.landing_id),
      weight: Number(row.weight),
      position: Number(row.position),
    })),
    offerPool: ((detail.offer_pool as Row[]) ?? []).map((row) => ({
      offerId: String(row.offer_id),
      weight: Number(row.weight),
      position: Number(row.position),
    })),
  };
}

function effectivePairs(flow: FlowConfig, fallbackOfferId: string) {
  const positive = [...(flow.rows ?? [])]
    .sort((left, right) => left.position - right.position)
    .map((row, slot) => ({ ...row, rowId: `row:${slot}` }))
    .filter((row) => row.weight > 0);
  return (
    positive.length ? positive : [{ rowId: "fallback", landingId: null, offerId: null, weight: 100, position: 0 }]
  ).map((row) => ({
    rowId: row.rowId,
    landingId: row.landingId || flow.landingId || "",
    offerId: row.offerId || flow.offerId || fallbackOfferId,
    weight: row.weight,
    position: row.position,
  }));
}

function referencedLandings(flow: FlowConfig): string[] {
  if (flow.directUrl || flow.actionType) return [];
  return [
    ...new Set(
      flow.landingOfferMode === "independent"
        ? (flow.landingPool ?? []).filter((row) => row.weight > 0).map((row) => row.landingId)
        : effectivePairs(flow, "")
            .map((row) => row.landingId)
            .filter(Boolean),
    ),
  ];
}

function deliveryShape(flow: FlowConfig, fallbackOfferId: string) {
  return {
    mode: flow.landingOfferMode,
    offerSelection: flow.offerSelection ?? "before_click",
    ...(flow.landingOfferMode === "independent"
      ? {
          landingPool: (flow.landingPool ?? []).filter((row) => row.weight > 0),
          offerPool: (flow.offerPool ?? []).filter((row) => row.weight > 0),
        }
      : { pairs: effectivePairs(flow, fallbackOfferId) }),
  };
}

/** Stage A may reuse authenticated history, but must never mint a new v2 payload. */
function landingDeliveryMatches(saved: LandingDeliveryVersion, row: LandingRow): boolean {
  if (saved.delivery.kind === "local") {
    return row.type === "local" && row.html === saved.delivery.html && row.url == null;
  }
  if (saved.delivery.kind === "preload") {
    return row.type === "preload" && row.html == null && row.url === saved.delivery.url;
  }
  if (saved.delivery.kind === "action") {
    return (
      row.type === "action" &&
      row.html == null &&
      row.url == null &&
      row.action_type === saved.delivery.actionType &&
      (row.action_payload ?? null) === saved.delivery.actionPayload
    );
  }
  return (
    row.type === "redirect" &&
    row.html == null &&
    row.url === saved.delivery.url &&
    row.redirect_type === saved.delivery.redirectType
  );
}

async function existingDeliveryVersion(
  db: D1Database,
  flow: FlowConfig,
  content: Map<string, LandingRow>,
  fallbackOfferId: string,
): Promise<FlowDeliveryVersion | null> {
  const candidates = await queryAll<{ flow_version_id: string }>(
    db,
    "SELECT flow_version_id FROM runtime_flow_versions WHERE flow_id=? AND schema_revision=? AND json_type(payload_json,'$.v')='integer' AND json_extract(payload_json,'$.v')=2 ORDER BY created_at DESC,flow_version_id",
    [flow.flowId, flow.schemaRevision],
  );
  const expected = deliveryShape(flow, fallbackOfferId);
  for (const candidate of candidates) {
    const version = await loadFlowDeliveryVersion(db, flow.flowId, candidate.flow_version_id);
    if (!version || version.campaignId !== String(flow.campaignId) || version.schemaRevision !== flow.schemaRevision)
      continue;
    const actual = {
      mode: version.mode,
      offerSelection: version.offerSelection,
      ...(version.mode === "independent"
        ? {
            landingPool: version.landingPool.map(({ landingVersionId: _version, ...row }) => row),
            offerPool: version.offerPool,
          }
        : { pairs: version.pairs.map(({ landingVersionId: _version, ...row }) => row) }),
    };
    if (JSON.stringify(actual) !== JSON.stringify(expected)) continue;
    const entries = version.mode === "independent" ? version.landingPool : version.pairs.filter((row) => row.landingId);
    let matches = true;
    for (const entry of entries) {
      const saved = await loadLandingDeliveryVersion(db, entry.landingId, entry.landingVersionId!);
      const row = content.get(entry.landingId);
      if (!saved || !row || !landingDeliveryMatches(saved, row)) {
        matches = false;
        break;
      }
    }
    if (matches) return version;
  }
  return null;
}

async function isExistingLegacyAfter(db: D1Database, flow: FlowConfig, fallbackOfferId: string): Promise<boolean> {
  if (flow.landingOfferMode !== "paired" || flow.offerSelection !== "after_click") return false;
  const hadV2 = await queryOne(
    db,
    "SELECT 1 FROM runtime_flow_versions WHERE flow_id=? AND json_type(payload_json,'$.v')='integer' AND json_extract(payload_json,'$.v')=2 LIMIT 1",
    [flow.flowId],
  );
  if (hadV2) return false;
  const original = await loadFlowDetail(db, flow.flowId);
  return Boolean(
    original &&
    original.state === "active" &&
    original.schema_revision === flow.schemaRevision &&
    String(original.campaign_id) === String(flow.campaignId) &&
    JSON.stringify(deliveryShape(detailedFlow(original), fallbackOfferId)) ===
      JSON.stringify(deliveryShape(flow, fallbackOfferId)),
  );
}

/** Persist the prepared schema before its mutable parent can become executable. No KV lease. */
export async function prepareFlowDeliveryRuntime(
  db: D1Database,
  detail: Row,
  context: DeliveryPublicationContext = {},
  landingOverride?: LandingRow,
): Promise<LandingPublicationGuard> {
  const flow = detailedFlow(detail);
  if (flow.directUrl || flow.actionType) return landingPublicationGuard([]);
  const campaign = flow.campaignId
    ? await queryOne<Row>(db, "SELECT id,default_offer_id,domain_id FROM campaigns WHERE id=?", [flow.campaignId])
    : null;
  const nextCampaign = context.campaign ?? campaign;
  const domainId = String(nextCampaign?.domain_id || "");
  const domain = domainId
    ? await queryOne<Row>(db, "SELECT id,hostname,status,archived_at FROM domains WHERE id=?", [domainId])
    : null;
  const nextDomain = context.domain && String(context.domain.id) === domainId ? context.domain : domain;
  const audiences = [
    ...new Set([
      context.requestUrl ? new URL(context.requestUrl).origin : "https://tracker.invalid",
      ...(context.trackerOrigin ? [new URL(context.trackerOrigin).origin] : []),
      ...(nextDomain?.hostname ? [new URL("https://" + nextDomain.hostname).origin] : []),
    ]),
  ];
  const snapshots: LandingRow[] = [];
  const content: LandingRow[] = [];
  for (const id of referencedLandings(flow)) {
    const row = await queryOne<LandingRow>(
      db,
      "SELECT id,html,type,url,redirect_type,action_type,action_payload FROM landings WHERE id=? AND state='active' AND archived_at IS NULL",
      [id],
    );
    if (!row) throw new Error("Landing changed before runtime preparation");
    const next = landingOverride && String(landingOverride.id) === id ? landingOverride : row;
    const controlled = flow.landingOfferMode === "independent" || flow.offerSelection === "after_click";
    if (
      controlled &&
      independentLandingShapeError(
        next.type,
        next.html,
        next.url,
        next.redirect_type,
        "https://tracker.invalid",
        next.action_type,
      )
    )
      throw new Error("Landing delivery requires local HTML with an explicit CTA or a valid Redirect URL");
    if (
      (next.type === "redirect" || next.type === "preload") &&
      audiences.some((audience) => typeof next.url !== "string" || !isLandingRedirectTemplate(next.url, audience))
    )
      throw new Error("Landing Redirect URL must be outside the tracker and Campaign domains");
    if (!["local", "redirect", "preload", "action"].includes(String(next.type)))
      throw new Error("Unsupported Landing delivery type");
    snapshots.push(row);
    content.push({ ...next, id });
  }
  const fallback = context.fallbackOfferId ?? String(nextCampaign?.default_offer_id || "");
  const [prepared] = await attachRuntimeVersions(db, [flow], content, fallback, context);
  const requiresVersion =
    flow.landingOfferMode === "independent" ||
    (flow.offerSelection === "after_click" && canPublishLandingDeliveryV2(context)) ||
    content.some((row) => row.type === "redirect" || row.type === "preload" || row.type === "action");
  if (requiresVersion && !prepared?.flowVersionId) throw new Error("Flow runtime preparation failed");
  const references = [];
  // Pin the original read bytes, including when the new Landing content was prepared above.
  for (const snapshot of snapshots) references.push(await saveLandingPublicationSnapshot(db, snapshot));
  if (flow.campaignId)
    references.push(
      publicationContextReference(
        "campaign",
        flow.campaignId,
        campaign ? [campaign.id, campaign.default_offer_id, campaign.domain_id] : null,
      ),
    );
  if (domain)
    references.push(
      publicationContextReference("domain", domainId, [domain.id, domain.hostname, domain.status, domain.archived_at]),
    );
  return landingPublicationGuard(references);
}

/** Compatibility name retained for independent-only callers. */
export async function prepareIndependentRuntime(
  db: D1Database,
  detail: Row,
  landingOverride?: LandingRow,
): Promise<WriteGuard> {
  return prepareFlowDeliveryRuntime(db, detail, {}, landingOverride);
}

/** Domain edits must preserve the anti-loop boundary for paired and independent Landings. */
export async function prepareDeliveryDomainEdit(
  db: D1Database,
  domainId: string,
  next: Row,
  context: DeliveryPublicationContext,
): Promise<WriteGuard | { error: string }> {
  const scope = `${activeFlowCampaignScopeSql("c.domain_id = ?")} ORDER BY id`;
  const revisions = await queryAll<Row>(db, scope, [domainId, domainId]);
  const guards: LandingPublicationGuard[] = [];
  for (const revision of revisions) {
    const detail = await loadFlowDetail(db, String(revision.id));
    if (
      !detail ||
      detail.schema_revision !== revision.schema_revision ||
      detail.runtime_revision !== revision.runtime_revision
    )
      return { error: "Dependent Flow changed; reload before saving the domain" };
    // The immutable payload is keyed by Campaign, so a shared Flow must be prepared once per
    // association rather than once for whichever Campaign its mirror column happens to name.
    const scoped = { ...detail, campaign_id: String(revision.campaign_id) };
    try {
      guards.push(await prepareFlowDeliveryRuntime(db, scoped, { ...context, domain: { ...next, id: domainId } }));
    } catch (error) {
      if (/Landing Redirect URL/.test(String(error)))
        return { error: "Domain would make an active Landing Redirect point back to its tracker" };
      throw error;
    }
  }
  const combined = combineLandingPublicationGuards(guards);
  return {
    sql: `(SELECT json_group_array(json_array(id,schema_revision,runtime_revision,campaign_id,generation)) FROM (${scope}))=? AND ${combined.sql}`,
    params: [
      domainId,
      domainId,
      JSON.stringify(
        revisions.map((row) => [row.id, row.schema_revision, row.runtime_revision, row.campaign_id, row.generation]),
      ),
      ...combined.params,
    ],
  };
}

/** Prepare every live dependent version before a Landing content UPDATE becomes visible. */
export async function prepareLandingRuntimeUpdate(
  db: D1Database,
  landingId: string,
  next: Row,
  context: DeliveryPublicationContext = {},
): Promise<WriteGuard> {
  const scope = `${landingFlowCampaignScopeSql()} ORDER BY id`;
  const args = [landingId, landingId, landingId, landingId, landingId, landingId];
  const revisions = await queryAll<{
    id: number;
    schema_revision: string;
    runtime_revision: string;
    campaign_id: string;
  }>(db, scope, args);
  const guards: LandingPublicationGuard[] = [];
  const generations: Array<{ campaignId: string; generation: number | null }> = [];
  for (const revision of revisions) {
    const detail = await loadFlowDetail(db, String(revision.id));
    if (
      !detail ||
      detail.schema_revision !== revision.schema_revision ||
      detail.runtime_revision !== revision.runtime_revision
    )
      throw new Error("Dependent Flow changed during Landing preparation");
    const campaignId = String(revision.campaign_id);
    const generation = await queryOne<{ generation: number }>(
      db,
      "SELECT generation FROM flow_campaign_publications WHERE campaign_id=?",
      [campaignId],
    );
    generations.push({ campaignId, generation: generation?.generation ?? null });
    // Same Campaign-scoped preparation as the domain guard: the payload's campaignId must be the
    // association's Campaign, not the Flow's legacy mirror column.
    guards.push(
      await prepareFlowDeliveryRuntime(db, { ...detail, campaign_id: campaignId }, context, {
        ...next,
        id: landingId,
        html: next.html,
      }),
    );
  }
  const combined = combineLandingPublicationGuards(guards);
  return {
    sql:
      "(SELECT json_group_array(json_array(id,schema_revision,runtime_revision)) FROM (" +
      scope +
      "))=? AND NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE (SELECT generation FROM flow_campaign_publications WHERE campaign_id=json_extract(ref.value,'$.campaignId')) IS NOT json_extract(ref.value,'$.generation'))" +
      " AND " +
      combined.sql,
    params: [
      ...args,
      JSON.stringify(revisions.map((row) => [row.id, row.schema_revision, row.runtime_revision])),
      JSON.stringify(generations),
      ...combined.params,
    ],
  };
}

/** Admin-only history. Clicks never create history rows. */
export async function attachRuntimeVersions(
  db: D1Database,
  flows: readonly FlowConfig[],
  landings: readonly LandingRow[],
  fallbackOfferId = "",
  environment: LandingPublicationEnvironment = {},
): Promise<FlowConfig[]> {
  const byId = new Map(landings.map((row) => [String(row.id), row]));
  const savedV1 = new Map<string, Promise<LandingRuntimeVersion | null>>();
  const savedV2 = new Map<string, Promise<LandingDeliveryVersion>>();
  const result: FlowConfig[] = [];
  for (const flow of flows) {
    if (flow.directUrl || flow.actionType) {
      result.push(flow);
      continue;
    }
    const ids = referencedLandings(flow);
    const v2 =
      ids.some(
        (id) =>
          byId.get(id)?.type === "redirect" || byId.get(id)?.type === "preload" || byId.get(id)?.type === "action",
      ) ||
      (flow.landingOfferMode === "paired" && flow.offerSelection === "after_click");
    if (!v2 && flow.landingOfferMode !== "independent") {
      result.push(flow);
      continue;
    }
    if (v2) {
      if (!canPublishLandingDeliveryV2(environment)) {
        if (flow.state !== "active") {
          result.push(flow);
          continue;
        }
        const existing = await existingDeliveryVersion(db, flow, byId, fallbackOfferId);
        if (existing) {
          result.push({ ...flow, flowDeliveryVersion: 2, flowVersionId: existing.flowVersionId });
          continue;
        }
        if (
          ids.every((id) => byId.get(id)?.type === "local") &&
          (await isExistingLegacyAfter(db, flow, fallbackOfferId))
        ) {
          result.push(flow);
          continue;
        }
        throw new LandingDeliveryPublisherRequiredError();
      }
      try {
        const versions = new Map<string, string>();
        for (const id of ids) {
          const row = byId.get(id);
          if (!row) throw new Error("Landing unavailable");
          if (!savedV2.has(id))
            savedV2.set(
              id,
              saveLandingDeliveryVersion(db, {
                v: 2,
                landingId: id,
                delivery:
                  row.type === "redirect"
                    ? {
                        kind: "redirect",
                        url: row.url,
                        redirectType: row.redirect_type,
                        cta: { kind: "external_query", parameter: "_cta" },
                      }
                    : row.type === "preload"
                      ? {
                          kind: "preload",
                          url: row.url,
                          cta: { kind: "anchor_href", placeholder: "{offer}" },
                        }
                      : row.type === "action"
                        ? {
                            kind: "action",
                            actionType: row.action_type,
                            actionPayload: row.action_payload ?? null,
                          }
                        : { kind: "local", html: row.html, cta: { kind: "anchor_href", placeholder: "{offer}" } },
              }),
            );
          versions.set(id, (await savedV2.get(id)!).landingVersionId);
        }
        const base = {
          v: 2,
          campaignId: String(flow.campaignId || ""),
          flowId: flow.flowId,
          schemaRevision: flow.schemaRevision,
          offerSelection: flow.offerSelection ?? "before_click",
        };
        const payload =
          flow.landingOfferMode === "independent"
            ? {
                ...base,
                mode: "independent",
                landingPool: (flow.landingPool ?? [])
                  .filter((row) => row.weight > 0)
                  .map((row) => ({ ...row, landingVersionId: versions.get(row.landingId) })),
                offerPool: (flow.offerPool ?? []).filter((row) => row.weight > 0),
              }
            : {
                ...base,
                mode: "paired",
                pairs: effectivePairs(flow, fallbackOfferId).map((row) => ({
                  ...row,
                  landingVersionId: row.landingId ? versions.get(row.landingId) : null,
                })),
              };
        const version = await saveFlowDeliveryVersion(db, payload);
        result.push({ ...flow, flowDeliveryVersion: 2, flowVersionId: version.flowVersionId });
      } catch (error) {
        if (!/Invalid runtime delivery version|Landing unavailable/.test(String(error))) throw error;
        result.push({ ...flow, flowVersionId: null });
      }
      continue;
    }
    const offerPool = (flow.offerPool ?? []).filter((entry) => entry.weight > 0);
    const landingPool = [];
    let valid = Boolean(flow.campaignId && flow.schemaRevision && offerPool.length);
    for (const entry of (flow.landingPool ?? []).filter((row) => row.weight > 0)) {
      if (!savedV1.has(entry.landingId)) {
        const content = byId.get(entry.landingId)?.html;
        savedV1.set(
          entry.landingId,
          typeof content === "string"
            ? saveLandingRuntimeVersion(db, { landingId: entry.landingId, html: content })
            : Promise.resolve(null),
        );
      }
      const version = await savedV1.get(entry.landingId)!;
      if (!version) {
        valid = false;
        continue;
      }
      landingPool.push({ ...entry, landingVersionId: version.contentHash });
    }
    const version = valid
      ? await saveFlowRuntimeVersion(db, {
          v: 1,
          campaignId: flow.campaignId!,
          flowId: flow.flowId,
          schemaRevision: flow.schemaRevision!,
          offerSelection: flow.offerSelection ?? "before_click",
          landingPool,
          offerPool,
        })
      : null;
    result.push({ ...flow, flowVersionId: version?.flowVersionId ?? null });
  }
  return result;
}

export const attachIndependentRuntimeVersions = attachRuntimeVersions;
