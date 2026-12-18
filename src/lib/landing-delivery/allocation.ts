/**
 * Landing/offer eligibility checks, entry allocation, capability verification, and progression observation.
 *
 * @module lib/landing-delivery/allocation
 */

import { PROGRESSION_SCHEMA } from "../../../shared/progression-contract";
import { prepareStmt, queryOne } from "../../infra/db";
import type { Ct3TokenPayload, Env } from "../../types";
import { CTA_TOKEN_MAX_TTL_SECONDS, type CtaDeliveryTokenPayload } from "../cta-token";
import { RuntimeStorageError } from "../independent-runtime";
import { writeProgressionEvent } from "../progression-ae";
import {
  loadLandingDeliveryVersion,
  type FlowDeliveryVersion,
  type LandingDeliveryVersion,
} from "../runtime-delivery-versions";
import { ordered, orderedPairs, pairedRows, primary, seed, storage, uniqueIds, weighted } from "./helpers";
import type { Allocation, DeliveryContext, LandingGateMeta, LandingReference, OfferReference } from "./types";

/** Queries active, non-archived landing or offer IDs from D1. */
export async function eligible(
  db: D1Database,
  kind: "landing" | "offer",
  ids: readonly string[],
): Promise<Set<string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Set();
  const marks = unique.map(() => "?").join(",");
  const result = await storage(() =>
    prepareStmt(
      primary(db),
      kind === "landing"
        ? `SELECT id FROM landings WHERE id IN (${marks}) AND state='active' AND archived_at IS NULL AND type IN ('local','redirect','preload','action')`
        : `SELECT id FROM offers WHERE id IN (${marks}) AND status='active' AND archived_at IS NULL`,
      unique,
    ).all<{ id: string | number }>(),
  );
  if (!result.success || !Array.isArray(result.results))
    throw new RuntimeStorageError("Landing eligibility unavailable");
  return new Set(result.results.map((row) => String(row.id)));
}

async function allocatePairedEntry(
  db: D1Database,
  version: Extract<FlowDeliveryVersion, { mode: "paired" }>,
  clickId: string,
): Promise<Allocation | null> {
  const before = version.offerSelection === "before_click";
  const rows = orderedPairs(version.pairs.filter((row) => row.weight > 0));
  const [landings, offers] = await Promise.all([
    eligible(
      db,
      "landing",
      rows.map((row) => row.landingId),
    ),
    eligible(
      db,
      "offer",
      rows.filter((row) => before || !row.landingId).map((row) => row.offerId),
    ),
  ]);
  const pairs = rows.filter(
    (row) =>
      (!row.landingId || landings.has(row.landingId)) && (!before && row.landingId ? true : offers.has(row.offerId)),
  );
  const rowSeed = seed(`${clickId}:pair`);
  const row = weighted(pairs, rowSeed);
  if (!row) return null;
  const offerId = before || !row.landingId ? row.offerId : "";
  return {
    landingId: row.landingId,
    offerId,
    ...(row.landingId ? { reference: { landingId: row.landingId, landingVersionId: row.landingVersionId! } } : {}),
    choice: {
      flowVersionId: version.flowVersionId,
      stage: "entry",
      selectionStage: before ? "before" : "after",
      eligibleLandingIds: uniqueIds(pairs.map((pair) => pair.landingId)),
      eligibleOfferIds: uniqueIds(pairs.map((pair) => pair.offerId)),
      proposedLandingId: row.landingId,
      proposedOfferId: offerId,
      pairedRows: pairedRows(pairs),
      rowSeed,
    },
  };
}

function filterWeightedActive<T extends { weight: number; position: number }>(
  pool: readonly T[],
  activeIds: Set<string>,
  getId: (row: T) => string,
): T[] {
  return ordered(
    pool.filter((row) => row.weight > 0 && activeIds.has(getId(row))),
    getId,
  );
}

async function allocateIndependentEntry(
  db: D1Database,
  version: Extract<FlowDeliveryVersion, { mode: "independent" }>,
  clickId: string,
): Promise<Allocation | null> {
  const before = version.offerSelection === "before_click";
  const needsOffer = before || version.landingPool.length === 0;
  const [landingIds, offerIds] = await Promise.all([
    eligible(
      db,
      "landing",
      version.landingPool.map((row) => row.landingId),
    ),
    needsOffer
      ? eligible(
          db,
          "offer",
          version.offerPool.map((row) => row.offerId),
        )
      : Promise.resolve(new Set<string>()),
  ]);
  const landings = filterWeightedActive(version.landingPool, landingIds, (row) => row.landingId);
  const offers = filterWeightedActive(version.offerPool, offerIds, (row) => row.offerId);
  const landing = weighted(landings, seed(`${clickId}:landing`));
  const offer = needsOffer ? weighted(offers, seed(`${clickId}:offer`)) : undefined;
  if ((version.landingPool.length && !landing) || (needsOffer && !offer)) return null;
  const proposedLandingId = landing?.landingId ?? "";
  const proposedOfferId = offer?.offerId ?? "";
  return {
    landingId: proposedLandingId,
    offerId: proposedOfferId,
    reference: landing,
    choice: {
      flowVersionId: version.flowVersionId,
      stage: "entry",
      selectionStage: before ? "before" : "after",
      eligibleLandingIds: landings.map((row) => row.landingId),
      eligibleOfferIds: offers.map((row) => row.offerId),
      proposedLandingId,
      proposedOfferId,
    },
  };
}

/** Allocates a landing/offer target for an entry click according to the flow delivery version. */
export async function allocateEntry(
  db: D1Database,
  version: FlowDeliveryVersion,
  clickId: string,
): Promise<Allocation | null> {
  return version.mode === "paired"
    ? allocatePairedEntry(db, version, clickId)
    : allocateIndependentEntry(db, version, clickId);
}

/** Verifies that a sticky visitor-binding target remains valid for the current allocation. */
export function entryBindingValid(
  version: FlowDeliveryVersion,
  allocation: Allocation,
  target: { landingId: string; offerId: string },
): boolean {
  if (version.mode === "paired")
    return !!allocation.choice.pairedRows?.some(
      (row) =>
        row.landingId === target.landingId &&
        (version.offerSelection === "after_click" && row.landingId
          ? target.offerId === ""
          : row.offerId === target.offerId),
    );
  return (
    (version.landingPool.length
      ? allocation.choice.eligibleLandingIds.includes(target.landingId)
      : target.landingId === "") &&
    (version.offerSelection === "before_click" || !version.landingPool.length
      ? allocation.choice.eligibleOfferIds.includes(target.offerId)
      : target.offerId === "")
  );
}

/** Finds the active `LandingReference` for `landingId` within `version`. */
export function referenceFor(version: FlowDeliveryVersion, landingId: string): LandingReference | undefined {
  if (version.mode === "independent")
    return version.landingPool.find((row) => row.weight > 0 && row.landingId === landingId);
  const pair = version.pairs.find((row) => row.weight > 0 && row.landingId === landingId);
  return pair?.landingVersionId ? { landingId, landingVersionId: pair.landingVersionId } : undefined;
}

/** Loads an immutable landing delivery version and current gate metadata if the landing is active. */
export async function landingFor(
  db: D1Database,
  reference: LandingReference,
): Promise<{ landing: LandingDeliveryVersion; gate: LandingGateMeta } | null> {
  const landing = await storage(() =>
    loadLandingDeliveryVersion(primary(db), reference.landingId, reference.landingVersionId),
  );
  if (!landing) return null;
  const current = await storage(() =>
    queryOne<{
      type: string;
      gate_enabled?: number | null;
      gate_mode?: string | null;
      gate_ttl_seconds?: number | null;
    }>(
      primary(db),
      "SELECT type, gate_enabled, gate_mode, gate_ttl_seconds FROM landings WHERE id=? AND state='active' AND archived_at IS NULL",
      [reference.landingId],
    ),
  );
  if (current?.type !== landing.delivery.kind) return null;
  return {
    landing,
    gate: {
      gate_enabled: current.gate_enabled,
      gate_mode: current.gate_mode,
      gate_ttl_seconds: current.gate_ttl_seconds,
    },
  };
}

/** Emits a `landing_view` progression event to Analytics Engine when observation is enabled. */
export function observeLanding(
  env: Env,
  input: DeliveryContext,
  version: FlowDeliveryVersion,
  root: Ct3TokenPayload,
  landingId: string,
  kind: "html" | "http302" | "meta" | "js",
  enabled: boolean,
  nowMs: number,
): void {
  if (input.dryRun) return;
  const generation = input.captureGeneration;
  if (
    !enabled ||
    !generation ||
    !/^[A-Za-z0-9:_-]{1,128}$/.test(generation) ||
    generation.startsWith("probe:") ||
    typeof env.PROGRESSION_AE?.writeDataPoint !== "function"
  )
    return;
  try {
    writeProgressionEvent(env.PROGRESSION_AE, {
      schema: PROGRESSION_SCHEMA,
      kind: "landing_view",
      eventId: crypto.randomUUID(),
      clickId: root.clickId,
      campaignId: version.campaignId,
      flowId: version.flowId,
      landingId,
      actualOfferId: "",
      sourceId: root.sourceId || "",
      occurredAt: new Date(nowMs).toISOString(),
      flowSchemaRevision: version.schemaRevision,
      selectionStage: version.offerSelection === "before_click" ? "before" : "after",
      captureGeneration: generation,
      responseKind: kind,
      ...input.dimensions,
      fromLanding: false,
    });
  } catch {
    /* A failed observation never repeats navigation. */
  }
}

/** Validates that a CTA delivery capability token matches the flow version, audience, and TTL bounds. */
export function capabilityMatches(
  p: CtaDeliveryTokenPayload,
  version: FlowDeliveryVersion,
  audience: string,
  nowMs: number,
): boolean {
  const now = Math.floor(nowMs / 1000);
  return (
    p.v === 2 &&
    p.aud === audience &&
    p.mode === version.mode &&
    p.campaignId === version.campaignId &&
    p.flowId === version.flowId &&
    p.flowVersionId === version.flowVersionId &&
    p.schemaRevision === version.schemaRevision &&
    p.stage === version.offerSelection &&
    p.expiresAt > now &&
    p.issuedAt <= now + 300 &&
    p.expiresAt > p.issuedAt &&
    p.expiresAt - p.issuedAt <= CTA_TOKEN_MAX_TTL_SECONDS &&
    (p.stage === "before_click" ? !!p.chosenOfferId : p.chosenOfferId === undefined)
  );
}

/** Returns eligible continuation offers for a CTA capability token. */
export function continuationOffers(version: FlowDeliveryVersion, p: CtaDeliveryTokenPayload): OfferReference[] {
  const rows =
    version.mode === "paired"
      ? orderedPairs(
          version.pairs.filter(
            (row) => row.landingId === p.landingId && row.landingVersionId === p.landingVersionId && row.weight > 0,
          ),
        )
      : ordered(
          version.offerPool.filter((row) => row.weight > 0),
          (row) => row.offerId,
        );
  return rows.filter((row) => p.stage === "after_click" || row.offerId === p.chosenOfferId);
}
