import { FLOW_ACTION_TYPES, type FlowActionType } from "../../shared/flow-schema";
import { hasControlledLandingCta } from "./runtime-versions";

const encoder = new TextEncoder();
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const HASH_RE = /^[a-f0-9]{64}$/;
const REDIRECT_TYPES = new Set<string>(["302", "meta", "js", "double_meta", "without_referrer", "middleware"]);
const ACTION_TYPES = new Set<string>(FLOW_ACTION_TYPES);
const OFFER_SELECTIONS = new Set<string>(["before_click", "after_click"]);

export type RedirectDeliveryType = "302" | "meta" | "js" | "double_meta" | "without_referrer" | "middleware";
export type OfferSelectionMode = "before_click" | "after_click";

export interface LocalDeliveryMetadata {
  kind: "local";
  cta: { kind: "anchor_href"; placeholder: "{offer}" };
}

export interface LocalDelivery extends LocalDeliveryMetadata {
  html: string;
}

export interface RedirectDelivery {
  kind: "redirect";
  url: string;
  redirectType: RedirectDeliveryType;
  cta: { kind: "external_query"; parameter: "_cta" };
}

export interface PreloadDelivery {
  kind: "preload";
  url: string;
  cta: { kind: "anchor_href"; placeholder: "{offer}" };
}

export interface ActionDelivery {
  kind: "action";
  actionType: FlowActionType;
  actionPayload: string | null;
}

export type LandingDelivery = LocalDelivery | RedirectDelivery | PreloadDelivery | ActionDelivery;
export type LandingDeliveryMetadata = LocalDeliveryMetadata | RedirectDelivery | PreloadDelivery | ActionDelivery;

export interface LandingDeliveryVersionInput {
  v: 2;
  landingId: string;
  delivery: LandingDelivery;
}

export interface LandingDeliveryMetadataInput {
  v: 2;
  landingId: string;
  delivery: LandingDeliveryMetadata;
}

export interface LandingPoolEntry {
  landingId: string;
  landingVersionId: string;
  weight: number;
  position: number;
}

export interface OfferPoolEntry {
  offerId: string;
  weight: number;
  position: number;
}

export interface PairPoolEntry {
  rowId: string;
  landingId: string;
  landingVersionId: string | null;
  offerId: string;
  weight: number;
  position: number;
}

interface FlowIdentityFields {
  v: 2;
  campaignId: string;
  flowId: string;
  schemaRevision: string;
  offerSelection: OfferSelectionMode;
}

export interface IndependentFlowDeliveryInput extends FlowIdentityFields {
  mode: "independent";
  landingPool: LandingPoolEntry[];
  offerPool: OfferPoolEntry[];
}

export interface PairedFlowDeliveryInput extends FlowIdentityFields {
  mode: "paired";
  pairs: PairPoolEntry[];
}

export type FlowDeliveryVersionInput = IndependentFlowDeliveryInput | PairedFlowDeliveryInput;

export function isDeliveryId(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= 128 && ID_RE.test(value);
}

export function isDeliveryHash(value: unknown): value is string {
  return typeof value === "string" && HASH_RE.test(value);
}

function isIntRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function asStrictRecord(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const rec = value as Record<string, unknown>;
  const actual = Object.keys(rec);
  if (actual.length !== keys.length) return null;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(rec, key)) return null;
  }
  return rec;
}

function validRedirectUrl(value: string): boolean {
  if (
    value.trim() !== value ||
    [...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
    encoder.encode(value).length > 8192
  )
    return false;
  try {
    const target = new URL(value);
    return ["http:", "https:"].includes(target.protocol) && !!target.hostname && !target.username && !target.password;
  } catch {
    return false;
  }
}

function parseAnchorCta(value: unknown): { kind: "anchor_href"; placeholder: "{offer}" } | null {
  const rec = asStrictRecord(value, ["kind", "placeholder"]);
  if (!rec || rec.kind !== "anchor_href" || rec.placeholder !== "{offer}") return null;
  return { kind: "anchor_href", placeholder: "{offer}" };
}

function parseExternalCta(value: unknown): { kind: "external_query"; parameter: "_cta" } | null {
  const rec = asStrictRecord(value, ["kind", "parameter"]);
  if (!rec || rec.kind !== "external_query" || rec.parameter !== "_cta") return null;
  return { kind: "external_query", parameter: "_cta" };
}

function parseDelivery(value: unknown, requireHtml: boolean): LandingDelivery | LandingDeliveryMetadata | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const kind = (value as Record<string, unknown>).kind;
  if (kind === "local") return parseLocalDelivery(value, requireHtml);
  if (kind === "redirect") return parseRedirectDelivery(value);
  if (kind === "preload") return parsePreloadDelivery(value);
  if (kind === "action") return parseActionDelivery(value);
  return null;
}

function parseLocalDelivery(value: unknown, requireHtml: boolean): LocalDelivery | LocalDeliveryMetadata | null {
  const rec = asStrictRecord(value, requireHtml ? ["kind", "html", "cta"] : ["kind", "cta"]);
  if (!rec || rec.kind !== "local") return null;
  const cta = parseAnchorCta(rec.cta);
  if (!cta) return null;
  if (!requireHtml) return { kind: "local", cta };
  if (typeof rec.html !== "string" || rec.html.length > 1_048_576 || !hasControlledLandingCta(rec.html)) return null;
  return { kind: "local", html: rec.html, cta };
}

function parseRedirectDelivery(value: unknown): RedirectDelivery | null {
  const rec = asStrictRecord(value, ["kind", "url", "redirectType", "cta"]);
  if (!rec || rec.kind !== "redirect") return null;
  if (typeof rec.url !== "string" || rec.url.length < 1 || rec.url.length > 8192 || !validRedirectUrl(rec.url)) {
    return null;
  }
  if (typeof rec.redirectType !== "string" || !REDIRECT_TYPES.has(rec.redirectType)) return null;
  const cta = parseExternalCta(rec.cta);
  if (!cta) return null;
  return { kind: "redirect", url: rec.url, redirectType: rec.redirectType as RedirectDeliveryType, cta };
}

function parsePreloadDelivery(value: unknown): PreloadDelivery | null {
  const rec = asStrictRecord(value, ["kind", "url", "cta"]);
  if (!rec || rec.kind !== "preload") return null;
  if (typeof rec.url !== "string" || rec.url.length < 1 || rec.url.length > 8192 || !validRedirectUrl(rec.url)) {
    return null;
  }
  const cta = parseAnchorCta(rec.cta);
  if (!cta) return null;
  return { kind: "preload", url: rec.url, cta };
}

function parseActionDelivery(value: unknown): ActionDelivery | null {
  const rec = asStrictRecord(value, ["kind", "actionType", "actionPayload"]);
  if (!rec || rec.kind !== "action") return null;
  if (typeof rec.actionType !== "string" || !ACTION_TYPES.has(rec.actionType)) return null;
  const payload = rec.actionPayload;
  if (payload !== null && (typeof payload !== "string" || encoder.encode(payload).length > 65_536)) return null;
  return { kind: "action", actionType: rec.actionType as FlowActionType, actionPayload: payload };
}

export function tryParseLandingDelivery(value: unknown): LandingDeliveryVersionInput | null {
  const rec = asStrictRecord(value, ["v", "landingId", "delivery"]);
  if (!rec || rec.v !== 2 || !isDeliveryId(rec.landingId)) return null;
  const delivery = parseDelivery(rec.delivery, true) as LandingDelivery | null;
  return delivery ? { v: 2, landingId: rec.landingId, delivery } : null;
}

export function tryParseLandingMetadata(value: unknown): LandingDeliveryMetadataInput | null {
  const rec = asStrictRecord(value, ["v", "landingId", "delivery"]);
  if (!rec || rec.v !== 2 || !isDeliveryId(rec.landingId)) return null;
  const delivery = parseDelivery(rec.delivery, false) as LandingDeliveryMetadata | null;
  return delivery ? { v: 2, landingId: rec.landingId, delivery } : null;
}

function parseLandingEntry(value: unknown): LandingPoolEntry | null {
  const rec = asStrictRecord(value, ["landingId", "landingVersionId", "weight", "position"]);
  if (!rec || !isDeliveryId(rec.landingId) || !isDeliveryHash(rec.landingVersionId)) return null;
  if (!isIntRange(rec.weight, 0, 10000) || !isIntRange(rec.position, 0, 10000)) return null;
  return {
    landingId: rec.landingId,
    landingVersionId: rec.landingVersionId,
    weight: rec.weight,
    position: rec.position,
  };
}

function parseOfferEntry(value: unknown): OfferPoolEntry | null {
  const rec = asStrictRecord(value, ["offerId", "weight", "position"]);
  if (!rec || !isDeliveryId(rec.offerId)) return null;
  if (!isIntRange(rec.weight, 0, 10000) || !isIntRange(rec.position, 0, 10000)) return null;
  return { offerId: rec.offerId, weight: rec.weight, position: rec.position };
}

function parsePairEntry(value: unknown): PairPoolEntry | null {
  const rec = asStrictRecord(value, ["rowId", "landingId", "landingVersionId", "offerId", "weight", "position"]);
  if (!rec || !isDeliveryId(rec.rowId) || !isDeliveryId(rec.offerId)) return null;
  if (!isIntRange(rec.weight, 0, 10000) || !isIntRange(rec.position, 0, 10000)) return null;
  const landingId = rec.landingId;
  const landingVersionId = rec.landingVersionId;
  if (landingId === "") {
    if (landingVersionId !== null) return null;
  } else if (!isDeliveryId(landingId) || !isDeliveryHash(landingVersionId)) {
    return null;
  }
  return {
    rowId: rec.rowId,
    landingId,
    landingVersionId,
    offerId: rec.offerId,
    weight: rec.weight,
    position: rec.position,
  };
}

function parseFlowIdentity(rec: Record<string, unknown>): FlowIdentityFields | null {
  if (rec.v !== 2 || !isDeliveryId(rec.campaignId) || !isDeliveryId(rec.flowId) || !isDeliveryId(rec.schemaRevision)) {
    return null;
  }
  if (typeof rec.offerSelection !== "string" || !OFFER_SELECTIONS.has(rec.offerSelection)) return null;
  return {
    v: 2,
    campaignId: rec.campaignId,
    flowId: rec.flowId,
    schemaRevision: rec.schemaRevision,
    offerSelection: rec.offerSelection as OfferSelectionMode,
  };
}

function parseUniqueLandingPool(raw: unknown): LandingPoolEntry[] | null {
  if (!Array.isArray(raw) || raw.length > 50) return null;
  const landingPool: LandingPoolEntry[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const parsed = parseLandingEntry(item);
    if (!parsed || seen.has(parsed.landingId)) return null;
    seen.add(parsed.landingId);
    landingPool.push(parsed);
  }
  return landingPool;
}

function parseUniqueOfferPool(raw: unknown): OfferPoolEntry[] | null {
  if (!Array.isArray(raw) || raw.length > 50) return null;
  const offerPool: OfferPoolEntry[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const parsed = parseOfferEntry(item);
    if (!parsed || seen.has(parsed.offerId)) return null;
    seen.add(parsed.offerId);
    offerPool.push(parsed);
  }
  return offerPool;
}

function parseIndependentFlow(value: unknown): IndependentFlowDeliveryInput | null {
  const rec = asStrictRecord(value, [
    "v",
    "campaignId",
    "flowId",
    "schemaRevision",
    "offerSelection",
    "mode",
    "landingPool",
    "offerPool",
  ]);
  if (!rec || rec.mode !== "independent") return null;
  const identity = parseFlowIdentity(rec);
  if (!identity) return null;
  const landingPool = parseUniqueLandingPool(rec.landingPool);
  const offerPool = parseUniqueOfferPool(rec.offerPool);
  if (!landingPool || !offerPool) return null;
  return { ...identity, mode: "independent", landingPool, offerPool };
}

function parsePairedFlow(value: unknown): PairedFlowDeliveryInput | null {
  const rec = asStrictRecord(value, ["v", "campaignId", "flowId", "schemaRevision", "offerSelection", "mode", "pairs"]);
  if (!rec || rec.mode !== "paired") return null;
  const identity = parseFlowIdentity(rec);
  if (!identity || !Array.isArray(rec.pairs) || rec.pairs.length > 50) return null;
  const pairs: PairPoolEntry[] = [];
  const seenRows = new Set<string>();
  const versions = new Map<string, string | null>();
  for (const item of rec.pairs) {
    const parsed = parsePairEntry(item);
    if (!parsed || seenRows.has(parsed.rowId)) return null;
    seenRows.add(parsed.rowId);
    if (parsed.landingId) {
      if (versions.has(parsed.landingId) && versions.get(parsed.landingId) !== parsed.landingVersionId) return null;
      versions.set(parsed.landingId, parsed.landingVersionId);
    }
    pairs.push(parsed);
  }
  return { ...identity, mode: "paired", pairs };
}

export function tryParseFlowDelivery(value: unknown): FlowDeliveryVersionInput | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const mode = (value as Record<string, unknown>).mode;
  if (mode === "independent") return parseIndependentFlow(value);
  if (mode === "paired") return parsePairedFlow(value);
  return null;
}
