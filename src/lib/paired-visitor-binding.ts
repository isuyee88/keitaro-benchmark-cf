import type { FlowConfig } from "./flow-config";
import { pickWeightedByHash } from "./click-flow-select";
import {
  dispatchVisitorBinding,
  resolveBindingPolicy,
  type VisitorBundleStub,
  type VisitorPairedRow,
} from "./visitor-binding";
import type { IndependentVisitorBindingContext } from "./independent-visitor-binding";

/** Weight is attached to complete pairs; selecting an Offer never creates a new Landing/Offer combination. */
export function pickPairedRow(rows: readonly VisitorPairedRow[], seed: number): VisitorPairedRow {
  const picked = pickWeightedByHash(rows, seed);
  if (!picked) throw new Error("No eligible paired targets");
  return picked;
}

export function pairedRows(flow: FlowConfig, tokenOfferId: string): readonly VisitorPairedRow[] {
  const rows = (flow.rows ?? []).filter((row) => row.weight > 0);
  return rows.length
    ? rows.map((row) => ({
        landingId: row.landingId || flow.landingId || "",
        offerId: row.offerId || flow.offerId || tokenOfferId,
        weight: row.weight,
      }))
    : [{ landingId: flow.landingId || "", offerId: flow.offerId || tokenOfferId, weight: 1 }];
}

/** The hash includes effective fallback pairs, so an old binding cannot survive a target/configuration change. */
export async function pairedVisitorBinding(
  stub: VisitorBundleStub,
  context: IndependentVisitorBindingContext,
  flow: FlowConfig,
  tokenOfferId: string,
  seed: number,
  rows: readonly VisitorPairedRow[] = pairedRows(flow, tokenOfferId),
): Promise<{ landingId: string; offerId: string }> {
  if (!rows.length) throw new Error("No eligible paired targets");
  const proposed = pickPairedRow(rows, seed);
  const policy = resolveBindingPolicy(context);
  if (!policy) return proposed;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      JSON.stringify(["paired:v1", flow.schemaRevision ?? "legacy", flow.runtimeRevision ?? "legacy", rows]),
    ),
  );
  return dispatchVisitorBinding(
    stub,
    context,
    policy,
    {
      flowVersionId: [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join(""),
      stage: "entry",
      selectionStage: "before",
      eligibleLandingIds: [...new Set(rows.map((row) => row.landingId).filter(Boolean))],
      eligibleOfferIds: [...new Set(rows.map((row) => row.offerId).filter(Boolean))],
      proposedLandingId: proposed.landingId,
      proposedOfferId: proposed.offerId,
      pairedRows: rows,
      rowSeed: seed,
    },
    flow.flowId,
  );
}
