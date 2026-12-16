/**
 * @module shared/progression-contract
 * Zod schema and TypeScript type for progression telemetry events.
 */
import { z } from "zod";
import { isClickIdIdentity } from "./click-id";
import { PROGRESSION_SCHEMA } from "./progression-constants";
export { PROGRESSION_SCHEMA, PROGRESSION_DATASETS, PROGRESSION_PROBE_PREFIX } from "./progression-constants";

/** Independent of the entry CLICK_AE contract. Slot changes require a new version. */
export const progressionProbeId = z.uuid();

// #UnifiedClickId：点击身份可为统一 ID（点分两段，2026-12-01 起）或历史 UUID。
const clickId = z.string().refine((value) => isClickIdIdentity(value), "clickId must be a unified click id or UUID");

// Capture-eligible objects have numeric internal IDs. No truncation or free text.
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

/** Zod schema validating an incoming progression telemetry event. */
export const progressionEventSchema = z
  .object({
    schema: z.literal(PROGRESSION_SCHEMA),
    kind: z.enum(["landing_view", "offer_visit"]),
    eventId: z.uuid(),
    clickId,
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
    // #348：offer redirect 类型补 remote/formsubmit/curl——responseKind 记录配置的重定向类别
    //（与 meta/js 同口径：记录类别而非物理状态码，独立 runtime 透传）。
    responseKind: z.enum(["html", "http301", "http302", "meta", "js", "formsubmit", "remote", "curl"]),
    country: z.string().regex(/^(?:[A-Z]{2})?$/),
    device: z.enum(["", "unknown", "desktop", "mobile", "tablet", "bot"]),
    os: machineLabel,
    browser: machineLabel,
    fromLanding: z.boolean(),
  })
  .strict()
  .refine((event) =>
    event.kind === "landing_view"
      ? event.landingId !== "" && event.actualOfferId === "" && !event.fromLanding && event.responseKind !== "http301"
      : event.actualOfferId !== "" && event.responseKind !== "html" && event.fromLanding === (event.landingId !== ""),
  );

/** Validated progression telemetry event payload. */
export type ProgressionEvent = z.infer<typeof progressionEventSchema>;
