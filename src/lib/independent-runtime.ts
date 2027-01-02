import type { Ct3TokenPayload, Env } from "../types";
import type { FlowRuntimeVersion, LandingRuntimeVersion } from "./runtime-versions";
import { loadFlowRuntimeVersionCached, loadLandingRuntimeVersionCached } from "./runtime-version-cache";
import { signCtaToken, type CtaTokenPayload } from "./cta-token";
import { loadRuntimeSettings, type RuntimeSettings } from "./runtime-settings";
import { createCt3 } from "./ct3";
import { buildOfferRedirectUrl } from "./click-url";
import { createOfferResponseAsync } from "./click-response";
import { resolveCapacityOfferCached } from "./offer-capacity-cache";
import { rewriteLandingCta } from "./landing-cta";
import { applyDomainLegalMacros } from "./legal-pages";
import type { ProgressionEvent } from "../../shared/progression-contract";
import { emitRuntimeProgressionEvent, primary, unavailable, validateDeliveryMacros } from "./landing-delivery/helpers";
import { campaignSignedOutboundParams } from "./runtime-outbound";
import { networkOfferOutboundParams } from "./network-offer-parameters";
import type { CampaignConfig } from "./campaign-config";
import { safeIndependentOfferUrl as safeOfferUrl } from "./independent-offer-url";
import type { VisitorPairedRow } from "./visitor-binding";
import { pickWeightedItem } from "./click-flow-select";
import { prepareStmt, queryOne } from "../infra/db";
import { emitOutboundSubId, type DeferTask } from "./outbound-subid";
import {
  loadIndependentCurrentFlowCached,
  loadIndependentEligibleIdsCached,
  type IndependentCurrentFlow,
} from "./independent-runtime-cache";
import { readCacheJson, writeCacheJson } from "./livecfg-cache-store";
import { TieredCache } from "./tiered-cache";

const IMMUTABLE_VERSION_TTL_SECONDS = 30 * 86_400;
const SETTINGS_L0_TTL_MS = 5 * 60 * 1000;
const SETTINGS_L1_TTL_SEC = 3600;
const runtimeSettingsL0 = new TieredCache<string, RuntimeSettings>({ ttlMs: SETTINGS_L0_TTL_MS, maxEntries: 16 });

function isRuntimeSettingsLike(value: unknown): value is RuntimeSettings {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as { main?: { attributionWindowMinutes?: unknown } }).main?.attributionWindowMinutes === "number"
  );
}

/** Hot-path cached runtime settings for CTA redirects (L0 5m -> L1 Cache API 1h -> KV), zero KV on warm/L1 hits. */
async function loadCtaRuntimeSettings(env: Env, cacheBase: string, defer: DeferTask): Promise<RuntimeSettings> {
  const kv = env.DOMAIN_CONFIG_CACHE;
  if (!kv || typeof kv.get !== "function") return loadRuntimeSettings(env);
  const envKey = env.ENVIRONMENT || "production";
  const l1Url = `${cacheBase.replace(/\/$/, "")}/__livecfg/v1/runtime-settings/${encodeURIComponent(envKey)}`;
  return runtimeSettingsL0.get(envKey, async () => {
    const l1 = await readCacheJson(l1Url, isRuntimeSettingsLike);
    if (l1) return l1;
    const fresh = await loadRuntimeSettings(env);
    defer(writeCacheJson(l1Url, fresh, SETTINGS_L1_TTL_SEC).catch(() => {}));
    return fresh;
  });
}

export type IndependentDimensions = Pick<ProgressionEvent, "country" | "device" | "os" | "browser">;
export interface IndependentTargetChoice {
  flowVersionId: string;
  stage: "entry" | "cta";
  selectionStage: "before" | "after";
  eligibleLandingIds: readonly string[];
  eligibleOfferIds: readonly string[];
  proposedLandingId: string;
  proposedOfferId: string;
  pairedRows?: readonly VisitorPairedRow[];
  rowSeed?: number;
}
export type IndependentTargetBinding = (
  choice: IndependentTargetChoice,
) => Promise<{ landingId: string; offerId: string }>;
export interface IndependentBundleParts {
  flowId: string;
  currentFlow: IndependentCurrentFlow;
  eligibleLandingIds: string[];
  eligibleOfferIds: string[];
  landing?: LandingRuntimeVersion;
}
export interface IndependentEntryPreloaded {
  meta?: {
    currentFlow: IndependentCurrentFlow;
    eligibleLandingIds: string[];
    eligibleOfferIds: string[];
  };
  landings?: Record<string, LandingRuntimeVersion>;
}
interface EventContext {
  audience: string;
  dimensions: IndependentDimensions;
  /** Trusted producer authority supplied by the caller; null never means zero observations. */
  captureGeneration: string | null;
  nowMs?: number;
  binding?: IndependentTargetBinding;
  /** Off-response scheduling for best-effort writes (attribution persistence). */
  defer?: DeferTask;
  /** #530 ordinal11：dry-run（Simulate traffic）传播——守卫 DO 归因与 progression 观察。 */
  dryRun?: boolean;
}
export interface IndependentEntryInput extends EventContext {
  version: FlowRuntimeVersion;
  root: Ct3TokenPayload;
  macros: CtaTokenPayload["macros"];
  privacy: boolean;
  collectClicks: boolean;
  preloaded?: IndependentEntryPreloaded;
  onBundleParts?: (parts: IndependentBundleParts) => void;
}
export interface IndependentContinuationInput extends EventContext {
  capability: CtaTokenPayload;
}
export type IndependentRuntimeResult =
  | {
      ok: true;
      response: Response;
      landingId: string;
      selectedOfferId: string;
      actualOfferId: string;
      entryToken: string;
      url?: string;
      selectionStage: "before" | "after";
    }
  | { ok: false; reason: "unavailable" | "storage_unavailable" };
export class RuntimeStorageError extends Error {}
async function storageRead<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch {
    throw new RuntimeStorageError("Independent routing storage unavailable");
  }
}
const ct3 = createCt3();
type CurrentFlow = IndependentCurrentFlow;
export type RuntimeOfferVersion = Pick<
  FlowRuntimeVersion,
  "campaignId" | "flowId" | "schemaRevision" | "offerSelection"
>;

/**
 * Current authority for one (Flow, Campaign) pair. Membership comes from the association rule, not
 * from `flows.campaign_id` — that column is a derived mirror naming one arbitrary association, so
 * a shared Flow would look inactive in every other Campaign it is attached to.
 */
async function currentFlow(db: D1Database, version: FlowRuntimeVersion): Promise<CurrentFlow | null> {
  return storageRead(() =>
    queryOne<CurrentFlow>(
      primary(db),
      `SELECT COALESCE(cf.collect_clicks,f.collect_clicks) AS collect_clicks,
          c.parameters,c.use_title_as_keyword
    FROM flows f
    JOIN campaigns c ON c.id=?
    LEFT JOIN campaign_flows cf ON cf.flow_id=f.id AND cf.campaign_id=c.id
    WHERE f.id=? AND c.state='active' AND c.archived_at IS NULL AND f.archived_at IS NULL
    AND f.landing_offer_mode='independent'
    AND (CASE WHEN cf.campaign_id IS NULL THEN f.state
      WHEN f.state='active' AND cf.state='active' THEN 'active' ELSE 'inactive' END)='active'
    AND (cf.flow_id IS NOT NULL OR (f.campaign_id=c.id
      AND NOT EXISTS (SELECT 1 FROM campaign_flows any_cf WHERE any_cf.flow_id=f.id)))`,
      [version.campaignId, version.flowId],
    ),
  );
}

async function eligibleIds(db: D1Database, kind: "landing" | "offer", ids: readonly string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const marks = ids.map(() => "?").join(",");
  const sql =
    kind === "landing"
      ? `SELECT id FROM landings WHERE id IN (${marks}) AND archived_at IS NULL AND state='active' AND type='local'`
      : `SELECT id FROM offers WHERE id IN (${marks}) AND archived_at IS NULL AND status='active'`;
  const result = await storageRead(() => prepareStmt(primary(db), sql, ids).all<{ id: number | string }>());
  if (!result.success || !Array.isArray(result.results))
    throw new RuntimeStorageError("Runtime eligibility unavailable");
  return new Set(result.results.map((row) => String(row.id)));
}

function checkedMacros(input: CtaTokenPayload["macros"]): Record<string, string> {
  return validateDeliveryMacros(input, "Invalid runtime macros");
}

function outbound(
  current: CurrentFlow,
  version: RuntimeOfferVersion,
  token: string,
  macros: Record<string, string>,
): Record<string, string> {
  let parameters: CampaignConfig["parameters"] = [];
  if (current.parameters) {
    if (current.parameters.length > 20000) throw new Error("Invalid runtime parameters");
    const rows: unknown = JSON.parse(current.parameters);
    if (
      !Array.isArray(rows) ||
      rows.length > 50 ||
      rows.some(
        (row) =>
          !row ||
          typeof row !== "object" ||
          typeof row.name !== "string" ||
          row.name.length > 100 ||
          typeof row.value !== "string" ||
          row.value.length > 2048,
      )
    )
      throw new Error("Invalid runtime parameters");
    parameters = rows.map((row) => ({ name: row.name, value: row.value }));
  }
  const campaign: CampaignConfig = {
    campaignId: version.campaignId,
    state: "active",
    defaultSourceId: "",
    listMode: "blacklist",
    blacklist: [],
    whitelist: [],
    blockRedirect: "",
    parameters,
    useTitleAsKeyword: current.use_title_as_keyword === 1,
  };
  return { ...macros, ...campaignSignedOutboundParams(campaign, token, macros) };
}

function observe(
  env: Env,
  context: EventContext,
  version: RuntimeOfferVersion,
  rootClickId: string,
  sourceId: string,
  landingId: string,
  actualOfferId: string,
  responseKind: ProgressionEvent["responseKind"],
  enabled: boolean,
  nowMs: number,
): void {
  emitRuntimeProgressionEvent(env, {
    dryRun: context.dryRun,
    enabled,
    captureGeneration: context.captureGeneration,
    clickId: rootClickId,
    campaignId: version.campaignId,
    flowId: version.flowId,
    schemaRevision: version.schemaRevision,
    offerSelection: version.offerSelection,
    sourceId,
    landingId,
    actualOfferId,
    responseKind,
    dimensions: context.dimensions,
    nowMs,
  });
}

export async function prepareRuntimeOfferResponse(
  env: Env,
  context: EventContext,
  version: RuntimeOfferVersion,
  root: Ct3TokenPayload,
  selectedOfferId: string,
  landingId: string,
  macros: Record<string, string>,
  current: CurrentFlow,
  enabled: boolean,
  nowMs: number,
): Promise<IndependentRuntimeResult> {
  // HTTP callers pass executionCtx.waitUntil. Direct library/test callers have no isolate to keep
  // alive, so the best-effort write simply continues on its own.
  const defer: DeferTask = context.defer ?? ((task) => void task);
  // #perf 与主 302 路径同一把容量缓存（透传 defer 确保回填 L1 Cache API），并与 runtimeSettings 并行读。
  const [actual, rt] = await Promise.all([
    storageRead(() =>
      resolveCapacityOfferCached(env, selectedOfferId, env.DB, context.audience, undefined, nowMs, defer),
    ),
    loadCtaRuntimeSettings(env, context.audience, defer),
  ]);
  if (!actual || !safeOfferUrl(actual.url, context.audience)) return unavailable();
  const entryToken = await ct3.sign(
    {
      ...root,
      campaignId: version.campaignId,
      flowId: version.flowId,
      offerId: actual.offerId,
      landingId,
      issuedAt: new Date(nowMs).toISOString(),
      attributionLocked: true,
    },
    env.CLICK_TOKEN_SECRET,
  );
  // 出站 subid 只承载短点击引用并落归因；entryToken 仍用于 Click API info.token 与 reportDecision。
  const outboundSubId = await emitOutboundSubId(
    env,
    {
      clickId: root.clickId,
      campaignId: version.campaignId,
      offerId: actual.offerId,
      flowId: version.flowId,
      landingId,
      sourceId: root.sourceId || "",
    },
    entryToken,
    defer,
    context.dryRun ?? false,
    rt.main.attributionWindowMinutes * 60_000,
  );
  const url = buildOfferRedirectUrl(
    actual.url,
    outboundSubId,
    "subid",
    outbound(current, version, outboundSubId, macros),
    networkOfferOutboundParams(actual.networkOfferParameters, outboundSubId, {
      ...macros,
      offer_id: actual.offerId,
      campaign_id: version.campaignId,
      flow_id: version.flowId,
      landing_id: landingId,
      title: macros.keyword,
    }),
  );
  const response = await createOfferResponseAsync(url, actual.redirectType);
  if (response.status === 404) return unavailable();
  observe(
    env,
    context,
    version,
    root.clickId,
    root.sourceId || "",
    landingId,
    actual.offerId,
    actual.redirectType === "301" ? "http301" : actual.redirectType === "302" ? "http302" : actual.redirectType,
    enabled,
    nowMs,
  );
  return {
    ok: true,
    response,
    landingId,
    selectedOfferId,
    actualOfferId: actual.offerId,
    entryToken,
    url,
    selectionStage: version.offerSelection === "before_click" ? "before" : "after",
  };
}

/** Pools and HTML come only from published immutable versions. No version writes occur on the click path. */
export async function prepareIndependentEntry(
  env: Env,
  input: IndependentEntryInput,
): Promise<IndependentRuntimeResult> {
  try {
    const nowMs = input.nowMs ?? Date.now();
    if (!Number.isFinite(nowMs)) return unavailable();
    const macros = checkedMacros(input.macros);
    const preMeta = input.preloaded?.meta;
    const preLandings = input.preloaded?.landings;
    const version = preMeta
      ? input.version
      : await storageRead(() =>
          loadFlowRuntimeVersionCached(
            env.DB,
            env.DOMAIN_CONFIG_CACHE,
            input.version.flowId,
            input.version.flowVersionId,
            IMMUTABLE_VERSION_TTL_SECONDS,
            input.defer,
            input.audience,
            env,
          ),
        );
    if (
      !version ||
      input.root.campaignId !== version.campaignId ||
      (input.root.flowId && input.root.flowId !== version.flowId)
    )
      return unavailable();
    const selectionStage = version.offerSelection === "before_click" ? "before" : "after";
    const needsOffer = selectionStage === "before" || version.landingPool.length === 0;
    const weightedLandings = version.landingPool.filter((row) => row.weight > 0);
    const singleLanding = weightedLandings.length === 1 ? weightedLandings[0] : null;
    const preSingleLanding = singleLanding ? (preLandings?.[singleLanding.landingVersionId] ?? null) : null;
    const [current, landingIds, offerIds, prefetchedLanding] = await Promise.all([
      preMeta
        ? Promise.resolve(preMeta.currentFlow)
        : loadIndependentCurrentFlowCached(env, version, () => currentFlow(env.DB, version), input.defer, input.audience),
      preMeta
        ? Promise.resolve(new Set(preMeta.eligibleLandingIds))
        : loadIndependentEligibleIdsCached(
            env,
            "landing",
            version.landingPool.map((row) => row.landingId),
            (ids) => eligibleIds(env.DB, "landing", ids),
            input.defer,
            input.audience,
          ),
      needsOffer
        ? preMeta
          ? Promise.resolve(new Set(preMeta.eligibleOfferIds))
          : loadIndependentEligibleIdsCached(
              env,
              "offer",
              version.offerPool.map((row) => row.offerId),
              (ids) => eligibleIds(env.DB, "offer", ids),
              input.defer,
              input.audience,
            )
        : Promise.resolve(new Set<string>()),
      preSingleLanding
        ? Promise.resolve(preSingleLanding)
        : singleLanding
          ? storageRead(() =>
              loadLandingRuntimeVersionCached(
                env.DB,
                env.LANDING_PAGE_CACHE,
                singleLanding.landingId,
                singleLanding.landingVersionId,
                IMMUTABLE_VERSION_TTL_SECONDS,
                input.defer,
                input.audience,
                env,
              ),
            )
          : Promise.resolve(null),
    ]);
    if (!current) return unavailable();
    const landings = version.landingPool.filter((row) => landingIds.has(row.landingId) && row.weight > 0);
    const offers = version.offerPool.filter((row) => offerIds.has(row.offerId) && row.weight > 0);
    let landingId =
      pickWeightedItem(landings, (row) => row.landingId, `${input.root.clickId}:landing`)?.landingId || "";
    let selectedOfferId = needsOffer
      ? pickWeightedItem(offers, (row) => row.offerId, `${input.root.clickId}:offer`)?.offerId || ""
      : "";
    if ((version.landingPool.length && !landingId) || (needsOffer && !selectedOfferId)) return unavailable();
    if (input.binding) {
      const choice = await input.binding({
        flowVersionId: version.flowVersionId,
        stage: "entry",
        selectionStage,
        eligibleLandingIds: landings.map((row) => row.landingId),
        eligibleOfferIds: offers.map((row) => row.offerId),
        proposedLandingId: landingId,
        proposedOfferId: selectedOfferId,
      });
      if (
        (version.landingPool.length
          ? !landings.some((row) => row.landingId === choice.landingId)
          : choice.landingId !== "") ||
        (needsOffer ? !offers.some((row) => row.offerId === choice.offerId) : choice.offerId !== "")
      )
        return unavailable();
      landingId = choice.landingId;
      selectedOfferId = choice.offerId;
    }
    const enabled = input.privacy && input.collectClicks && current.collect_clicks !== 0;
    if (!landingId)
      return await prepareRuntimeOfferResponse(
        env,
        input,
        version,
        input.root,
        selectedOfferId,
        "",
        macros,
        current,
        enabled,
        nowMs,
      );
    const reference = version.landingPool.find((row) => row.landingId === landingId)!;
    const preRefLanding = preLandings?.[reference.landingVersionId] ?? null;
    const landing =
      preRefLanding ??
      (singleLanding &&
      singleLanding.landingId === landingId &&
      singleLanding.landingVersionId === reference.landingVersionId
        ? prefetchedLanding
        : await storageRead(() =>
            loadLandingRuntimeVersionCached(
              env.DB,
              env.LANDING_PAGE_CACHE,
              landingId,
              reference.landingVersionId,
              IMMUTABLE_VERSION_TTL_SECONDS,
              input.defer,
              input.audience,
              env,
            ),
          ));
    if (!landing) return unavailable();
    input.onBundleParts?.({
      flowId: version.flowId,
      currentFlow: current,
      eligibleLandingIds: [...landingIds],
      eligibleOfferIds: [...offerIds],
      landing,
    });
    const actual =
      selectionStage === "before"
        ? await storageRead(() =>
            resolveCapacityOfferCached(env, selectedOfferId, env.DB, input.audience, undefined, nowMs, input.defer),
          )
        : null;
    if (selectionStage === "before" && (!actual || !safeOfferUrl(actual.url, input.audience))) return unavailable();
    const issuedAt = Math.floor(nowMs / 1000);
    const token = await signCtaToken(
      {
        v: 1,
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
        ...(selectionStage === "before" ? { chosenOfferId: selectedOfferId } : {}),
        sourceId: input.root.sourceId || "",
        macros,
        privacy: input.privacy,
        collectClicks: input.collectClicks,
        issuedAt,
        expiresAt: issuedAt + 86400,
      },
      env.CLICK_TOKEN_SECRET,
    );
    const entryToken = await ct3.sign(
      {
        ...input.root,
        campaignId: version.campaignId,
        flowId: version.flowId,
        offerId: actual?.offerId || "",
        landingId,
        issuedAt: new Date(nowMs).toISOString(),
        attributionLocked: true,
      },
      env.CLICK_TOKEN_SECRET,
    );
    const host = new URL(input.audience).hostname;
    const response = rewriteLandingCta(
      applyDomainLegalMacros(landing.html, host),
      `${input.audience}/cta/${token}`,
      actual,
    );
    observe(env, input, version, input.root.clickId, input.root.sourceId || "", landingId, "", "html", enabled, nowMs);
    return {
      ok: true,
      response,
      landingId,
      selectedOfferId,
      actualOfferId: actual?.offerId || "",
      entryToken,
      selectionStage,
    };
  } catch (error) {
    return error instanceof RuntimeStorageError ? { ok: false, reason: "storage_unavailable" } : unavailable();
  }
}

/** The caller authenticates the capability. Every current-state check still fails closed. */
export async function prepareIndependentContinuation(
  env: Env,
  input: IndependentContinuationInput,
): Promise<IndependentRuntimeResult> {
  try {
    const p = input.capability;
    const macros = checkedMacros(p.macros);
    const nowMs = input.nowMs ?? Date.now();
    const now = Math.floor(nowMs / 1000);
    if (
      !Number.isFinite(nowMs) ||
      p.aud !== input.audience ||
      p.expiresAt <= now ||
      p.issuedAt > now + 300 ||
      !["before_click", "after_click"].includes(p.stage)
    )
      return unavailable();
    const version = await storageRead(() =>
      loadFlowRuntimeVersionCached(
        env.DB,
        env.DOMAIN_CONFIG_CACHE,
        p.flowId,
        p.flowVersionId,
        IMMUTABLE_VERSION_TTL_SECONDS,
        input.defer,
        input.audience,
        env,
      ),
    );
    if (
      !version ||
      version.campaignId !== p.campaignId ||
      version.schemaRevision !== p.schemaRevision ||
      version.offerSelection !== p.stage
    )
      return unavailable();
    const reference = version.landingPool.find(
      (row) => row.landingId === p.landingId && row.landingVersionId === p.landingVersionId && row.weight > 0,
    );
    if (!reference) return unavailable();
    const [current, eligibleLandings, landingVersion, eligible] = await Promise.all([
      loadIndependentCurrentFlowCached(env, version, () => currentFlow(env.DB, version), input.defer, input.audience),
      loadIndependentEligibleIdsCached(
        env,
        "landing",
        [p.landingId],
        (ids) => eligibleIds(env.DB, "landing", ids),
        input.defer,
        input.audience,
      ),
      storageRead(() =>
        loadLandingRuntimeVersionCached(
          env.DB,
          env.LANDING_PAGE_CACHE,
          p.landingId,
          p.landingVersionId,
          IMMUTABLE_VERSION_TTL_SECONDS,
          input.defer,
          input.audience,
          env,
        ),
      ),
      loadIndependentEligibleIdsCached(
        env,
        "offer",
        version.offerPool.map((row) => row.offerId),
        (ids) => eligibleIds(env.DB, "offer", ids),
        input.defer,
        input.audience,
      ),
    ]);
    if (!current || !eligibleLandings.has(p.landingId) || !landingVersion) return unavailable();
    const offers = version.offerPool.filter((row) => row.weight > 0 && eligible.has(row.offerId));
    const before = p.stage === "before_click";
    let selectedOfferId = before
      ? p.chosenOfferId || ""
      : pickWeightedItem(offers, (row) => row.offerId, `${p.rootClickId}:offer`)?.offerId || "";
    if (
      !selectedOfferId ||
      !offers.some((row) => row.offerId === selectedOfferId) ||
      (!before && p.chosenOfferId !== undefined)
    )
      return unavailable();
    if (input.binding) {
      const choice = await input.binding({
        flowVersionId: version.flowVersionId,
        stage: "cta",
        selectionStage: before ? "before" : "after",
        eligibleLandingIds: [p.landingId],
        eligibleOfferIds: before ? [selectedOfferId] : offers.map((row) => row.offerId),
        proposedLandingId: p.landingId,
        proposedOfferId: selectedOfferId,
      });
      if (
        choice.landingId !== p.landingId ||
        (before ? choice.offerId !== selectedOfferId : !offers.some((row) => row.offerId === choice.offerId))
      )
        return unavailable();
      selectedOfferId = choice.offerId;
    }
    return await prepareRuntimeOfferResponse(
      env,
      input,
      version,
      {
        clickId: p.rootClickId,
        campaignId: p.campaignId,
        flowId: p.flowId,
        offerId: "",
        landingId: p.landingId,
        variant: "",
        sourceId: p.sourceId,
        issuedAt: new Date(nowMs).toISOString(),
      },
      selectedOfferId,
      p.landingId,
      macros,
      current,
      p.privacy && p.collectClicks && current.collect_clicks !== 0,
      nowMs,
    );
  } catch (error) {
    return error instanceof RuntimeStorageError ? { ok: false, reason: "storage_unavailable" } : unavailable();
  }
}
