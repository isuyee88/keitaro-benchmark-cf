import { z } from "zod";
import { executeBatch, prepareStmt, queryOne, type DbLike } from "../infra/db";
import { hasControlledLandingCta } from "./runtime-versions";
import { FLOW_ACTION_TYPES } from "../../shared/flow-schema";

const encoder = new TextEncoder();
const id = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const weight = z.number().int().min(0).max(10000);
const position = z.number().int().min(0).max(10000);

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

const localDelivery = z.strictObject({
  kind: z.literal("local"),
  html: z.string().max(1_048_576).refine(hasControlledLandingCta),
  cta: z.strictObject({ kind: z.literal("anchor_href"), placeholder: z.literal("{offer}") }),
});
const redirectDelivery = z.strictObject({
  kind: z.literal("redirect"),
  url: z.string().min(1).max(8192).refine(validRedirectUrl),
  redirectType: z.enum(["302", "meta", "js", "double_meta", "without_referrer", "middleware"]),
  cta: z.strictObject({ kind: z.literal("external_query"), parameter: z.literal("_cta") }),
});
const preloadDelivery = z.strictObject({
  kind: z.literal("preload"),
  url: z.string().min(1).max(8192).refine(validRedirectUrl),
  cta: z.strictObject({ kind: z.literal("anchor_href"), placeholder: z.literal("{offer}") }),
});
const actionDelivery = z.strictObject({
  kind: z.literal("action"),
  actionType: z.enum(FLOW_ACTION_TYPES),
  actionPayload: z
    .string()
    .refine((value) => encoder.encode(value).length <= 65_536)
    .nullable(),
});
const landingSchema = z.strictObject({
  v: z.literal(2),
  landingId: id,
  delivery: z.discriminatedUnion("kind", [localDelivery, redirectDelivery, preloadDelivery, actionDelivery]),
});
// Keep local HTML out of JSON storage: escaping a valid 1 MiB HTML string can
// exceed D1's 2,000,000-byte string/row limit. Its full bytes still enter the hash.
const landingMetadataSchema = z.strictObject({
  v: z.literal(2),
  landingId: id,
  delivery: z.discriminatedUnion("kind", [
    localDelivery.omit({ html: true }),
    redirectDelivery,
    preloadDelivery,
    actionDelivery,
  ]),
});
const landingEntry = z.strictObject({ landingId: id, landingVersionId: hash, weight, position });
const offerEntry = z.strictObject({ offerId: id, weight, position });
const pairEntry = z
  .strictObject({
    rowId: id,
    landingId: z.union([z.literal(""), id]),
    landingVersionId: hash.nullable(),
    offerId: id,
    weight,
    position,
  })
  .refine((entry) => (entry.landingId === "" ? entry.landingVersionId === null : entry.landingVersionId !== null));
const flowIdentity = {
  v: z.literal(2),
  campaignId: id,
  flowId: id,
  schemaRevision: id,
  offerSelection: z.enum(["before_click", "after_click"]),
};
const independentSchema = z.strictObject({
  ...flowIdentity,
  mode: z.literal("independent"),
  landingPool: z
    .array(landingEntry)
    .max(50)
    .refine((pool) => new Set(pool.map((entry) => entry.landingId)).size === pool.length),
  offerPool: z
    .array(offerEntry)
    .max(50)
    .refine((pool) => new Set(pool.map((entry) => entry.offerId)).size === pool.length),
});
const pairedSchema = z.strictObject({
  ...flowIdentity,
  mode: z.literal("paired"),
  pairs: z
    .array(pairEntry)
    .max(50)
    .refine((pairs) => new Set(pairs.map((entry) => entry.rowId)).size === pairs.length)
    .refine((pairs) => {
      const versions = new Map<string, string | null>();
      for (const pair of pairs) {
        if (!pair.landingId) continue;
        if (versions.has(pair.landingId) && versions.get(pair.landingId) !== pair.landingVersionId) return false;
        versions.set(pair.landingId, pair.landingVersionId);
      }
      return true;
    }),
});
const flowSchema = z.discriminatedUnion("mode", [independentSchema, pairedSchema]);

export type LandingDeliveryVersionInput = z.infer<typeof landingSchema>;
export type LandingDeliveryVersion = LandingDeliveryVersionInput & { landingVersionId: string };
export type FlowDeliveryVersionInput = z.infer<typeof flowSchema>;
export type FlowDeliveryVersion = FlowDeliveryVersionInput & { flowVersionId: string };

function invalid(): never {
  throw new Error("Invalid runtime delivery version");
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

async function digest(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function parseLanding(input: unknown): LandingDeliveryVersionInput {
  const parsed = landingSchema.safeParse(input);
  return parsed.success ? parsed.data : invalid();
}

function parseFlow(input: unknown): FlowDeliveryVersionInput {
  const parsed = flowSchema.safeParse(input);
  return parsed.success ? parsed.data : invalid();
}

interface LandingRow {
  landing_id: string;
  delivery_version_id: string;
  payload_json: string;
  html: string | null;
}
interface FlowRow {
  flow_id: string;
  flow_version_id: string;
  schema_revision: string;
  payload_json: string;
}

function decoded(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return invalid();
  }
}

/** Management-only configuration history; this function does not establish target eligibility. */
export async function saveLandingDeliveryVersion(db: D1Database, input: unknown): Promise<LandingDeliveryVersion> {
  const payload = parseLanding(input);
  const landingVersionId = await digest(canonical(payload));
  const html = payload.delivery.kind === "local" ? payload.delivery.html : null;
  const metadata =
    payload.delivery.kind === "local"
      ? {
          v: payload.v,
          landingId: payload.landingId,
          delivery: { kind: payload.delivery.kind, cta: payload.delivery.cta },
        }
      : payload;
  const json = canonical(metadata);
  const results = await executeBatch<LandingRow>(db, [
    prepareStmt(
      db,
      "INSERT INTO runtime_landing_delivery_versions(landing_id,delivery_version_id,payload_json,html) VALUES (?,?,?,?) ON CONFLICT(landing_id,delivery_version_id) DO NOTHING",
      [payload.landingId, landingVersionId, json, html],
    ),
    prepareStmt(
      db,
      "SELECT landing_id,delivery_version_id,payload_json,html FROM runtime_landing_delivery_versions WHERE landing_id=? AND delivery_version_id=?",
      [payload.landingId, landingVersionId],
    ),
  ]);
  if (results.some((result) => !result.success)) throw new Error("Runtime delivery storage unavailable");
  const row = results[1]?.results?.[0];
  if (
    !row ||
    row.landing_id !== payload.landingId ||
    row.delivery_version_id !== landingVersionId ||
    row.payload_json !== json ||
    row.html !== html
  )
    throw new Error("Runtime delivery version conflict");
  return { ...payload, landingVersionId };
}

/** Only v2 is accepted; v1 HTML retains its separate table and byte-hash contract. */
export async function loadLandingDeliveryVersion(
  db: DbLike,
  landingId: string,
  landingVersionId: string,
): Promise<LandingDeliveryVersion | null> {
  if (!id.safeParse(landingId).success || !hash.safeParse(landingVersionId).success) invalid();
  const row = await queryOne<LandingRow>(
    db,
    "SELECT landing_id,delivery_version_id,payload_json,html FROM runtime_landing_delivery_versions WHERE landing_id=? AND delivery_version_id=?",
    [landingId, landingVersionId],
  );
  if (!row) return null;
  const parsed = landingMetadataSchema.safeParse(decoded(row.payload_json));
  if (!parsed.success) invalid();
  const metadata = parsed.data;
  if (metadata.delivery.kind === "local" ? typeof row.html !== "string" : row.html !== null) invalid();
  const payload = parseLanding(
    metadata.delivery.kind === "local" ? { ...metadata, delivery: { ...metadata.delivery, html: row.html } } : metadata,
  );
  if (
    row.landing_id !== landingId ||
    payload.landingId !== landingId ||
    row.delivery_version_id !== landingVersionId ||
    canonical(metadata) !== row.payload_json ||
    (await digest(canonical(payload))) !== landingVersionId
  )
    invalid();
  return { ...payload, landingVersionId };
}

/** Paired snapshots retain complete original tuples; no cross-pool expansion is performed. */
export async function saveFlowDeliveryVersion(db: D1Database, input: unknown): Promise<FlowDeliveryVersion> {
  const payload = parseFlow(input);
  const json = canonical(payload);
  const flowVersionId = await digest(json);
  const results = await executeBatch<FlowRow>(db, [
    prepareStmt(
      db,
      "INSERT INTO runtime_flow_versions(flow_id,flow_version_id,schema_revision,payload_json) VALUES (?,?,?,?) ON CONFLICT(flow_id,flow_version_id) DO NOTHING",
      [payload.flowId, flowVersionId, payload.schemaRevision, json],
    ),
    prepareStmt(
      db,
      "SELECT flow_id,flow_version_id,schema_revision,payload_json FROM runtime_flow_versions WHERE flow_id=? AND flow_version_id=?",
      [payload.flowId, flowVersionId],
    ),
  ]);
  if (results.some((result) => !result.success)) throw new Error("Runtime delivery storage unavailable");
  const row = results[1]?.results?.[0];
  if (
    !row ||
    row.flow_id !== payload.flowId ||
    row.flow_version_id !== flowVersionId ||
    row.schema_revision !== payload.schemaRevision ||
    row.payload_json !== json
  )
    throw new Error("Runtime delivery version conflict");
  return { ...payload, flowVersionId };
}

/** Unknown versions fail closed instead of being interpreted as legacy independent pools. */
export async function loadFlowDeliveryVersion(
  db: DbLike,
  flowId: string,
  flowVersionId: string,
): Promise<FlowDeliveryVersion | null> {
  if (!id.safeParse(flowId).success || !hash.safeParse(flowVersionId).success) invalid();
  const row = await queryOne<FlowRow>(
    db,
    "SELECT flow_id,flow_version_id,schema_revision,payload_json FROM runtime_flow_versions WHERE flow_id=? AND flow_version_id=?",
    [flowId, flowVersionId],
  );
  if (!row) return null;
  const payload = parseFlow(decoded(row.payload_json));
  if (
    row.flow_id !== flowId ||
    payload.flowId !== flowId ||
    row.flow_version_id !== flowVersionId ||
    row.schema_revision !== payload.schemaRevision ||
    canonical(payload) !== row.payload_json ||
    (await digest(row.payload_json)) !== flowVersionId
  )
    invalid();
  return { ...payload, flowVersionId };
}
