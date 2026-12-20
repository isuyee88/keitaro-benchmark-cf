/**
 * @module shared/progression-contract
 * Zero-dependency schema validators and TypeScript type for progression telemetry events.
 */
import { isClickIdIdentity } from "./click-id";
import { PROGRESSION_SCHEMA } from "./progression-constants";
export { PROGRESSION_SCHEMA, PROGRESSION_DATASETS, PROGRESSION_PROBE_PREFIX } from "./progression-constants";

type ParseResult<T> = { success: true; data: T } | { success: false; error: Error };
type Validator<T> = { safeParse: (raw: unknown) => ParseResult<T>; parse: (raw: unknown) => T };

function makeValidator<T>(parseFn: (raw: unknown) => T | null, message: string): Validator<T> {
  return {
    safeParse(raw: unknown): ParseResult<T> {
      const data = parseFn(raw);
      return data === null ? { success: false, error: new Error(message) } : { success: true, data };
    },
    parse(raw: unknown): T {
      const data = parseFn(raw);
      if (data === null) throw new Error(message);
      return data;
    },
  };
}

const UUID_RE =
  /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;
const ID_RE = /^[1-9][0-9]{0,19}$/;
const MACHINE_LABEL_RE = /^[A-Za-z0-9 ._-]*$/;
const GENERATION_RE = /^[A-Za-z0-9:_-]+$/;
const COUNTRY_RE = /^(?:[A-Z]{2})?$/;

const RESPONSE_KINDS = new Set(["html", "http301", "http302", "meta", "js", "formsubmit", "remote", "curl"]);
const DEVICES = new Set(["", "unknown", "desktop", "mobile", "tablet", "bot"]);
const EVENT_KEYS = new Set([
  "schema",
  "kind",
  "eventId",
  "clickId",
  "campaignId",
  "flowId",
  "landingId",
  "actualOfferId",
  "sourceId",
  "occurredAt",
  "flowSchemaRevision",
  "selectionStage",
  "captureGeneration",
  "responseKind",
  "country",
  "device",
  "os",
  "browser",
  "fromLanding",
]);

/** Validated progression telemetry event payload. */
export interface ProgressionEvent {
  schema: typeof PROGRESSION_SCHEMA;
  kind: "landing_view" | "offer_visit";
  eventId: string;
  clickId: string;
  campaignId: string;
  flowId: string;
  landingId: string;
  actualOfferId: string;
  sourceId: string;
  occurredAt: string;
  flowSchemaRevision: string;
  selectionStage: "before" | "after";
  captureGeneration: string;
  responseKind: "html" | "http301" | "http302" | "meta" | "js" | "formsubmit" | "remote" | "curl";
  country: string;
  device: "" | "unknown" | "desktop" | "mobile" | "tablet" | "bot";
  os: string;
  browser: string;
  fromLanding: boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);
const isId = (v: unknown): v is string => typeof v === "string" && ID_RE.test(v);
const isOptionalId = (v: unknown): v is string => v === "" || isId(v);
const isMachineLabel = (v: unknown): v is string => typeof v === "string" && v.length <= 64 && MACHINE_LABEL_RE.test(v);
const isIsoUtc = (v: unknown): v is string => {
  if (typeof v !== "string") return false;
  const ms = Date.parse(v);
  return Number.isFinite(ms) && new Date(ms).toISOString() === v;
};

function hasValidIdsAndContext(o: Record<string, unknown>): boolean {
  return (
    isUuid(o.eventId) &&
    typeof o.clickId === "string" &&
    isClickIdIdentity(o.clickId) &&
    isId(o.campaignId) &&
    isId(o.flowId) &&
    isOptionalId(o.landingId) &&
    isOptionalId(o.actualOfferId) &&
    isOptionalId(o.sourceId) &&
    isIsoUtc(o.occurredAt)
  );
}

function hasValidRevisionAndStage(o: Record<string, unknown>): boolean {
  const gen = o.captureGeneration;
  return (
    (o.flowSchemaRevision === "legacy" || isUuid(o.flowSchemaRevision)) &&
    (o.selectionStage === "before" || o.selectionStage === "after") &&
    typeof gen === "string" &&
    gen.length >= 1 &&
    gen.length <= 128 &&
    GENERATION_RE.test(gen)
  );
}

function hasValidMeta(o: Record<string, unknown>): boolean {
  return (
    hasValidRevisionAndStage(o) &&
    typeof o.responseKind === "string" &&
    RESPONSE_KINDS.has(o.responseKind) &&
    typeof o.country === "string" &&
    COUNTRY_RE.test(o.country) &&
    typeof o.device === "string" &&
    DEVICES.has(o.device) &&
    isMachineLabel(o.os) &&
    isMachineLabel(o.browser) &&
    typeof o.fromLanding === "boolean"
  );
}

function satisfiesKindRule(event: ProgressionEvent): boolean {
  return event.kind === "landing_view"
    ? event.landingId !== "" && event.actualOfferId === "" && !event.fromLanding && event.responseKind !== "http301"
    : event.actualOfferId !== "" && event.responseKind !== "html" && event.fromLanding === (event.landingId !== "");
}

function parseProgressionEvent(raw: unknown): ProgressionEvent | null {
  if (!isRecord(raw) || !Object.keys(raw).every((k) => EVENT_KEYS.has(k))) return null;
  if (raw.schema !== PROGRESSION_SCHEMA || (raw.kind !== "landing_view" && raw.kind !== "offer_visit")) return null;
  if (!hasValidIdsAndContext(raw) || !hasValidMeta(raw)) return null;
  const event = raw as unknown as ProgressionEvent;
  return satisfiesKindRule(event) ? event : null;
}

/** Independent of the entry CLICK_AE contract. Slot changes require a new version. */
export const progressionProbeId = makeValidator<string>(
  (raw) => (isUuid(raw) ? raw : null),
  "Invalid progression probeId",
);

/** Validator for an incoming progression telemetry event. */
export const progressionEventSchema = makeValidator<ProgressionEvent>(
  parseProgressionEvent,
  "Invalid progression event",
);
