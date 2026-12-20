const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const HASH_RE = /^[a-f0-9]{64}$/;
const LANDING_ENTRY_KEYS = new Set(["landingId", "landingVersionId", "weight", "position"]);
const OFFER_ENTRY_KEYS = new Set(["offerId", "weight", "position"]);
const FLOW_KEYS = new Set([
  "v",
  "campaignId",
  "flowId",
  "schemaRevision",
  "offerSelection",
  "landingPool",
  "offerPool",
]);
const CTA_KEYS = new Set(["kind", "placeholder"]);

export interface FlowRuntimeVersionInput {
  v: 1;
  campaignId: string;
  flowId: string;
  schemaRevision: string;
  offerSelection: "before_click" | "after_click";
  landingPool: Array<{ landingId: string; landingVersionId: string; weight: number; position: number }>;
  offerPool: Array<{ offerId: string; weight: number; position: number }>;
}
export type FlowRuntimeVersion = FlowRuntimeVersionInput & { flowVersionId: string };
export interface LandingRuntimeVersion {
  v: 1;
  landingId: string;
  contentHash: string;
  html: string;
  cta: { kind: "anchor_href"; placeholder: "{offer}" };
}

export interface LandingRow {
  landing_id: string;
  content_hash: string;
  html: string;
  cta_json: string;
}
export interface FlowRow {
  flow_id: string;
  flow_version_id: string;
  schema_revision: string;
  payload_json: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
export const isId = (v: unknown): v is string =>
  typeof v === "string" && v.length >= 1 && v.length <= 128 && ID_RE.test(v);
export const isHash = (v: unknown): v is string => typeof v === "string" && HASH_RE.test(v);
const isBoundInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 10000;
const hasExactKeys = (obj: Record<string, unknown>, allowed: Set<string>): boolean =>
  Object.keys(obj).every((k) => allowed.has(k));

export function invalidRuntimeVersion(): never {
  throw new Error("Invalid runtime version");
}

function parseLandingPool(raw: unknown): FlowRuntimeVersionInput["landingPool"] {
  if (!Array.isArray(raw) || raw.length > 50) invalidRuntimeVersion();
  const seen = new Set<string>();
  return raw.map((item) => {
    if (!isRecord(item) || !hasExactKeys(item, LANDING_ENTRY_KEYS)) invalidRuntimeVersion();
    if (
      !isId(item.landingId) ||
      !isHash(item.landingVersionId) ||
      !isBoundInt(item.weight) ||
      !isBoundInt(item.position)
    ) {
      invalidRuntimeVersion();
    }
    if (seen.has(item.landingId)) invalidRuntimeVersion();
    seen.add(item.landingId);
    return {
      landingId: item.landingId,
      landingVersionId: item.landingVersionId,
      weight: item.weight,
      position: item.position,
    };
  });
}

function parseOfferPool(raw: unknown): FlowRuntimeVersionInput["offerPool"] {
  if (!Array.isArray(raw) || raw.length > 50) invalidRuntimeVersion();
  const seen = new Set<string>();
  return raw.map((item) => {
    if (!isRecord(item) || !hasExactKeys(item, OFFER_ENTRY_KEYS)) invalidRuntimeVersion();
    if (!isId(item.offerId) || !isBoundInt(item.weight) || !isBoundInt(item.position)) invalidRuntimeVersion();
    if (seen.has(item.offerId)) invalidRuntimeVersion();
    seen.add(item.offerId);
    return { offerId: item.offerId, weight: item.weight, position: item.position };
  });
}

/** Only strict runtime fields participate; input property order is irrelevant. */
export function parseFlow(input: unknown): FlowRuntimeVersionInput {
  if (!isRecord(input) || !hasExactKeys(input, FLOW_KEYS) || input.v !== 1) invalidRuntimeVersion();
  if (!isId(input.campaignId) || !isId(input.flowId) || !isId(input.schemaRevision)) invalidRuntimeVersion();
  if (input.offerSelection !== "before_click" && input.offerSelection !== "after_click") invalidRuntimeVersion();
  return {
    v: 1,
    campaignId: input.campaignId,
    flowId: input.flowId,
    schemaRevision: input.schemaRevision,
    offerSelection: input.offerSelection,
    landingPool: parseLandingPool(input.landingPool),
    offerPool: parseOfferPool(input.offerPool),
  };
}

export function parseLanding(row: LandingRow): LandingRuntimeVersion {
  try {
    const cta: unknown = JSON.parse(row.cta_json);
    if (
      !isId(row.landing_id) ||
      !isHash(row.content_hash) ||
      typeof row.html !== "string" ||
      row.html.length > 1_048_576
    ) {
      invalidRuntimeVersion();
    }
    if (!isRecord(cta) || !hasExactKeys(cta, CTA_KEYS) || cta.kind !== "anchor_href" || cta.placeholder !== "{offer}") {
      invalidRuntimeVersion();
    }
    return {
      v: 1,
      landingId: row.landing_id,
      contentHash: row.content_hash,
      html: row.html,
      cta: { kind: "anchor_href", placeholder: "{offer}" },
    };
  } catch {
    return invalidRuntimeVersion();
  }
}

export function parseFlowRow(row: FlowRow): FlowRuntimeVersion {
  try {
    const payload = parseFlow(JSON.parse(row.payload_json));
    if (payload.flowId !== row.flow_id || payload.schemaRevision !== row.schema_revision) invalidRuntimeVersion();
    if (!isHash(row.flow_version_id)) invalidRuntimeVersion();
    return { ...payload, flowVersionId: row.flow_version_id };
  } catch {
    return invalidRuntimeVersion();
  }
}
