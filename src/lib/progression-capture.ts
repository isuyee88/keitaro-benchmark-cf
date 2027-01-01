import type { Env } from "../types";
import {
  progressionScopeSchema,
  progressionRangeSchema,
  progressionReportTime,
  type ProgressionScope,
  type ProgressionRange,
} from "../../shared/progression-report-contract";
import { progressionDataset } from "./progression-query";
import { aeRecord } from "./progression-values";
import { currentDeliveryVersionSql, loadAuthenticatedDeliveryVersion } from "./delivery-version-match";
import {
  dbSession,
  executeBatch,
  executeSql,
  hotPathReadMode,
  hotPathSession,
  prepareStmt,
  queryOne,
} from "../infra/db";
import { flowVisibleForCampaignExprSql } from "./flow-visibility";

export interface TrustedCapture {
  generation: string;
  evidence: string;
  enabledAt: string;
}
export interface CaptureEpoch extends TrustedCapture {
  disabledAt: string | null;
  ingestionUntil: string | null;
  ingestionEvidence: string | null;
}
type CaptureEnv = Pick<Env, "DB" | "ENVIRONMENT" | "CF_VERSION_METADATA"> &
  Partial<Pick<Env, "CLICK_READ_MODE" | "DOMAIN_CONFIG_CACHE">>;
type ControlResult = { ok: true } | { ok: false; code: "invalid_evidence" | "capture_unavailable" };
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TAG = /^gh-[0-9a-f]{40}$/i;
const validGeneration = (value: unknown): value is string =>
  typeof value === "string" && value.startsWith("business:") && UUID.test(value.slice(9));
const validEvidence = (value: unknown): value is string =>
  typeof value === "string" && value.startsWith("deployment:") && UUID.test(value.slice(11));
export const CAPTURE_READ_TIMEOUT_MS = 1000;
const NEGATIVE_CAPTURE_L0_TTL_MS = 5 * 60 * 1000;
const NEGATIVE_CAPTURE_L0_MAX_ENTRIES = 512;
const NEGATIVE_CAPTURE_KV_TTL_SEC = 600;
const NEGATIVE_CAPTURE_KV_EDGE_TTL_SEC = 300;
/** Negative-only cache: positive capture grants always verify live D1 so privacy/schema revocations fail closed immediately. */
const negativeCaptureL0 = new Map<string, number>();
const failed = (): ControlResult => ({ ok: false, code: "capture_unavailable" });
const record = aeRecord;
const validTime = (value: unknown): value is string => progressionReportTime.safeParse(value).success;

/** Clears isolate-local negative capture cache (used on mutations and unit tests). */
export function resetTrustedCaptureCache(): void {
  negativeCaptureL0.clear();
}

function hasFreshNegativeL0(key: string): boolean {
  const exp = negativeCaptureL0.get(key);
  if (exp === undefined) return false;
  if (exp > Date.now()) return true;
  negativeCaptureL0.delete(key);
  return false;
}

function setNegativeL0(key: string): void {
  if (negativeCaptureL0.size >= NEGATIVE_CAPTURE_L0_MAX_ENTRIES) {
    const oldest = negativeCaptureL0.keys().next().value;
    if (oldest !== undefined) negativeCaptureL0.delete(oldest);
  }
  negativeCaptureL0.set(key, Date.now() + NEGATIVE_CAPTURE_L0_TTL_MS);
}

function negativeCaptureCacheKey(
  role: string,
  campaignId: string,
  flowId: string,
  schemaRevision: string | undefined,
  version: { id: string; tag: string },
): string {
  return `prog-cap-none:v1:${role}:${campaignId}:${flowId}:${schemaRevision ?? ""}:${version.id}:${version.tag}`;
}

async function clearNegativeCaptureKv(
  env: CaptureEnv,
  role: string,
  campaignId: string,
  flowId: string,
  schemaRevision: string,
  version: { id: string; tag: string },
): Promise<void> {
  const kv = env.DOMAIN_CONFIG_CACHE;
  if (!kv || typeof kv.delete !== "function") return;
  await Promise.all([
    kv.delete(negativeCaptureCacheKey(role, campaignId, flowId, schemaRevision, version)).catch(() => {}),
    kv.delete(negativeCaptureCacheKey(role, campaignId, flowId, undefined, version)).catch(() => {}),
  ]);
}

function primary(env: CaptureEnv): D1DatabaseSession {
  // Missing session support is an unknown authority, never a replica/fallback decision.
  if (typeof env.DB?.withSession !== "function") throw new Error("Capture primary unavailable");
  return dbSession(env.DB, "first-primary") as unknown as D1DatabaseSession;
}
function readSession(env: CaptureEnv): D1DatabaseSession {
  // Missing session support is an unknown authority, never a replica/fallback decision.
  if (typeof env.DB?.withSession !== "function") throw new Error("Capture read session unavailable");
  return hotPathSession(env.DB, hotPathReadMode(env.CLICK_READ_MODE)) as unknown as D1DatabaseSession;
}
function servingVersion(env: CaptureEnv): { id: string; tag: string } | null {
  const version = env.CF_VERSION_METADATA;
  return version && UUID.test(version.id ?? "") && TAG.test(version.tag ?? "")
    ? { id: version.id, tag: version.tag! }
    : null;
}
async function boundedRead<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Capture authority deadline")), CAPTURE_READ_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
function privacyAllowed(value: unknown): boolean {
  if (typeof value !== "string" || value.length > 4096) return false;
  try {
    const parsed: unknown = JSON.parse(value);
    return record(parsed) && parsed.allowCollectingData === true;
  } catch {
    return false;
  }
}
const PRIVACY = `CASE WHEN json_valid(p.value) THEN json_type(p.value)='object'
  AND json_type(p.value,'$.allowCollectingData')='true' ELSE 0 END`;
// Both users of these fragments alias the request Campaign as `c`, so the immutable version is
// matched against `c.id` — never `flows.campaign_id`, which is a mirror naming one arbitrary
// association. A shared Flow's version for this Campaign would otherwise never match.
const PUBLICATION_JOIN = `LEFT JOIN runtime_flow_versions v ON f.landing_offer_mode='paired'
  AND (${currentDeliveryVersionSql("f", "v", "CAST(c.id AS TEXT)")})`;
const PUBLICATION_COLUMNS = `f.landing_offer_mode AS delivery_mode,
  v.flow_version_id AS delivery_version_id,v.payload_json AS delivery_payload_json`;
const ELIGIBILITY = `${flowVisibleForCampaignExprSql("f", "CAST(c.id AS TEXT)")} AND f.state='active' AND c.state='active'
  AND f.archived_at IS NULL AND c.archived_at IS NULL
  AND (f.landing_offer_mode='independent' OR (f.landing_offer_mode='paired' AND v.flow_version_id IS NOT NULL))
  AND f.collect_clicks=1 AND f.schema_revision<>'legacy'
  AND (${PRIVACY})`;

/** SQL matches the current graph; the immutable payload still needs full schema/hash authentication. */
async function verifiedPublication(
  db: D1DatabaseSession,
  row: Record<string, unknown>,
  scope: ProgressionScope,
): Promise<boolean> {
  if (row.delivery_mode === "independent") return true;
  if (
    row.delivery_mode !== "paired" ||
    typeof row.delivery_version_id !== "string" ||
    typeof row.delivery_payload_json !== "string"
  )
    return false;
  const version = await loadAuthenticatedDeliveryVersion(db, scope.flowId, row.delivery_version_id);
  return Boolean(
    version &&
    version.mode === "paired" &&
    version.campaignId === scope.campaignId &&
    version.flowId === scope.flowId &&
    version.schemaRevision === row.schema_revision,
  );
}

/** This proof comes only from the trusted release workflow, never from an HTTP enable request. */
function releaseProof(value: unknown, environment: string) {
  if (!record(value) || !record(value.deployment) || !record(value.version) || !record(value.health)) return null;
  const deployment = value.deployment,
    version = value.version,
    health = value.health;
  if (
    typeof value.expectedTag !== "string" ||
    !TAG.test(value.expectedTag) ||
    typeof value.expectedMessage !== "string" ||
    !value.expectedMessage.trim() ||
    value.expectedMessage.length > 2048 ||
    typeof deployment.id !== "string" ||
    !UUID.test(deployment.id) ||
    !Array.isArray(deployment.versions) ||
    deployment.versions.length < 1 ||
    deployment.versions.length > 2
  )
    return null;
  const versions = deployment.versions;
  if (
    versions.some(
      (entry: unknown) =>
        !record(entry) ||
        typeof entry.version_id !== "string" ||
        !UUID.test(entry.version_id) ||
        typeof entry.percentage !== "number" ||
        !Number.isFinite(entry.percentage) ||
        entry.percentage < 0 ||
        entry.percentage > 100,
    )
  )
    return null;
  const active = versions.filter((entry) => entry.percentage > 0);
  if (
    active.length !== 1 ||
    active[0].percentage !== 100 ||
    version.id !== active[0].version_id ||
    !record(version.annotations) ||
    version.annotations["workers/tag"] !== value.expectedTag ||
    version.annotations["workers/message"] !== value.expectedMessage ||
    health.status !== "ok" ||
    health.environment !== environment ||
    !record(health.cloudflareVersion) ||
    health.cloudflareVersion.id !== version.id ||
    health.cloudflareVersion.tag !== value.expectedTag ||
    typeof health.db !== "string" ||
    !health.db.trim() ||
    ["unreachable", "missing-schema-version"].includes(health.db.trim())
  )
    return null;
  return {
    deploymentId: deployment.id,
    versionId: version.id as string,
    tag: value.expectedTag,
    message: value.expectedMessage,
    evidence: `deployment:${deployment.id}`,
  };
}

/** Called after exact release verification; enrollment never enables any scope. */
export async function registerVerifiedCaptureDeployment(env: CaptureEnv, proof: unknown): Promise<ControlResult> {
  const role = progressionDataset(env.ENVIRONMENT),
    verified = releaseProof(proof, env.ENVIRONMENT);
  if (!role || !verified) return { ok: false, code: "invalid_evidence" };
  try {
    const db = primary(env);
    const existing = await queryOne<Record<string, unknown>>(
      db,
      "SELECT worker_version_id,worker_version_tag,release_message,resource_role,revoked_at FROM progression_capture_deployments WHERE id=?",
      [verified.deploymentId],
    );
    if (existing)
      return existing.worker_version_id === verified.versionId &&
        existing.worker_version_tag === verified.tag &&
        existing.release_message === verified.message &&
        existing.resource_role === role &&
        existing.revoked_at === null
        ? { ok: true }
        : { ok: false, code: "invalid_evidence" };
    const results = await executeBatch(db, [
      prepareStmt(
        db,
        `UPDATE progression_capture_deployments SET revoked_at=MAX(verified_at,${NOW}) WHERE resource_role=? AND revoked_at IS NULL`,
        [role],
      ),
      prepareStmt(
        db,
        `INSERT INTO progression_capture_deployments(id,resource_role,worker_version_id,worker_version_tag,release_message,evidence)
        VALUES(?,?,?,?,?,?)`,
        [verified.deploymentId, role, verified.versionId, verified.tag, verified.message, verified.evidence],
      ),
    ]);
    if (results.every((result) => result.success === true) && results[1]?.meta.changes === 1) {
      resetTrustedCaptureCache();
      return { ok: true };
    }
    return failed();
  } catch {
    return failed();
  }
}

/** Invoke before any deployment/rollback, including a deployment whose command may fail. */
export async function closeCaptureDeployment(env: CaptureEnv): Promise<ControlResult> {
  const role = progressionDataset(env.ENVIRONMENT);
  if (!role) return failed();
  try {
    const result = await executeSql(
      primary(env),
      `UPDATE progression_capture_deployments SET revoked_at=MAX(verified_at,${NOW})
      WHERE resource_role=? AND revoked_at IS NULL`,
      [role],
    );
    if (result.success) {
      resetTrustedCaptureCache();
      return { ok: true };
    }
    return failed();
  } catch {
    return failed();
  }
}

async function queryTrustedCaptureFromD1(
  env: CaptureEnv,
  role: string,
  version: { id: string; tag: string },
  scope: ProgressionScope & { schemaRevision?: string },
  preVerified?: {
    flowVersionId: string;
    campaignId: string;
    flowId: string;
    schemaRevision: string;
    mode: string;
  } | null,
): Promise<TrustedCapture | null> {
  const { schemaRevision } = scope;
  const db = readSession(env);
  const current = (session: D1DatabaseSession) =>
    queryOne<Record<string, unknown>>(
      session,
      `SELECT e.generation,e.enabled_at,d.evidence,p.value AS privacy_value,f.schema_revision,${PUBLICATION_COLUMNS}
      FROM progression_capture_epochs e JOIN progression_capture_deployments d ON d.id=e.deployment_id
      JOIN flows f ON CAST(f.id AS TEXT)=e.flow_id JOIN campaigns c ON CAST(c.id AS TEXT)=e.campaign_id
      JOIN app_settings p ON p.key='privacy'
      ${PUBLICATION_JOIN}
      WHERE e.resource_role=? AND e.campaign_id=? AND e.flow_id=? AND e.disabled_at IS NULL AND e.enabled_at<=${NOW}
      AND d.resource_role=e.resource_role AND d.revoked_at IS NULL AND d.verified_at<=e.enabled_at
      AND d.worker_version_id=? AND d.worker_version_tag=? AND (${ELIGIBILITY}) LIMIT 1`,
      [role, scope.campaignId, scope.flowId, version.id, version.tag],
    );
  const row = await boundedRead(
    (async () => {
      const candidate = await current(db);
      if (!candidate) return null;
      const alreadyVerified =
        candidate.delivery_mode === "paired" &&
        preVerified &&
        preVerified.mode === "paired" &&
        preVerified.flowVersionId === candidate.delivery_version_id &&
        preVerified.campaignId === scope.campaignId &&
        preVerified.flowId === scope.flowId &&
        preVerified.schemaRevision === candidate.schema_revision;
      if (!alreadyVerified && !(await verifiedPublication(db, candidate, scope))) return null;
      if (candidate.delivery_mode === "independent") return candidate;
      const confirmed = await current(readSession(env));
      return confirmed &&
        confirmed.generation === candidate.generation &&
        confirmed.schema_revision === candidate.schema_revision &&
        confirmed.delivery_version_id === candidate.delivery_version_id &&
        confirmed.delivery_payload_json === candidate.delivery_payload_json
        ? confirmed
        : null;
    })(),
  );
  if (
    !row ||
    !validGeneration(row.generation) ||
    !validTime(row.enabled_at) ||
    !validEvidence(row.evidence) ||
    typeof row.schema_revision !== "string" ||
    !UUID.test(row.schema_revision) ||
    (schemaRevision !== undefined && row.schema_revision !== schemaRevision) ||
    !privacyAllowed(row.privacy_value)
  )
    return null;
  return { generation: row.generation, evidence: row.evidence, enabledAt: row.enabled_at };
}

/** Read current privacy/collect/state and the exact admitted serving version (replica by default, CLICK_READ_MODE=primary fallback); callers preserve navigation on null. */
export async function readTrustedCapture(
  env: CaptureEnv,
  scope: ProgressionScope & { schemaRevision?: string },
  options?: {
    verifiedDeliveryVersion?: {
      flowVersionId: string;
      campaignId: string;
      flowId: string;
      schemaRevision: string;
      mode: string;
    } | null;
    defer?: (task: Promise<unknown>) => void;
  },
): Promise<TrustedCapture | null> {
  const version = servingVersion(env),
    role = progressionDataset(env.ENVIRONMENT);
  const { schemaRevision, ...baseScope } = scope;
  if (
    !version ||
    !role ||
    !progressionScopeSchema.safeParse(baseScope).success ||
    (schemaRevision !== undefined && !UUID.test(schemaRevision))
  )
    return null;
  try {
    const kv = env.DOMAIN_CONFIG_CACHE;
    if (!kv || typeof kv.get !== "function" || typeof kv.put !== "function") {
      return await queryTrustedCaptureFromD1(env, role, version, scope, options?.verifiedDeliveryVersion);
    }
    const cacheKey = negativeCaptureCacheKey(role, scope.campaignId, scope.flowId, schemaRevision, version);
    if (hasFreshNegativeL0(cacheKey)) return null;
    try {
      if ((await kv.get(cacheKey, { cacheTtl: NEGATIVE_CAPTURE_KV_EDGE_TTL_SEC })) === "0") {
        setNegativeL0(cacheKey);
        return null;
      }
    } catch {
      // KV failure falls back to D1.
    }
    const fresh = await queryTrustedCaptureFromD1(env, role, version, scope, options?.verifiedDeliveryVersion);
    if (fresh === null) {
      setNegativeL0(cacheKey);
      const write = kv.put(cacheKey, "0", { expirationTtl: NEGATIVE_CAPTURE_KV_TTL_SEC }).catch(() => {});
      if (options?.defer) options.defer(write);
      else void write;
    }
    return fresh;
  } catch {
    return null;
  }
}

/** No caller timestamp is accepted; the D1 insert establishes the earliest possible coverage boundary. */
export async function enableProgressionCapture(env: CaptureEnv, scope: ProgressionScope): Promise<ControlResult> {
  const role = progressionDataset(env.ENVIRONMENT),
    version = servingVersion(env);
  if (!role || !version || !progressionScopeSchema.safeParse(scope).success) return failed();
  try {
    const db = primary(env);
    const candidate = await queryOne<Record<string, unknown>>(
      db,
      `SELECT p.value AS privacy_value,f.schema_revision,${PUBLICATION_COLUMNS}
      FROM flows f JOIN campaigns c ON CAST(c.id AS TEXT)=?
      JOIN app_settings p ON p.key='privacy' ${PUBLICATION_JOIN}
      WHERE CAST(f.id AS TEXT)=? AND (${ELIGIBILITY})
      ORDER BY v.created_at DESC,v.flow_version_id LIMIT 1`,
      [scope.campaignId, scope.flowId],
    );
    if (
      !candidate ||
      !privacyAllowed(candidate.privacy_value) ||
      typeof candidate.schema_revision !== "string" ||
      !UUID.test(candidate.schema_revision) ||
      !(await verifiedPublication(db, candidate, scope))
    )
      return failed();
    const generation = `business:${crypto.randomUUID()}`;
    const result = await executeSql(
      db,
      `INSERT INTO progression_capture_epochs(generation,resource_role,campaign_id,flow_id,deployment_id)
      SELECT ?,?,CAST(c.id AS TEXT),CAST(f.id AS TEXT),d.id FROM flows f JOIN campaigns c ON CAST(c.id AS TEXT)=?
      JOIN app_settings p ON p.key='privacy' JOIN progression_capture_deployments d ON d.resource_role=? AND d.revoked_at IS NULL
      ${PUBLICATION_JOIN}
      WHERE CAST(f.id AS TEXT)=? AND d.worker_version_id=? AND d.worker_version_tag=?
      AND d.verified_at<=${NOW} AND (${ELIGIBILITY})
      AND f.schema_revision=? AND f.landing_offer_mode=?
      AND (f.landing_offer_mode='independent' OR (v.flow_version_id=? AND v.payload_json=?))
      AND NOT EXISTS(SELECT 1 FROM progression_capture_epochs old WHERE old.resource_role=? AND old.campaign_id=? AND old.flow_id=? AND old.disabled_at IS NULL)`,
      [
        generation,
        role,
        scope.campaignId,
        role,
        scope.flowId,
        version.id,
        version.tag,
        candidate.schema_revision,
        candidate.delivery_mode,
        candidate.delivery_version_id ?? null,
        candidate.delivery_payload_json ?? null,
        role,
        scope.campaignId,
        scope.flowId,
      ],
    );
    if (result.success && result.changes === 1) {
      resetTrustedCaptureCache();
      await clearNegativeCaptureKv(env, role, scope.campaignId, scope.flowId, candidate.schema_revision, version);
      return { ok: true };
    }
    return failed();
  } catch {
    return failed();
  }
}
export async function disableProgressionCapture(env: CaptureEnv, scope: ProgressionScope): Promise<ControlResult> {
  const role = progressionDataset(env.ENVIRONMENT);
  if (!role || !progressionScopeSchema.safeParse(scope).success) return failed();
  try {
    const result = await executeSql(
      primary(env),
      `UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,${NOW})
      WHERE resource_role=? AND campaign_id=? AND flow_id=? AND disabled_at IS NULL`,
      [role, scope.campaignId, scope.flowId],
    );
    if (result.success) {
      resetTrustedCaptureCache();
      return { ok: true };
    }
    return failed();
  } catch {
    return failed();
  }
}
export async function readCaptureEpochs(
  env: CaptureEnv,
  scope: ProgressionScope,
  range?: ProgressionRange,
): Promise<{ ok: true; epochs: CaptureEpoch[] } | { ok: false }> {
  const role = progressionDataset(env.ENVIRONMENT),
    version = servingVersion(env);
  if (
    !role ||
    !version ||
    !progressionScopeSchema.safeParse(scope).success ||
    (range && !progressionRangeSchema.safeParse(range).success)
  )
    return { ok: false };
  try {
    const result = await boundedRead(
      prepareStmt(
        primary(env),
        `SELECT e.generation,e.enabled_at,e.disabled_at,e.ingestion_until,e.ingestion_evidence,
      d.evidence,d.verified_at,d.revoked_at,d.worker_version_id,d.worker_version_tag
      FROM progression_capture_epochs e JOIN progression_capture_deployments d ON d.id=e.deployment_id AND d.resource_role=e.resource_role
      WHERE e.resource_role=? AND e.campaign_id=? AND e.flow_id=?${range ? " AND e.enabled_at<? AND (e.disabled_at IS NULL OR e.disabled_at>?)" : ""}
      ORDER BY e.enabled_at,e.generation LIMIT 65`,
        [role, scope.campaignId, scope.flowId, ...(range ? [range.until, range.since] : [])],
      ).all<Record<string, unknown>>(),
    );
    if (result.success !== true || !Array.isArray(result.results) || result.results.length > 64) return { ok: false };
    let epochs: CaptureEpoch[] = [];
    for (const row of result.results) {
      if (
        !validGeneration(row.generation) ||
        !validTime(row.enabled_at) ||
        !validTime(row.verified_at) ||
        row.enabled_at < row.verified_at ||
        (row.disabled_at !== null && (!validTime(row.disabled_at) || row.disabled_at < row.enabled_at)) ||
        !validEvidence(row.evidence) ||
        typeof row.worker_version_id !== "string" ||
        !UUID.test(row.worker_version_id) ||
        typeof row.worker_version_tag !== "string" ||
        !TAG.test(row.worker_version_tag) ||
        (row.revoked_at !== null &&
          (!validTime(row.revoked_at) || row.disabled_at === null || row.disabled_at > row.revoked_at)) ||
        (row.ingestion_until !== null &&
          (!validTime(row.ingestion_until) ||
            row.ingestion_until < row.enabled_at ||
            (row.disabled_at !== null && row.ingestion_until > row.disabled_at))) ||
        (row.ingestion_until === null
          ? row.ingestion_evidence !== null
          : typeof row.ingestion_evidence !== "string" || !/^[A-Za-z0-9:_-]{1,128}$/.test(row.ingestion_evidence)) ||
        (row.disabled_at === null &&
          (row.revoked_at !== null || row.worker_version_id !== version.id || row.worker_version_tag !== version.tag))
      )
        return { ok: false };
      // D1 timestamps have millisecond precision. An immediate close records history, not covered time.
      if (range && row.disabled_at === row.enabled_at) continue;
      epochs = [
        ...epochs,
        {
          generation: row.generation,
          evidence: row.evidence,
          enabledAt: row.enabled_at,
          disabledAt: row.disabled_at as string | null,
          ingestionUntil: row.ingestion_until as string | null,
          ingestionEvidence: row.ingestion_evidence as string | null,
        },
      ];
    }
    if (
      epochs.some(
        (epoch, i) => i > 0 && (epochs[i - 1].disabledAt === null || epochs[i - 1].disabledAt! > epoch.enabledAt),
      )
    )
      return { ok: false };
    return { ok: true, epochs };
  } catch {
    return { ok: false };
  }
}
