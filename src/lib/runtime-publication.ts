import type { FlowConfig } from "./flow-config";
import { saveFlowRuntimeVersion, saveLandingRuntimeVersion, type LandingRuntimeVersion } from "./runtime-versions";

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
