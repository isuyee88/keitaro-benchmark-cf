import { executeBatch, prepareStmt, queryOne, type DbLike } from "../infra/db";
import { canonicalJson, runtimeVersionDigest } from "./runtime-version-codec";
import {
  isDeliveryHash,
  isDeliveryId,
  tryParseFlowDelivery,
  tryParseLandingDelivery,
  tryParseLandingMetadata,
  type FlowDeliveryVersionInput,
  type LandingDeliveryVersionInput,
} from "./runtime-delivery-parse";

export type { FlowDeliveryVersionInput, LandingDeliveryVersionInput };
export type LandingDeliveryVersion = LandingDeliveryVersionInput & { landingVersionId: string };
export type FlowDeliveryVersion = FlowDeliveryVersionInput & { flowVersionId: string };

function invalid(): never {
  throw new Error("Invalid runtime delivery version");
}

function parseLanding(input: unknown): LandingDeliveryVersionInput {
  return tryParseLandingDelivery(input) ?? invalid();
}

function parseFlow(input: unknown): FlowDeliveryVersionInput {
  return tryParseFlowDelivery(input) ?? invalid();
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
  const landingVersionId = await runtimeVersionDigest(canonicalJson(payload));
  const html = payload.delivery.kind === "local" ? payload.delivery.html : null;
  const metadata =
    payload.delivery.kind === "local"
      ? {
          v: payload.v,
          landingId: payload.landingId,
          delivery: { kind: payload.delivery.kind, cta: payload.delivery.cta },
        }
      : payload;
  const json = canonicalJson(metadata);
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
  if (!isDeliveryId(landingId) || !isDeliveryHash(landingVersionId)) invalid();
  const row = await queryOne<LandingRow>(
    db,
    "SELECT landing_id,delivery_version_id,payload_json,html FROM runtime_landing_delivery_versions WHERE landing_id=? AND delivery_version_id=?",
    [landingId, landingVersionId],
  );
  if (!row) return null;
  const metadata = tryParseLandingMetadata(decoded(row.payload_json));
  if (!metadata) invalid();
  if (metadata.delivery.kind === "local" ? typeof row.html !== "string" : row.html !== null) invalid();
  const payload = parseLanding(
    metadata.delivery.kind === "local" ? { ...metadata, delivery: { ...metadata.delivery, html: row.html } } : metadata,
  );
  if (
    row.landing_id !== landingId ||
    payload.landingId !== landingId ||
    row.delivery_version_id !== landingVersionId ||
    canonicalJson(metadata) !== row.payload_json ||
    (await runtimeVersionDigest(canonicalJson(payload))) !== landingVersionId
  )
    invalid();
  return { ...payload, landingVersionId };
}

/** Paired snapshots retain complete original tuples; no cross-pool expansion is performed. */
export async function saveFlowDeliveryVersion(db: D1Database, input: unknown): Promise<FlowDeliveryVersion> {
  const payload = parseFlow(input);
  const json = canonicalJson(payload);
  const flowVersionId = await runtimeVersionDigest(json);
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
  if (!isDeliveryId(flowId) || !isDeliveryHash(flowVersionId)) invalid();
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
    canonicalJson(payload) !== row.payload_json ||
    (await runtimeVersionDigest(row.payload_json)) !== flowVersionId
  )
    invalid();
  return { ...payload, flowVersionId };
}
