import { z } from "zod";

/** Independent of the entry CLICK_AE contract. Slot changes require a new version. */
export const PROGRESSION_SCHEMA = "progression.v1";
export const PROGRESSION_DATASETS = {
  production: "keitaro_progression_events",
  preview: "keitaro_progression_events_preview",
} as const;
export const PROGRESSION_PROBE_PREFIX = "probe:";
export const progressionProbeId = z.uuid();

// New independent-mode objects have numeric internal IDs. No truncation or free text.
const id = z.string().regex(/^[1-9][0-9]{0,19}$/);
const optionalId = z.union([id, z.literal("")]);
const machineLabel = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9 ._-]*$/);
const isoUtc = z.string().refine((value) => {
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value;
});

export const progressionEventSchema = z
  .object({
    schema: z.literal(PROGRESSION_SCHEMA),
    kind: z.enum(["landing_view", "offer_visit"]),
    eventId: z.uuid(),
    clickId: z.uuid(),
    campaignId: id,
    flowId: id,
    landingId: optionalId,
    actualOfferId: optionalId,
    sourceId: optionalId,
    occurredAt: isoUtc,
    // Flow writes generate UUIDs; migration 0033 and old snapshots use this sentinel.
    flowSchemaRevision: z.union([z.uuid(), z.literal("legacy")]),
    selectionStage: z.enum(["before", "after"]),
    captureGeneration: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9:_-]+$/),
    responseKind: z.enum(["html", "http301", "http302", "meta", "js"]),
    country: z.string().regex(/^(?:[A-Z]{2})?$/),
    device: z.enum(["", "unknown", "desktop", "mobile", "tablet", "bot"]),
    os: machineLabel,
    browser: machineLabel,
    fromLanding: z.boolean(),
  })
  .strict()
  .refine((event) =>
    event.kind === "landing_view"
      ? event.landingId !== "" && event.actualOfferId === "" && !event.fromLanding && event.responseKind === "html"
      : event.actualOfferId !== "" && event.responseKind !== "html" && event.fromLanding === (event.landingId !== ""),
  );

export type ProgressionEvent = z.infer<typeof progressionEventSchema>;
