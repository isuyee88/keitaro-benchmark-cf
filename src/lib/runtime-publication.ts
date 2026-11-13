import { loadFlowDetail, toFlowConfig, type FlowConfig } from "./flow-config";
import { saveFlowRuntimeVersion, saveLandingRuntimeVersion, type LandingRuntimeVersion } from "./runtime-versions";
import { independentLandingShapeError } from "./independent-activation";

type Row = Record<string, unknown>;
type WriteGuard = { sql: string; params: unknown[] };

/** Persist the prepared schema before its mutable parent can become executable. No KV lease. */
export async function prepareIndependentRuntime(
  db: D1Database,
  detail: Row,
  landingOverride?: { id: string; html: unknown; type: unknown },
): Promise<WriteGuard> {
  const base = toFlowConfig(detail);
  const flow: FlowConfig = {
    ...base,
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
  const snapshots: Array<{ id: unknown; html: unknown; type: unknown }> = [];
  const content: Array<{ id: unknown; html: unknown }> = [];
  for (const entry of (flow.landingPool ?? []).filter((row) => row.weight > 0)) {
    const row = await db
      .prepare("SELECT id,html,type FROM landings WHERE id=? AND state='active' AND archived_at IS NULL")
      .bind(entry.landingId)
      .first<{ id: unknown; html: unknown; type: unknown }>();
    if (!row) throw new Error("Independent Landing changed before runtime preparation");
    const next = landingOverride?.id === entry.landingId ? landingOverride : row;
    const error = independentLandingShapeError(next.type, next.html);
    if (error) throw new Error(error);
    snapshots.push(row);
    content.push({ id: entry.landingId, html: next.html });
  }
  const [prepared] = await attachIndependentRuntimeVersions(db, [flow], content);
  if (!prepared?.flowVersionId) throw new Error("Independent Flow runtime preparation failed");
  return {
    sql: "NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS (SELECT 1 FROM landings WHERE id=json_extract(ref.value,'$.id') AND html IS json_extract(ref.value,'$.html') AND type=json_extract(ref.value,'$.type') AND state='active' AND archived_at IS NULL))",
    params: [JSON.stringify(snapshots)],
  };
}

/** Prepare every live dependent version before a Landing content UPDATE becomes visible. */
export async function prepareLandingRuntimeUpdate(db: D1Database, landingId: string, next: Row): Promise<WriteGuard> {
  const scope = `SELECT f.id,f.schema_revision,f.runtime_revision FROM flows f JOIN campaigns c ON c.id=f.campaign_id
    WHERE f.state='active' AND f.archived_at IS NULL AND c.state='active' AND c.archived_at IS NULL
    AND f.landing_offer_mode='independent' AND EXISTS (SELECT 1 FROM flow_landing_pool p WHERE p.flow_id=f.id AND p.landing_id=? AND p.weight>0) ORDER BY f.id`;
  const revisions = (
    await db.prepare(scope).bind(landingId).all<{ id: number; schema_revision: string; runtime_revision: string }>()
  ).results;
  const guards: WriteGuard[] = [];
  const generations: Array<{ campaignId: string; generation: number | null }> = [];
  for (const revision of revisions) {
    const detail = await loadFlowDetail(db, String(revision.id));
    if (
      !detail ||
      detail.schema_revision !== revision.schema_revision ||
      detail.runtime_revision !== revision.runtime_revision
    )
      throw new Error("Dependent Flow changed during Landing preparation");
    const campaignId = String(detail.campaign_id);
    const generation = await db
      .prepare("SELECT generation FROM flow_campaign_publications WHERE campaign_id=?")
      .bind(campaignId)
      .first<{ generation: number }>();
    generations.push({ campaignId, generation: generation?.generation ?? null });
    // Re-read after the generation capture so child changes are caught by the final guard.
    const stable = await loadFlowDetail(db, String(revision.id));
    if (
      !stable ||
      stable.schema_revision !== revision.schema_revision ||
      stable.runtime_revision !== revision.runtime_revision
    )
      throw new Error("Dependent Flow changed during Landing preparation");
    guards.push(await prepareIndependentRuntime(db, stable, { id: landingId, html: next.html, type: next.type }));
  }
  return {
    sql: `(SELECT json_group_array(json_array(id,schema_revision,runtime_revision)) FROM (${scope}))=?
      AND NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE (SELECT generation FROM flow_campaign_publications WHERE campaign_id=json_extract(ref.value,'$.campaignId')) IS NOT json_extract(ref.value,'$.generation'))${guards.map((guard) => ` AND ${guard.sql}`).join("")}`,
    params: [
      landingId,
      JSON.stringify(revisions.map((row) => [row.id, row.schema_revision, row.runtime_revision])),
      JSON.stringify(generations),
      ...guards.flatMap((guard) => guard.params),
    ],
  };
}

/** Admin publication only. Clicks consume these immutable versions without creating history rows. */
export async function attachIndependentRuntimeVersions(
  db: D1Database,
  flows: readonly FlowConfig[],
  landings: readonly { id: unknown; html: unknown }[],
): Promise<FlowConfig[]> {
  const html = new Map(landings.map((row) => [String(row.id), row.html]));
  const savedLandings = new Map<string, Promise<LandingRuntimeVersion | null>>();
  const result: FlowConfig[] = [];
  for (const flow of flows) {
    if (flow.landingOfferMode !== "independent") {
      result.push(flow);
      continue;
    }
    const offerPool = (flow.offerPool ?? []).filter((entry) => entry.weight > 0);
    const landingPool = [];
    let valid = Boolean(flow.campaignId && flow.schemaRevision && offerPool.length);
    for (const entry of (flow.landingPool ?? []).filter((row) => row.weight > 0)) {
      if (!savedLandings.has(entry.landingId)) {
        const content = html.get(entry.landingId);
        savedLandings.set(
          entry.landingId,
          typeof content === "string"
            ? saveLandingRuntimeVersion(db, { landingId: entry.landingId, html: content })
            : Promise.resolve(null),
        );
      }
      const version = await savedLandings.get(entry.landingId)!;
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
