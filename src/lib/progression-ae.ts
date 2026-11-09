import { progressionEventSchema } from "../../shared/progression-contract";

/** Validates all fields before returning a fresh, bounded datapoint. No tokens/URLs/PII. */
export function encodeProgressionEvent(input: unknown): AnalyticsEngineDataPoint {
  const parsed = progressionEventSchema.safeParse(input);
  if (!parsed.success) throw new Error("invalid progression event");
  const event = parsed.data;
  return {
    indexes: [event.campaignId],
    blobs: [
      event.schema, // b1
      event.kind, // b2
      event.eventId, // b3: observation identity, not an AE deduplication key
      event.clickId, // b4: internal entry ID, never the signed Ct3 token
      event.flowId, // b5
      event.landingId, // b6
      event.actualOfferId, // b7: empty for landing_view, including Before
      event.sourceId, // b8
      event.occurredAt, // b9: server response preparation time
      event.flowSchemaRevision, // b10: decision snapshot, not capture generation
      event.selectionStage, // b11
      event.captureGeneration, // b12: probe:<uuid> is reserved for synthetic events
      event.responseKind, // b13
      event.country, // b14
      event.device, // b15
      event.os, // b16
      event.browser, // b17; b18..20 reserved
    ],
    doubles: [1, event.fromLanding ? 1 : 0], // d1 count, d2 fromLanding; d3..20 reserved
  };
}

/** writeDataPoint is nonblocking, not a delivery receipt. Never retry here. */
export function writeProgressionEvent(dataset: AnalyticsEngineDataset, input: unknown): void {
  dataset.writeDataPoint(encodeProgressionEvent(input));
}
