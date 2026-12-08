import { executeBatch, prepareStmt } from "../infra/db";

type Row = Record<string, unknown>;
type Reference =
  { kind: "landing"; id: string; hash: string } | { kind: "campaign" | "domain"; id: string; value: string | null };
export type LandingPublicationGuard = { sql: string; params: unknown[]; references: Reference[] };

const encoder = new TextEncoder();
export const MAX_PUBLICATION_MANIFEST_BYTES = 1_048_576;
export const PUBLICATION_MANIFEST_CHUNK_BYTES = 131_072;

function publicationSnapshotMetadata(row: Row): string {
  const base = { type: row.type, url: row.url ?? null, redirect_type: row.redirect_type };
  if (row.type !== "action") return JSON.stringify(base);
  return JSON.stringify({
    ...base,
    action_type: row.action_type ?? null,
    action_payload: row.action_payload ?? null,
  });
}

/** Immutable management evidence, never an executable Landing version. */
export async function saveLandingPublicationSnapshot(db: D1Database, row: Row): Promise<Reference> {
  const id = String(row.id);
  const metadata = publicationSnapshotMetadata(row);
  const html = row.html ?? null;
  if (
    !id ||
    encoder.encode(metadata).length > 65_536 ||
    (html !== null && (typeof html !== "string" || encoder.encode(html).length > 1_048_576))
  )
    throw new Error("Landing publication snapshot exceeds its supported byte boundary");
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify([id, metadata, html]))),
  );
  const hash = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const results = await executeBatch<Row>(db, [
    prepareStmt(
      db,
      "INSERT INTO landing_publication_guard_snapshots(landing_id,snapshot_hash,metadata_json,html) VALUES(?,?,?,?) ON CONFLICT(landing_id,snapshot_hash) DO NOTHING",
      [id, hash, metadata, html],
    ),
    prepareStmt(
      db,
      "SELECT metadata_json,html FROM landing_publication_guard_snapshots WHERE landing_id=? AND snapshot_hash=?",
      [id, hash],
    ),
  ]);
  const saved = results[1]?.results?.[0];
  if (results.some((result) => !result.success) || !saved || saved.metadata_json !== metadata || saved.html !== html)
    throw new Error("Landing publication snapshot conflict");
  return { kind: "landing", id, hash };
}

export function publicationContextReference(
  kind: "campaign" | "domain",
  id: string,
  values: unknown[] | null,
): Reference {
  return { kind, id, value: values === null ? null : JSON.stringify(values) };
}

/** Compare the original read snapshot inside the eventual parent write. */
export function landingPublicationGuard(references: readonly Reference[]): LandingPublicationGuard {
  const unique = [...new Map(references.map((reference) => [JSON.stringify(reference), reference])).values()];
  const chunks: string[][] = [];
  let totalBytes = 0;
  let current: string[] = [];
  let currentBytes = 2;
  for (const reference of unique) {
    const json = JSON.stringify(reference);
    const bytes = encoder.encode(json).length;
    if (bytes + 2 > PUBLICATION_MANIFEST_CHUNK_BYTES)
      throw new Error("Landing publication dependency exceeds its manifest chunk boundary");
    totalBytes += bytes + 1;
    if (totalBytes + 2 > MAX_PUBLICATION_MANIFEST_BYTES)
      throw new Error("Landing publication dependency manifest exceeds one MiB; split the management operation");
    if (currentBytes + bytes + (current.length ? 1 : 0) > PUBLICATION_MANIFEST_CHUNK_BYTES) {
      chunks.push(current);
      current = [];
      currentBytes = 2;
    }
    current.push(json);
    currentBytes += bytes + (current.length > 1 ? 1 : 0);
  }
  if (current.length) chunks.push(current);
  const predicate = `NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE CASE json_extract(ref.value,'$.kind')
    WHEN 'landing' THEN NOT EXISTS (
      SELECT 1 FROM landings l JOIN landing_publication_guard_snapshots s ON s.landing_id=CAST(l.id AS TEXT)
      WHERE l.id=json_extract(ref.value,'$.id') AND s.snapshot_hash=json_extract(ref.value,'$.hash')
        AND l.html IS s.html AND l.type IS json_extract(s.metadata_json,'$.type')
        AND l.url IS json_extract(s.metadata_json,'$.url') AND l.redirect_type IS json_extract(s.metadata_json,'$.redirect_type')
        AND (l.type <> 'action' OR (l.action_type IS json_extract(s.metadata_json,'$.action_type')
          AND l.action_payload IS json_extract(s.metadata_json,'$.action_payload')))
        AND l.state='active' AND l.archived_at IS NULL)
    WHEN 'campaign' THEN (SELECT json_array(id,default_offer_id,domain_id) FROM campaigns WHERE id=json_extract(ref.value,'$.id')) IS NOT json_extract(ref.value,'$.value')
    WHEN 'domain' THEN (SELECT json_array(id,hostname,status,archived_at) FROM domains WHERE id=json_extract(ref.value,'$.id')) IS NOT json_extract(ref.value,'$.value')
    ELSE 1 END)`;
  return {
    sql: chunks.length ? chunks.map(() => `(${predicate})`).join(" AND ") : "1",
    params: chunks.map((chunk) => `[${chunk.join(",")}]`),
    references: unique,
  };
}

/** Shared dependencies do not consume another parameter for each Flow. */
export function combineLandingPublicationGuards(guards: readonly LandingPublicationGuard[]): LandingPublicationGuard {
  return landingPublicationGuard(guards.flatMap((guard) => guard.references));
}
