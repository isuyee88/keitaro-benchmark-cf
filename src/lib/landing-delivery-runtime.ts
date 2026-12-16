import type { Ct3TokenPayload, Env } from "../types";
import { INBOUND_PARAMETER_KEYS } from "../../shared/inbound-parameters";
import { PROGRESSION_SCHEMA } from "../../shared/progression-contract";
import {
  loadFlowDeliveryVersion,
  loadLandingDeliveryVersion,
  type FlowDeliveryVersion,
  type LandingDeliveryVersion,
} from "./runtime-delivery-versions";
import {
  decryptExternalCtaToken,
  encryptExternalCtaToken,
  signCtaDeliveryToken,
  CTA_TOKEN_MAX_TTL_SECONDS,
  type CtaDeliveryTokenPayload,
} from "./cta-token";
import {
  prepareRuntimeOfferResponse,
  RuntimeStorageError,
  type IndependentDimensions,
  type IndependentRuntimeResult,
  type IndependentTargetBinding,
  type IndependentTargetChoice,
} from "./independent-runtime";
import { visibleFlowIdsSql as visibleFlowIds } from "./flow-visibility";
import { buildLandingRedirectUrl, createLandingRedirectResponse } from "./click-response";
import type { DeferTask } from "./outbound-subid";
import { createCt3 } from "./ct3";
import { resolveCapacityOfferCached } from "./offer-capacity-cache";
import { loadFlowDeliveryVersionCached } from "./runtime-version-cache";
import { TieredCache } from "./tiered-cache";
import { readCampaignEpoch, readLiveConfigVersion } from "./live-config-cache";
import { safeIndependentOfferUrl } from "./independent-offer-url";
import { rewriteLandingCta } from "./landing-cta";
import { fetchPreloadLandingHtml, injectBaseHref, type PreloadFetch } from "./landing-preload";
import { writeProgressionEvent } from "./progression-ae";
import { buildGateHandoffResponse } from "./landing-gate-handoff";
import { isGateEnabled } from "./landing-hmac-gate";
import { mainSettingsSchema, privacySettingsSchema } from "./settings";
import { loadRuntimeSettings } from "./runtime-settings";
import type { VisitorPairedRow } from "./visitor-binding";
import { executeBatch, hotPathSession, prepareStmt, queryOne } from "../infra/db";

export type DeliveryTargetChoice = IndependentTargetChoice;
export type DeliveryTargetBinding = IndependentTargetBinding;
interface DeliveryContext {
  audience: string;
  dimensions: IndependentDimensions;
  captureGeneration: string | null;
  nowMs?: number;
  binding?: DeliveryTargetBinding;
  /** Off-response scheduling for best-effort writes (attribution persistence). */
  defer?: DeferTask;
  /** #530 ordinal11：dry-run 传播——守卫归因 DO（经共享 prepareRuntimeOfferResponse）与 progression 观察。 */
  dryRun?: boolean;
  /** 可选自定义 preload 抓取器（单测注入）。 */
  preloadFetch?: PreloadFetch;
}
export interface DeliveryEntryInput extends DeliveryContext {
  version: FlowDeliveryVersion;
  root: Ct3TokenPayload;
  macros: CtaDeliveryTokenPayload["macros"];
  privacy: boolean;
  collectClicks: boolean;
}
export interface DeliveryContinuationInput extends DeliveryContext {
  capability: CtaDeliveryTokenPayload;
  transport: "internal" | "external";
}
export interface LandingBridgeInput {
  audience: string;
  capability: CtaDeliveryTokenPayload;
  externalToken: string;
  nowMs?: number;
}
type DeliveryControls = Readonly<{ privacy: boolean; observe: boolean; cookies: boolean }>;
export type DeliveryRuntimeResult =
  | (Extract<IndependentRuntimeResult, { ok: true }> & { deliveryControls: DeliveryControls })
  | Extract<IndependentRuntimeResult, { ok: false }>;
export type LandingBridgeResult =
  { ok: true; response: Response; url: string } | { ok: false; reason: "unavailable" | "storage_unavailable" };

type CurrentFlow = {
  collect_clicks: number;
  parameters: string | null;
  use_title_as_keyword: number;
  privacy_key: string | null;
  privacy_value: unknown;
  main_key: string | null;
  main_value: unknown;
};
type Pair = Extract<FlowDeliveryVersion, { mode: "paired" }>["pairs"][number];
type LandingReference = { landingId: string; landingVersionId: string };
type OfferReference = { offerId: string; weight: number; position: number };
type Allocation = { landingId: string; offerId: string; reference?: LandingReference; choice: DeliveryTargetChoice };
const primary = (db: D1Database) => (typeof db.withSession === "function" ? hotPathSession(db) : db);
const unavailable = () => ({ ok: false as const, reason: "unavailable" as const });
const ct3 = createCt3();
const defaultPrivacy = privacySettingsSchema.parse({}).allowCollectingData;
const defaultTrackingCookies = mainSettingsSchema.parse({}).trackingCookies;

async function storage<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch {
    throw new RuntimeStorageError("Landing delivery storage unavailable");
  }
}
function failure(error: unknown) {
  return error instanceof RuntimeStorageError
    ? { ok: false as const, reason: "storage_unavailable" as const }
    : unavailable();
}
function settingAllowed(key: string | null, value: unknown, field: string, fallback: boolean): boolean {
  if (key === null) return fallback;
  if (typeof value !== "string" || value.length > 65536) return false;
  try {
    const parsed: unknown = JSON.parse(value);
    return (
      !!parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>)[field] === true
    );
  } catch {
    return false;
  }
}
function controls(current: CurrentFlow, input: { privacy: boolean; collectClicks: boolean }) {
  const privacy =
    input.privacy && settingAllowed(current.privacy_key, current.privacy_value, "allowCollectingData", defaultPrivacy);
  const collectClicks = input.collectClicks && current.collect_clicks === 1;
  const observe = privacy && collectClicks;
  return {
    privacy,
    collectClicks,
    observe,
    bind: observe && settingAllowed(current.main_key, current.main_value, "trackingCookies", defaultTrackingCookies),
  };
}
/**
 * https://github.com/isuyee88/affiliate-cloudflare-stack/issues/622 首票三态：定向依赖查询必须把
 * 「完整空集合」「完整有结果」「查询不完整/部分失败」分开，调用方空集合无副作用动作、部分失败走
 * 保守降级，绝不把已知子集当精准成功。
 *  - empty     —— 查询完整且 collectingFlowIds 为空：该 campaign 无任何 collecting flow，无副作用授权。
 *                 仍携带 privacy/cookies（来自完整 settings 读），使既有布尔门控行为不变。
 *  - ok        —— 查询完整且有 collecting flow：可据此授权 binding / parent 上下文捕获。
 *  - partial   —— 任一依赖读失败（statement success、settings 缺失、batch 抛错）：不能视为精准成功，
 *                 记录稳定原因，调用方必须保守回退（fail-closed 或拒绝授权副作用）。
 */
export type DeliverySideEffectControls =
  | { status: "empty"; privacy: boolean; cookies: boolean }
  | { status: "ok"; privacy: boolean; cookies: boolean; collectingFlowIds: readonly string[] }
  | { status: "partial"; reason: string };

const SIDE_EFFECT_CONTROLS_REASON = "authorization-unavailable";

function partialSideEffectControls(): { status: "partial"; reason: string } {
  // #622：稳定原因事件，不带原始错误/参数/token/ID；调用方据此保守降级，绝不把部分结果计为精准成功。
  console.warn({ event: "delivery_side_effect_controls_partial", reason: SIDE_EFFECT_CONTROLS_REASON });
  return { status: "partial", reason: SIDE_EFFECT_CONTROLS_REASON };
}

/** Authorize pre-delivery DO effects from primary state without changing Flow filter/rotation semantics. */
export async function loadDeliverySideEffectControls(
  database: D1Database,
  campaignId: string,
): Promise<DeliverySideEffectControls> {
  type ControlRow = {
    privacy_key: string | null;
    privacy_value: unknown;
    main_key: string | null;
    main_value: unknown;
    flow_id?: string | number;
  };
  const db = primary(database);
  let reads: ReadonlyArray<{
    success: boolean;
    results?: ReadonlyArray<ControlRow>;
  }>;
  try {
    reads = await executeBatch<ControlRow>(db, [
      prepareStmt(
        db,
        `SELECT p.key AS privacy_key,p.value AS privacy_value,m.key AS main_key,m.value AS main_value
        FROM (SELECT 1) scope LEFT JOIN app_settings p ON p.key='privacy'
        LEFT JOIN app_settings m ON m.key='main'`,
      ),
      prepareStmt(
        db,
        `SELECT f.id AS flow_id FROM flows f
          LEFT JOIN campaign_flows cf ON cf.flow_id=f.id AND cf.campaign_id=?
          WHERE f.id IN ${visibleFlowIds}
            AND EXISTS (SELECT 1 FROM campaigns c WHERE c.id=? AND c.state='active' AND c.archived_at IS NULL)
            AND f.state='active' AND f.archived_at IS NULL
            AND (cf.flow_id IS NULL OR cf.state='active')
            AND COALESCE(cf.collect_clicks,f.collect_clicks)=1`,
        [campaignId, campaignId, campaignId, campaignId],
      ),
    ]);
  } catch {
    // 依赖读抛错（传输/存储故障）= 查询不完整，不得当作成功空或精准成功。
    return partialSideEffectControls();
  }
  const settings = reads[0]?.results?.[0];
  const flows = reads[1]?.results;
  if (reads.some((read) => !read.success) || !settings || !Array.isArray(flows)) return partialSideEffectControls();
  const privacy = settingAllowed(settings.privacy_key, settings.privacy_value, "allowCollectingData", defaultPrivacy);
  const cookies = settingAllowed(settings.main_key, settings.main_value, "trackingCookies", defaultTrackingCookies);
  const collectingFlowIds = flows.map((row) => String(row.flow_id));
  // #622：真实空（查询完整但无 collecting flow）是合法结果，不是失败——调用方据此「无动作」而非回源误判。
  if (collectingFlowIds.length === 0) return { status: "empty", privacy, cookies };
  return { status: "ok", privacy, cookies, collectingFlowIds };
}

const sideEffectControlsCache = new TieredCache<string, DeliverySideEffectControls>({
  ttlMs: 60_000,
  maxEntries: 512,
});

/**
 * #753 / #664：v2 点击热路径读侧分级缓存（L0 内存 + Singleflight + KV）。
 * 以 `(campaignId, liveConfigVersion, campaignEpoch)` 精确分片：管理端保存设置或 Flow 即递增 version/epoch，
 * 既免去每次点击 ~170ms 的 D1 主库往返，又保证零脏读；若 version/epoch 不可用（如单测双身），立即直落 D1。
 */
export async function loadDeliverySideEffectControlsCached(
  env: Env,
  campaignId: string,
): Promise<DeliverySideEffectControls> {
  const kv = env.DOMAIN_CONFIG_CACHE;
  if (!kv || typeof kv.get !== "function" || typeof kv.put !== "function") {
    return loadDeliverySideEffectControls(env.DB, campaignId);
  }
  const [version, epoch] = await Promise.all([readLiveConfigVersion(env), readCampaignEpoch(env, campaignId)]);
  if (!version || epoch.status === "unavailable") {
    return loadDeliverySideEffectControls(env.DB, campaignId);
  }
  const cacheKey = `side-effects:v1:${campaignId}:${version}:${epoch.token ?? "0"}`;
  const result = await sideEffectControlsCache.get(cacheKey, async () => {
    try {
      const raw = await kv.get(cacheKey);
      if (raw) {
        const parsed = JSON.parse(raw) as DeliverySideEffectControls;
        if (parsed && (parsed.status === "ok" || parsed.status === "empty")) return parsed;
      }
    } catch {
      // KV 读失败回退 D1
    }
    const fresh = await loadDeliverySideEffectControls(env.DB, campaignId);
    if (fresh.status !== "partial") {
      try {
        await kv.put(cacheKey, JSON.stringify(fresh), { expirationTtl: 300 });
      } catch {
        // KV 写失败不阻断返回
      }
    }
    return fresh;
  });
  if (result.status === "partial") sideEffectControlsCache.invalidate(cacheKey);
  return result;
}

const currentFlowCache = new TieredCache<string, CurrentFlow | null>({
  ttlMs: 60_000,
  maxEntries: 512,
});

/**
 * #976 / #664 H2：点击热路径读侧分级缓存 `currentFlow`（campaign 路由参数 + collect_clicks + 关联活动态）。
 * 与 `loadDeliverySideEffectControlsCached` 同一失效契约：以
 * `(campaignId, flowId, mode, liveConfigVersion, campaignEpoch)` 分片——管理端保存 Settings/Flow/Campaign
 * 即递增 version/epoch，保证零脏读；version/epoch 或 KV 不可用时立即直落 D1。
 * 仅缓存「可投放」非空结果（`null`=不可投，属合法冷态，避免掩盖刚重激活的 Flow），TTL=60s 兜底。
 */
export async function loadCurrentFlowCached(env: Env, version: FlowDeliveryVersion): Promise<CurrentFlow | null> {
  const kv = env.DOMAIN_CONFIG_CACHE;
  if (!kv || typeof kv.get !== "function" || typeof kv.put !== "function") {
    return currentFlow(env.DB, version);
  }
  try {
    const [cfgVersion, epoch] = await Promise.all([
      readLiveConfigVersion(env),
      readCampaignEpoch(env, version.campaignId),
    ]);
    if (!cfgVersion || epoch.status === "unavailable") {
      return currentFlow(env.DB, version);
    }
    const cacheKey = `current-flow:v1:${version.campaignId}:${version.flowId}:${version.mode}:${cfgVersion}:${epoch.token ?? "0"}`;
    const result = await currentFlowCache.get(cacheKey, async () => {
      try {
        const raw = await kv.get(cacheKey);
        if (raw) {
          const parsed = JSON.parse(raw) as CurrentFlow;
          if (parsed && typeof parsed.collect_clicks === "number") return parsed;
        }
      } catch {
        // KV 读失败回退 D1
      }
      const fresh = await currentFlow(env.DB, version);
      if (fresh !== null) {
        try {
          await kv.put(cacheKey, JSON.stringify(fresh), { expirationTtl: 300 });
        } catch {
          // KV 写失败不阻断返回
        }
      }
      return fresh;
    });
    return result;
  } catch {
    // 任何缓存机制异常（cfg/epoch 解析、KV、内存缓存）都回落既有 D1 读，绝不带回 bug 到热路径。
    return currentFlow(env.DB, version);
  }
}
async function prepareDeliveryOfferResponse(
  flags: ReturnType<typeof controls>,
  ...input: Parameters<typeof prepareRuntimeOfferResponse>
): Promise<DeliveryRuntimeResult> {
  const result = await prepareRuntimeOfferResponse(...input);
  if (!result.ok) return result;
  const headers = new Headers(result.response.headers);
  headers.set("Referrer-Policy", "no-referrer");
  return {
    ...result,
    deliveryControls: { privacy: flags.privacy, observe: flags.observe, cookies: flags.bind },
    response: new Response(result.response.body, {
      status: result.response.status,
      statusText: result.response.statusText,
      headers,
    }),
  };
}
async function currentFlow(db: D1Database, version: FlowDeliveryVersion): Promise<CurrentFlow | null> {
  // Membership and the per-Campaign routing state come from the association rule, never from the
  // `flows.campaign_id` mirror: that column names one arbitrary association, so a shared Flow
  // would look inactive in every other Campaign it is attached to.
  return storage(() =>
    queryOne<CurrentFlow>(
      primary(db),
      `
    SELECT COALESCE(cf.collect_clicks,f.collect_clicks) AS collect_clicks,c.parameters,c.use_title_as_keyword,
      p.key AS privacy_key,p.value AS privacy_value,m.key AS main_key,m.value AS main_value
    FROM flows f JOIN campaigns c ON c.id=?
    LEFT JOIN campaign_flows cf ON cf.flow_id=f.id AND cf.campaign_id=c.id
    LEFT JOIN app_settings p ON p.key='privacy' LEFT JOIN app_settings m ON m.key='main'
    WHERE f.id=? AND c.state='active' AND c.archived_at IS NULL AND f.archived_at IS NULL
      AND f.landing_offer_mode=?
      AND (CASE WHEN cf.campaign_id IS NULL THEN f.state
        WHEN f.state='active' AND cf.state='active' THEN 'active' ELSE 'inactive' END)='active'
      AND COALESCE(f.direct_url,'')='' AND COALESCE(f.action_type,'')=''
      AND (cf.flow_id IS NOT NULL OR (f.campaign_id=c.id
        AND NOT EXISTS (SELECT 1 FROM campaign_flows any_cf WHERE any_cf.flow_id=f.id)))
  `,
      [version.campaignId, version.flowId, version.mode],
    ),
  );
}
async function eligible(db: D1Database, kind: "landing" | "offer", ids: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Set();
  const marks = unique.map(() => "?").join(",");
  const result = await storage(() =>
    prepareStmt(
      primary(db),
      kind === "landing"
        ? `SELECT id FROM landings WHERE id IN (${marks}) AND state='active' AND archived_at IS NULL AND type IN ('local','redirect','preload','action')`
        : `SELECT id FROM offers WHERE id IN (${marks}) AND status='active' AND archived_at IS NULL`,
      unique,
    ).all<{ id: string | number }>(),
  );
  if (!result.success || !Array.isArray(result.results))
    throw new RuntimeStorageError("Landing eligibility unavailable");
  return new Set(result.results.map((row) => String(row.id)));
}
function seed(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}
function weighted<T extends { weight: number }>(rows: readonly T[], value: number): T | undefined {
  const total = rows.reduce((sum, row) => sum + row.weight, 0);
  if (!total) return undefined;
  let remaining = value % total;
  for (const row of rows) {
    if (remaining < row.weight) return row;
    remaining -= row.weight;
  }
  return undefined;
}
function macrosChecked(input: CtaDeliveryTokenPayload["macros"]): Record<string, string> {
  const entries = Object.entries(input);
  if (
    entries.some(
      ([key, value]) => !INBOUND_PARAMETER_KEYS.includes(key) || typeof value !== "string" || value.length > 512,
    ) ||
    new TextEncoder().encode(JSON.stringify(input)).length > 4096 ||
    (input.cost !== undefined &&
      (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(input.cost) || !Number.isFinite(Number(input.cost))))
  )
    throw new Error("Invalid Landing delivery macros");
  return Object.fromEntries(entries as [string, string][]);
}
function ordered<T extends { position: number }>(rows: readonly T[], id: (row: T) => string): T[] {
  return [...rows].sort((a, b) => a.position - b.position || id(a).localeCompare(id(b)));
}
function orderedPairs(rows: readonly Pair[]): Pair[] {
  // Array.sort is stable: equal positions retain the immutable original tuple order.
  return [...rows].sort((a, b) => a.position - b.position);
}
function pairedRows(pairs: readonly Pair[]): VisitorPairedRow[] {
  return pairs.map(({ landingId, offerId, weight }) => ({ landingId, offerId, weight }));
}
function uniqueIds(ids: readonly string[]): string[] {
  return [...new Set(ids.filter(Boolean))];
}
async function allocateEntry(
  db: D1Database,
  version: FlowDeliveryVersion,
  clickId: string,
): Promise<Allocation | null> {
  const before = version.offerSelection === "before_click";
  if (version.mode === "paired") {
    const rows = orderedPairs(version.pairs.filter((row) => row.weight > 0));
    const [landings, offers] = await Promise.all([
      eligible(
        db,
        "landing",
        rows.map((row) => row.landingId),
      ),
      eligible(
        db,
        "offer",
        rows.filter((row) => before || !row.landingId).map((row) => row.offerId),
      ),
    ]);
    const pairs = rows.filter(
      (row) =>
        (!row.landingId || landings.has(row.landingId)) && (!before && row.landingId ? true : offers.has(row.offerId)),
    );
    const rowSeed = seed(`${clickId}:pair`);
    const row = weighted(pairs, rowSeed);
    if (!row) return null;
    const offerId = before || !row.landingId ? row.offerId : "";
    return {
      landingId: row.landingId,
      offerId,
      ...(row.landingId ? { reference: { landingId: row.landingId, landingVersionId: row.landingVersionId! } } : {}),
      choice: {
        flowVersionId: version.flowVersionId,
        stage: "entry",
        selectionStage: before ? "before" : "after",
        eligibleLandingIds: uniqueIds(pairs.map((pair) => pair.landingId)),
        eligibleOfferIds: uniqueIds(pairs.map((pair) => pair.offerId)),
        proposedLandingId: row.landingId,
        proposedOfferId: offerId,
        pairedRows: pairedRows(pairs),
        rowSeed,
      },
    };
  }
  const needsOffer = before || version.landingPool.length === 0;
  const [landingIds, offerIds] = await Promise.all([
    eligible(
      db,
      "landing",
      version.landingPool.map((row) => row.landingId),
    ),
    needsOffer
      ? eligible(
          db,
          "offer",
          version.offerPool.map((row) => row.offerId),
        )
      : Promise.resolve(new Set<string>()),
  ]);
  const landings = ordered(
    version.landingPool.filter((row) => row.weight > 0 && landingIds.has(row.landingId)),
    (row) => row.landingId,
  );
  const offers = ordered(
    version.offerPool.filter((row) => row.weight > 0 && offerIds.has(row.offerId)),
    (row) => row.offerId,
  );
  const landing = weighted(landings, seed(`${clickId}:landing`));
  const offer = needsOffer ? weighted(offers, seed(`${clickId}:offer`)) : undefined;
  if ((version.landingPool.length && !landing) || (needsOffer && !offer)) return null;
  return {
    landingId: landing?.landingId || "",
    offerId: offer?.offerId || "",
    reference: landing,
    choice: {
      flowVersionId: version.flowVersionId,
      stage: "entry",
      selectionStage: before ? "before" : "after",
      eligibleLandingIds: landings.map((row) => row.landingId),
      eligibleOfferIds: offers.map((row) => row.offerId),
      proposedLandingId: landing?.landingId || "",
      proposedOfferId: offer?.offerId || "",
    },
  };
}
function entryBindingValid(
  version: FlowDeliveryVersion,
  allocation: Allocation,
  target: { landingId: string; offerId: string },
): boolean {
  if (version.mode === "paired")
    return !!allocation.choice.pairedRows?.some(
      (row) =>
        row.landingId === target.landingId &&
        (version.offerSelection === "after_click" && row.landingId
          ? target.offerId === ""
          : row.offerId === target.offerId),
    );
  return (
    (version.landingPool.length
      ? allocation.choice.eligibleLandingIds.includes(target.landingId)
      : target.landingId === "") &&
    (version.offerSelection === "before_click" || !version.landingPool.length
      ? allocation.choice.eligibleOfferIds.includes(target.offerId)
      : target.offerId === "")
  );
}
function referenceFor(version: FlowDeliveryVersion, landingId: string): LandingReference | undefined {
  if (version.mode === "independent")
    return version.landingPool.find((row) => row.weight > 0 && row.landingId === landingId);
  const pair = version.pairs.find((row) => row.weight > 0 && row.landingId === landingId);
  return pair?.landingVersionId ? { landingId, landingVersionId: pair.landingVersionId } : undefined;
}
interface LandingGateMeta {
  gate_enabled?: number | null;
  gate_mode?: string | null;
  gate_ttl_seconds?: number | null;
}

async function landingFor(
  db: D1Database,
  reference: LandingReference,
): Promise<{ landing: LandingDeliveryVersion; gate: LandingGateMeta } | null> {
  const landing = await storage(() =>
    loadLandingDeliveryVersion(primary(db), reference.landingId, reference.landingVersionId),
  );
  if (!landing) return null;
  const current = await storage(() =>
    queryOne<{
      type: string;
      gate_enabled?: number | null;
      gate_mode?: string | null;
      gate_ttl_seconds?: number | null;
    }>(
      primary(db),
      "SELECT type, gate_enabled, gate_mode, gate_ttl_seconds FROM landings WHERE id=? AND state='active' AND archived_at IS NULL",
      [reference.landingId],
    ),
  );
  if (current?.type !== landing.delivery.kind) return null;
  return {
    landing,
    gate: {
      gate_enabled: current.gate_enabled,
      gate_mode: current.gate_mode,
      gate_ttl_seconds: current.gate_ttl_seconds,
    },
  };
}
function observeLanding(
  env: Env,
  input: DeliveryContext,
  version: FlowDeliveryVersion,
  root: Ct3TokenPayload,
  landingId: string,
  kind: "html" | "http302" | "meta" | "js",
  enabled: boolean,
  nowMs: number,
): void {
  // #530 ordinal11：dry-run 不写 progression 观察（即使 caller 提供了 generation）。
  if (input.dryRun) return;
  const generation = input.captureGeneration;
  if (
    !enabled ||
    !generation ||
    !/^[A-Za-z0-9:_-]{1,128}$/.test(generation) ||
    generation.startsWith("probe:") ||
    typeof env.PROGRESSION_AE?.writeDataPoint !== "function"
  )
    return;
  try {
    writeProgressionEvent(env.PROGRESSION_AE, {
      schema: PROGRESSION_SCHEMA,
      kind: "landing_view",
      eventId: crypto.randomUUID(),
      clickId: root.clickId,
      campaignId: version.campaignId,
      flowId: version.flowId,
      landingId,
      actualOfferId: "",
      sourceId: root.sourceId || "",
      occurredAt: new Date(nowMs).toISOString(),
      flowSchemaRevision: version.schemaRevision,
      selectionStage: version.offerSelection === "before_click" ? "before" : "after",
      captureGeneration: generation,
      responseKind: kind,
      ...input.dimensions,
      fromLanding: false,
    });
  } catch {
    /* A failed observation never repeats navigation. */
  }
}
function capabilityMatches(
  p: CtaDeliveryTokenPayload,
  version: FlowDeliveryVersion,
  audience: string,
  nowMs: number,
): boolean {
  const now = Math.floor(nowMs / 1000);
  return (
    p.v === 2 &&
    p.aud === audience &&
    p.mode === version.mode &&
    p.campaignId === version.campaignId &&
    p.flowId === version.flowId &&
    p.flowVersionId === version.flowVersionId &&
    p.schemaRevision === version.schemaRevision &&
    p.stage === version.offerSelection &&
    p.expiresAt > now &&
    p.issuedAt <= now + 300 &&
    p.expiresAt > p.issuedAt &&
    p.expiresAt - p.issuedAt <= CTA_TOKEN_MAX_TTL_SECONDS &&
    (p.stage === "before_click" ? !!p.chosenOfferId : p.chosenOfferId === undefined)
  );
}
function continuationOffers(version: FlowDeliveryVersion, p: CtaDeliveryTokenPayload): OfferReference[] {
  const rows =
    version.mode === "paired"
      ? orderedPairs(
          version.pairs.filter(
            (row) => row.landingId === p.landingId && row.landingVersionId === p.landingVersionId && row.weight > 0,
          ),
        )
      : ordered(
          version.offerPool.filter((row) => row.weight > 0),
          (row) => row.offerId,
        );
  return rows.filter((row) => p.stage === "after_click" || row.offerId === p.chosenOfferId);
}

/** Immutable snapshots control targets; current primary authority controls whether they may execute. */
export async function prepareDeliveryEntry(env: Env, input: DeliveryEntryInput): Promise<DeliveryRuntimeResult> {
  try {
    const nowMs = input.nowMs ?? Date.now();
    if (!Number.isFinite(nowMs)) return unavailable();
    const macros = macrosChecked(input.macros);
    const version = await storage(() =>
      loadFlowDeliveryVersionCached(
        primary(env.DB),
        env.DOMAIN_CONFIG_CACHE,
        input.version.flowId,
        input.version.flowVersionId,
      ),
    );
    if (
      !version ||
      version.campaignId !== input.root.campaignId ||
      (input.root.flowId && version.flowId !== input.root.flowId)
    )
      return unavailable();
    const current = await loadCurrentFlowCached(env, version);
    if (!current) return unavailable();
    const flags = controls(current, input);
    const allocation = await allocateEntry(env.DB, version, input.root.clickId);
    if (!allocation) return unavailable();
    const target =
      flags.bind && input.binding
        ? await input.binding(allocation.choice)
        : { landingId: allocation.landingId, offerId: allocation.offerId };
    if (!entryBindingValid(version, allocation, target)) return unavailable();
    const { landingId, offerId: selectedOfferId } = target;
    if (!landingId)
      return await prepareDeliveryOfferResponse(
        flags,
        env,
        input,
        version,
        input.root,
        selectedOfferId,
        "",
        macros,
        current,
        flags.observe,
        nowMs,
      );
    const reference = referenceFor(version, landingId);
    if (!reference) return unavailable();
    const landingResolved = await landingFor(env.DB, reference);
    if (!landingResolved) return unavailable();
    const { landing, gate } = landingResolved;
    const before = version.offerSelection === "before_click";
    // #perf 与主 302 同一把容量缓存：CTA 交付同样不该逐击付跨区 D1 往返。
    // cacheBase 传真实请求 origin —— Cache API 只接受本 zone 内 URL，否则 L1 静默失效。
    const actual = before
      ? await storage(() => resolveCapacityOfferCached(env, selectedOfferId, env.DB, input.audience, undefined, nowMs))
      : null;
    if (before && (!actual || !safeIndependentOfferUrl(actual.url, input.audience))) return unavailable();
    const issuedAt = Math.floor(nowMs / 1000);
    const payload: CtaDeliveryTokenPayload = {
      v: 2,
      mode: version.mode,
      purpose: "landing-cta",
      aud: input.audience,
      campaignId: version.campaignId,
      flowId: version.flowId,
      schemaRevision: version.schemaRevision,
      flowVersionId: version.flowVersionId,
      landingId,
      landingVersionId: reference.landingVersionId,
      rootClickId: input.root.clickId,
      nonce: crypto.randomUUID(),
      stage: version.offerSelection,
      ...(before ? { chosenOfferId: selectedOfferId } : {}),
      sourceId: input.root.sourceId || "",
      macros,
      privacy: flags.privacy,
      collectClicks: flags.collectClicks,
      issuedAt,
      expiresAt: issuedAt + CTA_TOKEN_MAX_TTL_SECONDS,
    };
    const entryToken = await ct3.sign(
      {
        ...input.root,
        campaignId: version.campaignId,
        flowId: version.flowId,
        landingId,
        offerId: actual?.offerId || "",
        issuedAt: new Date(nowMs).toISOString(),
        attributionLocked: true,
      },
      env.CLICK_TOKEN_SECRET,
    );
    let response: Response;
    let url: string | undefined;
    let responseKind: "html" | "http302" | "meta" | "js" = "html";
    let suppressObserve = false;
    if (landing.delivery.kind === "local") {
      const token = await signCtaDeliveryToken(payload, env.CLICK_TOKEN_SECRET);
      response = rewriteLandingCta(landing.delivery.html, `${input.audience}/cta/${token}`, actual);
    } else if (landing.delivery.kind === "preload") {
      const fetchedHtml = await fetchPreloadLandingHtml(landing.delivery.url, input.preloadFetch, {
        allowLoopback: true,
      });
      if (fetchedHtml === null) return unavailable();
      const token = await signCtaDeliveryToken(payload, env.CLICK_TOKEN_SECRET);
      const withBase = injectBaseHref(fetchedHtml, landing.delivery.url);
      response = rewriteLandingCta(withBase, `${input.audience}/cta/${token}`, actual);
    } else if (landing.delivery.kind === "action") {
      const { actionType, actionPayload } = landing.delivery;
      if (actionType === "show_404") {
        suppressObserve = true;
        response = new Response(JSON.stringify({ ok: false, status: 404 }), {
          status: 404,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" },
        });
      } else if (actionType === "do_nothing") {
        suppressObserve = true;
        response = new Response(null, { status: 200, headers: { "Cache-Control": "private, no-store" } });
      } else if (actionType === "show_html") {
        response = new Response(actionPayload ?? "", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" },
        });
      } else {
        // show_text 与其他未支持跳转的动作安全兜底为纯文本输出。
        response = new Response(actionPayload ?? "", {
          status: 200,
          headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" },
        });
      }
    } else {
      const token = await encryptExternalCtaToken(payload, env.CLICK_TOKEN_SECRET);
      url = buildLandingRedirectUrl(landing.delivery.url, token, input.audience, macros);
      const gateEnabled = isGateEnabled({
        landingId,
        gate_enabled: gate.gate_enabled,
        gate_mode: gate.gate_mode,
      });
      const handoff = gateEnabled
        ? await buildGateHandoffResponse(env, {
            sourceUrl: input.audience,
            targetUrl: url,
            landingId,
            campaignId: version.campaignId,
            clickId: input.root.clickId,
            ttlSec: gate.gate_ttl_seconds ?? undefined,
          })
        : null;
      if (handoff) {
        response = handoff;
        responseKind = response.status === 302 ? "http302" : "js";
      } else {
        let middlewareTemplate = "";
        if (landing.delivery.redirectType === "middleware") {
          // 仅 middleware 类型才按需读 runtimeSettings，保持普通点击零额外 KV 读。
          const rt = await loadRuntimeSettings(env).catch(() => null);
          middlewareTemplate = rt?.main?.redirectionMiddlewareUrl ?? "";
        }
        response = createLandingRedirectResponse(
          url,
          landing.delivery.redirectType,
          input.audience,
          token,
          "entry",
          middlewareTemplate,
        );
        responseKind =
          landing.delivery.redirectType === "302" ||
          (landing.delivery.redirectType === "middleware" && response.status === 302)
            ? "http302"
            : landing.delivery.redirectType === "js"
              ? "js"
              : "meta";
      }
    }
    if (!suppressObserve) {
      observeLanding(env, input, version, input.root, landingId, responseKind, flags.observe, nowMs);
    }
    return {
      ok: true,
      deliveryControls: {
        privacy: flags.privacy,
        observe: !suppressObserve && flags.observe,
        cookies: !suppressObserve && flags.bind,
      },
      response,
      landingId,
      selectedOfferId,
      actualOfferId: actual?.offerId || "",
      entryToken,
      ...(url ? { url } : {}),
      selectionStage: before ? "before" : "after",
    };
  } catch (error) {
    return failure(error);
  }
}

/** The route authenticates the exact internal/external capability before calling this executor. */
export async function prepareDeliveryContinuation(
  env: Env,
  input: DeliveryContinuationInput,
): Promise<DeliveryRuntimeResult> {
  try {
    const nowMs = input.nowMs ?? Date.now();
    if (!Number.isFinite(nowMs)) return unavailable();
    const p = input.capability;
    const macros = macrosChecked(p.macros);
    const version = await storage(() =>
      loadFlowDeliveryVersionCached(primary(env.DB), env.DOMAIN_CONFIG_CACHE, p.flowId, p.flowVersionId),
    );
    if (!version || !capabilityMatches(p, version, input.audience, nowMs)) return unavailable();
    const current = await loadCurrentFlowCached(env, version);
    const reference = referenceFor(version, p.landingId);
    if (!current || !reference || reference.landingVersionId !== p.landingVersionId) return unavailable();
    const landing = (await landingFor(env.DB, reference))?.landing ?? null;
    const expectedTransport =
      landing?.delivery.kind === "local" || landing?.delivery.kind === "preload" ? "internal" : "external";
    if (!landing || input.transport !== expectedTransport) return unavailable();
    const candidates = continuationOffers(version, p);
    const active = await eligible(
      env.DB,
      "offer",
      candidates.map((row) => row.offerId),
    );
    const offers = candidates.filter((row) => active.has(row.offerId));
    const rowSeed = seed(`${p.rootClickId}:offer`);
    const selected = weighted(offers, rowSeed);
    if (!selected) return unavailable();
    const before = p.stage === "before_click";
    const flags = controls(current, p);
    const choice: DeliveryTargetChoice = {
      flowVersionId: version.flowVersionId,
      stage: "cta",
      selectionStage: before ? "before" : "after",
      eligibleLandingIds: [p.landingId],
      eligibleOfferIds: before ? [selected.offerId] : uniqueIds(offers.map((row) => row.offerId)),
      proposedLandingId: p.landingId,
      proposedOfferId: selected.offerId,
      ...(version.mode === "paired"
        ? {
            pairedRows: offers.map((row) => ({ landingId: p.landingId, offerId: row.offerId, weight: row.weight })),
            rowSeed,
          }
        : {}),
    };
    const target =
      flags.bind && input.binding ? await input.binding(choice) : { landingId: p.landingId, offerId: selected.offerId };
    if (target.landingId !== p.landingId || !choice.eligibleOfferIds.includes(target.offerId)) return unavailable();
    return await prepareDeliveryOfferResponse(
      flags,
      env,
      input,
      version,
      {
        clickId: p.rootClickId,
        campaignId: p.campaignId,
        flowId: p.flowId,
        landingId: p.landingId,
        offerId: "",
        sourceId: p.sourceId,
        variant: "",
        issuedAt: new Date(nowMs).toISOString(),
      },
      target.offerId,
      p.landingId,
      macros,
      current,
      flags.observe,
      nowMs,
    );
  } catch (error) {
    return failure(error);
  }
}

/** Double-meta's second hop only verifies its fixed Landing destination; it never allocates or records. */
export async function prepareLandingBridge(env: Env, input: LandingBridgeInput): Promise<LandingBridgeResult> {
  try {
    const nowMs = input.nowMs ?? Date.now();
    if (!Number.isFinite(nowMs)) return unavailable();
    const p = input.capability;
    const authenticated = await decryptExternalCtaToken(
      input.externalToken,
      env.CLICK_TOKEN_SECRET,
      env.CLICK_TOKEN_SECRET_PREVIOUS,
      { audience: input.audience, now: Math.floor(nowMs / 1000) },
    );
    if (
      !authenticated ||
      Object.keys(authenticated).some(
        (key) =>
          JSON.stringify(authenticated[key as keyof CtaDeliveryTokenPayload]) !==
          JSON.stringify(p[key as keyof CtaDeliveryTokenPayload]),
      )
    )
      return unavailable();
    const version = await storage(() =>
      loadFlowDeliveryVersionCached(primary(env.DB), env.DOMAIN_CONFIG_CACHE, p.flowId, p.flowVersionId),
    );
    if (!version || !capabilityMatches(p, version, input.audience, nowMs) || !continuationOffers(version, p).length)
      return unavailable();
    if (!(await loadCurrentFlowCached(env, version))) return unavailable();
    const reference = referenceFor(version, p.landingId);
    if (!reference || reference.landingVersionId !== p.landingVersionId) return unavailable();
    const landing = (await landingFor(env.DB, reference))?.landing ?? null;
    if (!landing || landing.delivery.kind !== "redirect" || landing.delivery.redirectType !== "double_meta")
      return unavailable();
    const url = buildLandingRedirectUrl(
      landing.delivery.url,
      input.externalToken,
      input.audience,
      macrosChecked(p.macros),
    );
    return {
      ok: true,
      url,
      response: createLandingRedirectResponse(url, "double_meta", input.audience, input.externalToken, "bridge"),
    };
  } catch (error) {
    return failure(error);
  }
}
