import {
  extractClickRequestContextWithPrivacy,
  resolveIpHashSecret,
  type ClickRequestContext,
} from "../lib/click-request-context";
import { buildClickContext, captureClickContext } from "../lib/click-context-store";
import { emitOutboundSubId, type DeferTask } from "../lib/outbound-subid";
// Public Campaign IDs resolve from D1; legacy signed entries keep their existing validation.
// Both enter the same Flow, uniqueness, delivery and signed attribution path.
import { Hono, type Context } from "hono";
import type { Env, Ct3TokenPayload } from "../types";
import { createCt3 } from "../lib/ct3";
import {
  readLandingHtmlCached,
  liveConfigCacheTtlSeconds,
  readLiveClickConfigCached,
  type LandingHtmlValue,
  type LiveConfig,
  type LiveConfigCacheSource,
  type ObserveConfigCache,
} from "../lib/live-config-cache";
import { createD1RoutingConfigAdapter } from "../lib/routing-config-port";
import { hotPathSession, hotPathReadMode } from "../lib/hot-path-session";
import { buildOfferRedirectUrl } from "../lib/click-url";
import { createOfferResponseAsync } from "../lib/click-response";
import { campaignOutboundParams, decimalClickCost } from "../lib/runtime-outbound";
import {
  botEvidenceSettingsFrom,
  enrichClickRowWithIpReputation,
  flowMatches,
  resolveClickCost,
  resolvePrivacyCollectionAllowed,
} from "../lib/click-route-helpers";
export { flowMatches, resolveClickCost, resolvePrivacyCollectionAllowed };
import { networkOfferOutboundParams } from "../lib/network-offer-parameters";
import { capacityCacheEnabled, resolveCapacityOfferCached, type CapacitySource } from "../lib/offer-capacity-cache";
import {
  botIpdbSyncBudgetMs,
  clickStateModeOverride,
  flowCapExhaustedMemoMs,
  shouldCaptureRawClickContext,
} from "../lib/env-tuning";
import { classifyCampaignClickTier } from "../lib/click-state-tier";
import { isClickKernelShadowEnabled, runClickKernelShadowCompare } from "../lib/click-kernel-shadow";
import {
  createFlagshipProvider,
  resolveBundleEpochFromConfigReads,
  trySelectFlowWithClickKernelFromKv,
} from "../lib/click-kernel-canary";
import { resolveIpAsnLists } from "../lib/flagship-ip-lists";
import { preloadRuntimeTunables, getRuntimeTunablesDebug } from "../lib/runtime-tunables";
import { rewriteLandingCta } from "../lib/landing-cta";
import { loadFlowRuntimeVersion } from "../lib/runtime-versions";
import { loadFlowDeliveryVersionCached, loadFlowRuntimeVersionCached } from "../lib/runtime-version-cache";
import { loadFlowDeliveryVersion } from "../lib/runtime-delivery-versions";
import {
  prepareIndependentEntry,
  type IndependentDimensions,
  type IndependentRuntimeResult,
} from "../lib/independent-runtime";
import {
  loadDeliverySideEffectControlsCached,
  prepareDeliveryEntry,
  type DeliveryRuntimeResult,
  type DeliverySideEffectControls,
} from "../lib/landing-delivery-runtime";
import { readTrustedCapture } from "../lib/progression-capture";
import { independentVisitorBinding } from "../lib/independent-visitor-binding";
import { pairedRows, pairedVisitorBinding, pickPairedRow } from "../lib/paired-visitor-binding";
import { loadEligiblePairedRows } from "../lib/paired-candidate-eligibility";
import { followCampaignTransfers, type CampaignTransferDecision } from "../lib/campaign-transfer";
import { writeClickDataPoint, type ClickAnalyticsRow } from "../lib/ae";
import {
  clickPhaseSegments,
  collectClickMark,
  collectClickSpan,
  d7ZeroSignal,
  formatClickServerTiming,
  getClickSpans,
  timedClickPhase as timed,
  type ClickPhaseSegments,
  type D7ZeroCtx,
} from "../lib/click-telemetry";
import { batchInsertAdminLogs } from "../lib/admin-logs";
import { extractDimensions, isLikelyBot } from "../lib/dimensions";
import { normalizeSourceId, type CampaignConfig } from "../lib/campaign-config";
import { type FlowConfig } from "../lib/flow-config";
import {
  computeVisitorCode,
  flowUsesUniquenessFilter,
  hash32,
  pickRandom,
  pickWeighted,
  visitorShardName,
} from "../lib/click-flow-select";
import { parseFlowBotUaPatterns, matchesFlowBotUa } from "../lib/flow-bot-ua";

import { globalShardName } from "../lib/uniqueness";
import {
  evaluateUniquenessCookie,
  mergeUniquenessState,
  readUniquenessCookie,
  signUniquenessCookieHeader,
  type UniquenessCookieState,
} from "../lib/uniqueness-cookie";
import { buildClickVisitorHistorySetCookie, readClickVisitorHistory } from "../lib/click-visitor-history";
import type { FlowRecentVisits } from "../lib/flow-filter-runtime";
import { resolveFlowTarget } from "../../shared/flow-schema";
import {
  bindingTtlSeconds,
  visitorIdentity,
  visitorCookie,
  type VisitorBindingRequest,
  type VisitorBindingResult,
  type VisitorBundleStub,
} from "../lib/visitor-binding";
import type { FlowCapBatchRequest, FlowCapReleaseRequest, FlowCapResult } from "../durable/UniqueShard";
import { matchBlockingRule, safeBlockRedirect } from "../lib/list-rules";
import { INBOUND_PARAMETER_KEYS, parseFlowFilters } from "../../shared/flow-filters";
import { newUnifiedClickId } from "../../shared/click-id";
import { stableNetworkSignals } from "../lib/click-id-signals";
import { normalizeClickInput, type NormalizedClickInput } from "../lib/click-input";
import { requestFilterValues } from "../lib/request-filter-values";
import { fetchFlowClickCounts, ZERO_FLOW_CLICKS, type FlowClickCountMap } from "../lib/flow-click-counts";
import { emitFlowCapUnavailablePoint } from "../lib/flow-cap-telemetry";
import {
  flowRuntimeUnavailable,
  loadCampaignConfig,
  loadCampaignFlows,
  loadOffer,
  matchesNormalizedFlow,
  type OfferRecord,
} from "../lib/click-legacy-snapshots";
import { loadSourceInboundAliases } from "../lib/source-config";
import { isConfiguredBot, loadRuntimeSettings } from "../lib/runtime-settings";
import { enforceBotDecision, evaluateBotEvidence, type BotEvidenceSource } from "../lib/bot-evidence";
import { ipReputationContext } from "../lib/ip-reputation";
import {
  classifyClickIp,
  lookupMobileCarrier,
  prefetchIpReputation,
  type IpdbOutcome,
  type IpdbPart,
  type IpdbSource,
  type ObserveIpdbRead,
} from "../lib/ip-reputation-lookup";
import { DEFAULT_IP_REPUTATION_SETTINGS, type IpReputation } from "../../shared/ip-reputation";
import {
  ipdbFlatReadEnabled,
  loadFlatIpSnapshot,
  type FlatSnapshotExports,
  type FlatSnapshotLoadResult,
} from "../lib/ipdb-flat-cache";
import { tlsLiteV1 } from "../lib/tls-lite";
import type { BotSettings } from "../lib/settings";
// Workers 运行时内建全局 performance（web 标准），无需 node:perf_hooks。

const ct3 = createCt3();

/** Landing HTML 读取迁移至 live-config-cache（缓存 miss 回源 + 热点击命中零 D1）。 */

/**
 * #753 子系统 B / B1：flow 是否消费 uniqueness 判定（filters 含 `uniqueness` 行）。
 * 无 flow 消费 uniqueness 且无 bindVisitors / 同步 onDecision 消费者时，本地 UNIQUE_DO 的
 * isUnique/isUniqueBatch 不再需要阻塞 302 主路径，可整体异步化（对齐 #736 GLOBAL_UNIQUE）。
 */

/** FNV-1a 32 位：用 clickId 作稳定种子做加权抽签（无状态、可复现、无需 DO）。 */

/** 加权轮换：position 升序稳定排序后按权重抽签；total=0（全 0 权重）时返回 null。 */

/** #103：等权随机（flow_rotation=random）——忽略 weight，hash 抽签均匀落组内任一 active flow。 */

// 简单 UA 粗判 bot（M2 留空/轻量；M3 可由参数映射强化）。
export {
  clickPhaseSegments,
  collectClickMark,
  collectClickSpan,
  d7ZeroSignal,
  type ClickPhaseSegments,
  type D7ZeroCtx,
};

export const click = new Hono<{ Bindings: Env }>();

// #perf：把点击热路径的分阶段耗时写进 Server-Timing 响应头，生产可直接用 curl 观测，无需开日志。
click.use("*", async (c, next) => {
  await next();
  const value = formatClickServerTiming(c);
  if (!value) return;
  try {
    c.res.headers.append("Server-Timing", value);
  } catch {
    /* 响应头不可变时（例如资产响应）放弃附加，不影响业务响应。 */
  }
});

export interface ClickDecisionInfo {
  campaignId: string;
  flowId: string;
  landingId: string;
  offerId: string;
  clickId: string;
  token: string | null;
  unique: boolean | null;
  // #347 Phase 2：其余两层唯一性（boolean 判定值 / null=该层不可用或未判定，绝不复制 campaign 值冒充）。
  streamUnique: boolean | null;
  globalUnique: boolean | null;
  isBot: boolean;
  cookiesTtlSeconds: number | null;
  type: "redirect" | "landing" | "action" | "do_nothing";
  url?: string;
}

export interface ClickExecutionRequest {
  url: URL;
  headers: Headers;
  cf?: Record<string, unknown>;
  ip?: string;
}

export interface ClickExecutionOptions {
  input?: ClickExecutionRequest;
  onDecision?: (decision: ClickDecisionInfo) => void;
  /** Public Campaign IDs resolve their default target on each live routing read. */
  publicCampaignEntry?: boolean;
  /**
   * 管理端 Simulate traffic：只跑决策链，不写 AE、不占唯一性/Flow 名额、不落点击上下文。
   * 分类与路由结果通过 onDecision/onReputation 回传。
   */
  dryRun?: boolean;
  onReputation?: (reputation: IpReputation) => void;
}

click.get("/:token", async (c) => {
  const token = c.req.param("token");
  const env = c.env;
  // 旗舰运行时调参预热（免重部署调 TTL 等参数）：memo 未过期时 0 开销，过期则后台求值（不阻塞 302）。
  preloadRuntimeTunables(env.FLAGS, {
    flagKey: env.RUNTIME_TUNABLES_FLAG_KEY,
    defer: (task) => {
      try {
        c.executionCtx?.waitUntil(task);
      } catch {
        /* 测试环境无 executionCtx：保持 fire-and-forget。 */
      }
    },
  });
  // 生效 TTL 观测通道：Dashboard 改 runtime-tunables 后 ~5s，此处应变为新值（真实浏览器 DevTools 可见）。
  collectClickSpan(c, `cfg-ttl:${liveConfigCacheTtlSeconds(env)}`, 0);
  const tunDebug = getRuntimeTunablesDebug();
  if (tunDebug) collectClickSpan(c, `tun-debug:${tunDebug}`, 0);
  if (/^[1-9]\d*$/.test(token) && Number.isSafeInteger(Number(token))) {
    // Public IDs are not capabilities: primary Campaign state must authorize every click.
    // Query parameters describe inbound traffic and never select the delivery target.
    if (!env.DB) {
      const status = ["prod", "staging"].includes(env.ENVIRONMENT) ? 503 : 404;
      return c.json({ ok: false, status }, status);
    }
    return executeClick(
      c,
      {
        clickId: crypto.randomUUID(),
        campaignId: token,
        offerId: "",
        sourceId: "",
        flowId: "",
        landingId: "",
        variant: "",
        issuedAt: new Date().toISOString(),
      },
      { publicCampaignEntry: true },
    );
  }
  // 1) 验签（失败统一 422，不回显原因）
  const entryPayload: Ct3TokenPayload | null = await ct3.verify(
    token,
    env.CLICK_TOKEN_SECRET,
    env.CLICK_TOKEN_SECRET_PREVIOUS,
  );
  if (!entryPayload) {
    // 签名错/过期/格式错一律 422
    return c.json({ ok: false, status: 422 }, 422);
  }

  return executeClick(c, entryPayload);
});

/** 访客级 DO 分片名（#455）：唯一性/绑定/访客包留在入口 colo 本地。
 * 按 campaignId 单点命名时，全球点击都跨洲往返到同一个 DO（生产实测该 RPC 占点击耗时 64%）。
 * Cloudflare anycast 让同一客户端稳定落在同一 colo，因此 colo 作用域的判重语义与真实访客一致；
 * 容量计数（flow_cap）是 Campaign 级语义，必须全局，仍用裸 campaignId（见 flowCapReached）。
 * UNIQUE_SCOPE=global 时退回旧命名，作为跨 colo 重复率异常时的回滚开关。 */

/**
 * 单 isolate 记住最近一次观测到的 ipReputation.enabled 状态：
 * - true/null（未知）时在 t0 拿到 IP/ASN 后立刻并发预取 IP 桶与 ASN（与 live-config 完全并行）；
 * - false 时跳过 t0 预取，保持关闭态 0 KV 子请求；若配置重新打开，live-config 后仍会兜底启动。
 */
let lastKnownIpReputationEnabled: boolean | null = null;

/** Flow limit_clicks 已满 isolate 熔断缓存：已满 Flow 在 5s 内 0ms 跳过跨洲 wnam DO 占坑 RPC；退还名额时立刻清除。 */
const FLOW_CAP_EXHAUSTED_MEMO_MAX = 512;
const flowCapExhaustedMemo = new Map<string, number>();

function clearFlowCapExhaustedFor(campaignId: string, flowId: string): void {
  const prefix = `${campaignId}:${flowId}:`;
  for (const k of flowCapExhaustedMemo.keys()) {
    if (k.startsWith(prefix)) flowCapExhaustedMemo.delete(k);
  }
}

export function resetFlowCapExhaustedMemo(): void {
  flowCapExhaustedMemo.clear();
}

let hasProcessedLiveClick = false;

type ConfigCacheReads = Partial<
  Record<
    Parameters<ObserveConfigCache>[0],
    { state: Parameters<ObserveConfigCache>[1]; token?: string | null; ms?: number }
  >
>;

/** Runs the one canonical click path for browser tracking and authenticated Click API requests. */
export async function executeClick(
  c: Context<{ Bindings: Env }>,
  entryPayload: Ct3TokenPayload,
  options: ClickExecutionOptions = {},
): Promise<Response> {
  const env = c.env;
  const input =
    options.input ??
    ({
      url: new URL(c.req.url),
      headers: c.req.raw.headers,
      cf: (c.req.raw as Request & { cf?: Record<string, unknown> }).cf,
    } satisfies ClickExecutionRequest);
  const header = (name: string) => input.headers.get(name) ?? "";
  let hasExecutionCtx = false;
  try {
    hasExecutionCtx = Boolean(c.executionCtx && typeof c.executionCtx.waitUntil === "function");
  } catch {
    hasExecutionCtx = false;
  }
  // Workers Caching loopback：ctx.exports.IpdbSnapshot（per-entrypoint cache，见 wrangler exports/cache）。
  const workerExports = (() => {
    try {
      // ExecutionContext.exports 才是 ctx.exports 命名入口对象；直接传 ExecutionContext 会拿不到 IpdbSnapshot。
      return (c.executionCtx as unknown as { exports?: FlatSnapshotExports } | undefined)?.exports ?? undefined;
    } catch {
      return undefined;
    }
  })();
  // Attribution persistence must never sit on the 302 path: a cold `click-attr:v1` shard can take
  // hundreds of ms. Keep the write alive after the response instead of awaiting it.
  const defer: DeferTask = (task) => {
    try {
      c.executionCtx.waitUntil(task);
    } catch {
      /* app.request tests have no execution context; the task keeps running on its own. */
    }
  };
  // 源站侧热路径计时：Server-Timing header 回报 worker 自身处理耗时（隔离代理/边缘往返）。
  // M3.2 云端实测判据 p100<300ms 以此为口径（回源测）。见 ops/scripts/dev/hit-click-cloud.mjs。
  const t0 = performance.now();
  const isolateFirstClick = !hasProcessedLiveClick;
  if (!options.dryRun) hasProcessedLiveClick = true;
  const elapsedMs = () => Math.max(0, Math.round(performance.now() - t0));
  let ipdbWaitMs = 0;
  let ipdbSettledAt: number | undefined;
  let ipdbFlatSource: string | undefined;
  let ipdbFlatMs = 0;
  let ipdbFlatStatus: string | undefined;
  let carrierWaitMs = 0;
  let carrierSettledAt: number | undefined;
  let ipdbWaitMode:
    "disabled" | "background" | "routing" | "bot_enforce" | "bot_enforce_budget" | "routing_and_bot" | "execution" =
    "disabled";
  let cfgSrc: LiveConfigCacheSource = "d1";
  const transferConfigSources: LiveConfigCacheSource[] = [];
  const configReads: ConfigCacheReads = {};
  const capacityReads: ConfigCacheReads = {};
  const landingReads: ConfigCacheReads = {};
  const transferReads: ConfigCacheReads[] = [];
  const observeConfig = (reads: ConfigCacheReads): ObserveConfigCache | undefined =>
    options.dryRun
      ? undefined
      : (part, state, token, ms) => {
          reads[part] = {
            state,
            ...(token === null || (token && /^[\w-]{1,64}$/.test(token)) ? { token } : {}),
            ...(ms === undefined ? {} : { ms: Math.max(0, Math.round(ms)) }),
          };
        };
  let offerCapacitySource: CapacitySource | "inline" | undefined;
  let landingSource: "memo" | "cache" | "kv" | "d1" | "in_flight" | "none" | undefined;
  let ipdbGeneration: string | undefined;
  const ipdbReads: Partial<Record<IpdbPart, Partial<Record<IpdbSource, { outcome: IpdbOutcome; ms?: number }>>>> = {};
  const observeIpdb: ObserveIpdbRead | undefined = options.dryRun
    ? undefined
    : (part, source, outcome, ms, generation) => {
        if (generation && /^[\w-]{1,64}$/.test(generation)) ipdbGeneration = generation;
        ipdbReads[part] = {
          ...ipdbReads[part],
          [source]: { outcome, ...(ms === undefined ? {} : { ms: Math.max(0, Math.round(ms)) }) },
        };
      };
  // #perf：分阶段计时开关（默认关闭；CLICK_TIMING_LOG=true 时写 Workers 日志）。常驻开销=一次属性读取。
  const timingOn = c.env.CLICK_TIMING_LOG === "true";
  // #perf 阶段检查点：累计毫秒写进 Server-Timing（ph-*），无需开日志。
  const mark = (label: string) => {
    const t = Math.round(performance.now() - t0);
    collectClickMark(c, label, t);
    if (timingOn) console.log({ event: "click-phase", label, t });
  };
  // 异步 IP 信誉富化句柄：非路由消费者（如 observeOnly 或未配 ip_class/proxy 规则）不阻塞 302，
  // 若写 AE 时 IP/ASN 仍在冷桶拉取中，则由 waitUntil 等完成后写入完整 AE 行（0ms 阻塞 302 + 日志零空白）。
  let ipReputationEnabledForClick = false;
  let needsSyncIpReputationForClick = false;
  let ipReputationSettled = true;
  let settledIpReputation: IpReputation | null = null;
  let settledMobileCarrier: string | null = null;
  let pendingRawIpdbTask: Promise<IpReputation | null> = Promise.resolve(null);
  let pendingRawMobileCarrierTask: Promise<string | null> = Promise.resolve(null);
  let botSourceBaseForAsync: Omit<BotEvidenceSource, "ipReputationHosting"> | null = null;
  let runtimeBotsForAsync: BotSettings | null = null;
  // dryRun（Simulate traffic）不写任何 AE 行；正常点击保持原写入路径。
  const writeClick = ({ routeReadyMs, ...row }: ClickAnalyticsRow & { routeReadyMs?: number }) => {
    if (options.dryRun) return;
    const performance = {
      config_loaded_ms: configLoadedMs,
      ipdb_wait_ms: ipdbWaitMs,
      ipdb_wait_mode: ipdbWaitMode,
      ...(ipdbFlatSource ? { ipdb_flat_src: ipdbFlatSource, ipdb_flat_ms: ipdbFlatMs } : {}),
      ...(ipdbFlatStatus ? { ipdb_flat_status: ipdbFlatStatus } : {}),
      carrier_wait_ms: carrierWaitMs,
      route_ready_ms: routeReadyMs,
      isolate_first_click: isolateFirstClick,
    };
    const cache = {
      config: env.DB ? cfgSrc : "legacy",
      ...(transferConfigSources.length ? { transfer_config: [...transferConfigSources] } : {}),
      config_reads: configReads,
      ...(transferReads.length ? { transfer_config_reads: [...transferReads] } : {}),
      offer_capacity: offerCapacitySource,
      ...(Object.keys(capacityReads).length ? { offer_capacity_reads: capacityReads } : {}),
      landing: landingSource,
      ...(Object.keys(landingReads).length ? { landing_reads: landingReads } : {}),
    };
    const persist = (value: ClickAnalyticsRow) =>
      writeClickDataPoint(env.CLICK_AE, {
        ...value,
        performance: { ...performance, cache: { ...cache, ipdb: ipdbReads, ipdb_generation: ipdbGeneration } },
      });
    const d7Signal = d7ZeroSignal(row, { hasExecutionCtx, ipReputationSettled });
    if (d7Signal) console.warn(d7Signal);
    // #1091-AE：把 d7 判别信号同时写进 CACHE_AE（新命名空间 __d7zero），
    // 供管理端 /api/admin/cache-hit-metrics 免日志凭据读回（区分 bridgeTimeMs 缺失 vs 0、memo 占比）。
    if (d7Signal) {
      try {
        env.CACHE_AE?.writeDataPoint?.({
          indexes: ["__d7zero"],
          doubles: [
            d7Signal.bridgeTimeMs === undefined ? 1 : 0,
            d7Signal.cfgSrc === "memo" ? 1 : 0,
            d7Signal.capSrc === "memo" ? 1 : 0,
            Number(d7Signal.httpStatus) || 0,
          ],
          blobs: [String(d7Signal.clickId ?? ""), String(d7Signal.campaignId ?? "")],
        });
      } catch {
        /* AE 写失败不阻断点击 */
      }
    }
    if (
      hasExecutionCtx &&
      ipReputationEnabledForClick &&
      !needsSyncIpReputationForClick &&
      !ipReputationSettled &&
      botSourceBaseForAsync &&
      runtimeBotsForAsync
    ) {
      const ipTask = pendingRawIpdbTask;
      const carrierTask = pendingRawMobileCarrierTask;
      const botBase = botSourceBaseForAsync;
      const botsCfg = runtimeBotsForAsync;
      defer(
        Promise.race([
          Promise.all([ipTask, carrierTask]),
          new Promise<[null, null]>((resolve) => setTimeout(() => resolve([null, null]), 3_000)),
        ])
          .then(([rep, carrier]) => {
            persist(enrichClickRowWithIpReputation(row, rep, carrier, botBase, botsCfg));
          })
          .catch(() => {
            persist(row);
          }),
      );
      return;
    }
    const finalRow =
      (settledIpReputation || settledMobileCarrier) &&
      botSourceBaseForAsync &&
      runtimeBotsForAsync &&
      !row.requestContext?.ip_class
        ? enrichClickRowWithIpReputation(
            row,
            settledIpReputation,
            settledMobileCarrier,
            botSourceBaseForAsync,
            runtimeBotsForAsync,
          )
        : row;
    persist(finalRow);
  };
  // 404 / do_nothing / 名单拦截等未进主跳转的异常行为异步写入 admin_logs，在 System log 可见；
  // 仅当存在真实 D1（含 prepare）且非 dryRun 时落库，失败静默不阻断点击响应。
  const recordClickSystemLog = (entry: {
    category: "click_404" | "click_blocked";
    action: string;
    status: number;
    error: string;
    campaignId?: string;
    flowId?: string;
    offerId?: string;
    landingId?: string;
    url?: string;
  }) => {
    if (options.dryRun || !env.DB || typeof (env.DB as { prepare?: unknown }).prepare !== "function") return;
    const reqUrl = `${requestUrl.pathname}${requestUrl.search}`.slice(0, 512);
    defer(
      batchInsertAdminLogs(env.DB, [
        {
          category: entry.category,
          entityType: entry.campaignId ? "campaign_id" : undefined,
          entityId: entry.campaignId || undefined,
          action: entry.action,
          method: "GET",
          url: (entry.url ?? reqUrl).slice(0, 512),
          status: entry.status,
          error: entry.error.slice(0, 512),
          metadata: JSON.stringify({
            ip,
            country: dims.country || undefined,
            ua: ua.slice(0, 200),
            ...(entry.flowId ? { flowId: entry.flowId } : {}),
            ...(entry.offerId ? { offerId: entry.offerId } : {}),
            ...(entry.landingId ? { landingId: entry.landingId } : {}),
          }),
        },
      ]).catch(() => {}),
    );
  };
  // Cache API 只能缓存本 zone 内的 URL：用请求 origin 作为缓存 key 前缀。
  const cacheBase = new URL(c.req.url).origin;
  mark("start");

  // 1.1 每击新 clickId（入站 token 的 clickId 只是签发占位）；维度/UA 先解析，供 flow 过滤与抽签。
  const ua = header("user-agent");
  const ip = input.ip || header("cf-connecting-ip") || header("x-forwarded-for").split(",")[0]?.trim() || "0.0.0.0";
  const clickId =
    env.CLICK_ID_FORMAT === "unified" ? await newUnifiedClickId(stableNetworkSignals(input.cf)) : crypto.randomUUID();
  const requestUrl = input.url;
  const dims = extractDimensions(
    ua,
    typeof input.cf?.country === "string" ? input.cf.country : undefined,
    requestUrl,
    header("referer"),
  );

  // Mutable routing is read from primary D1 on every click; KV fallback is test/legacy-only without DB.
  // Settings and Source mappings share that live read; KV fallback is restricted to no-DB legacy tests.
  if (!env.DB && ["prod", "staging"].includes(env.ENVIRONMENT))
    return c.json({ ok: false, status: 503, error: "Live routing storage unavailable" }, 503);
  // Step 1 → Step 2（t0 并发）：拿到 cf.request 的 IP/ASN 后立刻启动 IP 信誉读取，与 live-config 完全并行，
  // 绝不串行等待；已知 ipReputation 关闭时跳过以保持 0 KV。
  // #IPDB-Flat（方案 C）：flat 模式在 t0 预取扁平快照（L0 SWR → Workers Caching → KV）；分桶预取仅在 d1/kv 模式。
  const flatModeCandidate = Boolean(env.IP_DB_CACHE) && ipdbFlatReadEnabled(env);
  // 记录扁平快照加载来源/耗时（Server-Timing + AE performance.ipdb_flat_src/ms），便于线上区分
  // Workers Caching(命中/上层) / KV 兜底 / L0 memo，验证分层缓存与 SWR 是否真正生效。
  const trackFlatLoad = (
    promise: Promise<FlatSnapshotLoadResult | null> | null,
  ): Promise<FlatSnapshotLoadResult["snapshot"] | null> | null => {
    if (!promise) return null;
    const started = performance.now();
    return promise
      .then((loaded) => {
        ipdbFlatSource = loaded?.source ?? "miss";
        ipdbFlatStatus = loaded?.cacheStatus;
        ipdbFlatMs = Math.max(0, Math.round(performance.now() - started));
        collectClickSpan(c, `ipdb-flat:${ipdbFlatSource}${ipdbFlatStatus ? `:${ipdbFlatStatus}` : ""}`, ipdbFlatMs);
        return loaded?.snapshot ?? null;
      })
      .catch(() => {
        ipdbFlatSource = "miss";
        return null;
      });
  };
  const t0IpPrefetch =
    env.IP_DB_CACHE && !flatModeCandidate && lastKnownIpReputationEnabled !== false
      ? prefetchIpReputation(env, ip, cacheBase, Date.now(), defer, observeIpdb)
      : null;
  const t0FlatPrefetch =
    flatModeCandidate && lastKnownIpReputationEnabled !== false
      ? trackFlatLoad(loadFlatIpSnapshot(env, workerExports, defer))
      : null;
  const liveConfigsByCampaign = new Map<string, LiveConfig>();
  let live: LiveConfig = null;
  // #379：路由配置走边缘缓存（memo → Cache API → KV → D1），热点击零 D1 读。
  // cfgSrc（memo|cache|kv|d1）进 Server-Timing 供线上统计命中率/回源率，不新增 KV 写。
  try {
    if (env.DB) {
      // 经 RoutingConfigPort（B09）读取：入口不再直接选择数据源；cfgSrc 契约原样保留。
      const cfgRead = await timed(timingOn, c, "d1-live-config", () =>
        createD1RoutingConfigAdapter(env, {
          readMode: hotPathReadMode(env.CLICK_READ_MODE),
          onSource: (s) => {
            cfgSrc = s;
          },
          cacheBase,
          defer,
          observe: observeConfig(configReads),
        }).load(entryPayload.campaignId),
      );
      if (cfgRead.source === "none" && cfgRead.reason !== "binding_missing") {
        return c.json({ ok: false, status: 503, error: "Live routing configuration unavailable" }, 503);
      }
      if (cfgRead.source === "d1-live-config") live = cfgRead.live;
    }
  } catch {
    return c.json({ ok: false, status: 503, error: "Live routing configuration unavailable" }, 503);
  }
  if (live) {
    liveConfigsByCampaign.set(entryPayload.campaignId, live);
    collectClickSpan(c, `cfg-src:${cfgSrc}`, 0);
  }
  mark("config-loaded");
  if (env.DB && !live) {
    recordClickSystemLog({
      category: "click_404",
      action: "not_found",
      status: 404,
      error: "Campaign not found or inactive",
      campaignId: entryPayload.campaignId,
    });
    return c.json({ ok: false, status: 404 }, 404);
  }
  if (options.publicCampaignEntry && live)
    entryPayload = {
      ...entryPayload,
      offerId: String(live.campaign.default_offer_id ?? ""),
      sourceId: String(live.campaign.default_source_id ?? ""),
    };
  const [entryTokenOffer, entryCampaignCfg, entryFlows, runtime] = await Promise.all([
    env.DB ? null : loadOffer(env, entryPayload.offerId),
    live ? live.campaignConfig : loadCampaignConfig(env, entryPayload.campaignId),
    live ? live.flows : loadCampaignFlows(env, entryPayload.campaignId),
    live ? live.runtimeSettings : loadRuntimeSettings(env),
  ]);
  const configLoadedMs = elapsedMs();
  // Step 3 同步/异步分流（t0 并发 + 0ms 302 + 日志零空白）：
  // - 同步路由消费者（!observeOnly 且名单/Flow 使用了 ip_class/proxy，或 Bot enforce，或 dryRun/onReputation，或无 executionCtx）
  //   → 直接 await 已在 t0 并发启动的 rawIpdbTask，100% 精准决定 Offer / Landing / Block；
  // - 非路由消费者（observeOnly 或未配 ip_class/proxy）→ 0ms 不阻塞 302 跳转！
  //   若热桶在决策期间已就绪，直接同步合入；若冷桶仍在 KV 飞行中，则由 writeClick + captureContext 在 waitUntil 等完成后写入完整 AE/DO，绝不留空白。
  const privacyCollectionAllowed = resolvePrivacyCollectionAllowed(runtime.privacy, header);
  const ipReputationSettings = runtime.ipReputation ?? DEFAULT_IP_REPUTATION_SETTINGS;
  lastKnownIpReputationEnabled = ipReputationSettings.enabled;
  ipReputationEnabledForClick = ipReputationSettings.enabled;
  const entryBlacklistRaw = Array.isArray(entryCampaignCfg?.blacklist) ? entryCampaignCfg.blacklist : [];
  const entryWhitelistRaw = Array.isArray(entryCampaignCfg?.whitelist) ? entryCampaignCfg.whitelist : [];
  const entryHasIpClassConsumer =
    [...entryBlacklistRaw, ...entryWhitelistRaw].some((r) => r?.type === "ip_class") ||
    entryFlows.some(
      (flow) =>
        flow.state === "active" &&
        Boolean(flow.filters && (flow.filters.includes("ip_class") || flow.filters.includes("proxy"))),
    );
  const flatMode = ipReputationSettings.enabled && flatModeCandidate;
  const flatSnapshotPromise = flatMode
    ? (t0FlatPrefetch ?? trackFlatLoad(loadFlatIpSnapshot(env, workerExports, defer)))
    : null;
  const ipPrefetch =
    ipReputationSettings.enabled && !flatMode
      ? (t0IpPrefetch ?? prefetchIpReputation(env, ip, cacheBase, Date.now(), defer, observeIpdb))
      : null;
  const rawIpdbTask: Promise<IpReputation | null> = ipReputationSettings.enabled
    ? timed(timingOn, c, "ipdb", async () => {
        return classifyClickIp(env, {
          ip,
          asn: (input.cf as Record<string, unknown> | undefined)?.asn as number | string | undefined,
          settings: ipReputationSettings,
          bots: runtime.bots,
          cacheBase,
          prefetched: ipPrefetch,
          flat: flatSnapshotPromise,
          // ASN 名单惰性求值：flat 主路用快照内 ASN（不再 await Flagship，省冷 colo ~50ms）；
          // 仅 flat 未命中回退分桶/D1/KV 时才求值 Flagship `ipdb-asn-lists`（不可用/超时回落 KV）。
          resolveAsnLists: async () => (await resolveIpAsnLists({ provider: createFlagshipProvider(env.FLAGS) })).lists,
          observe: observeIpdb,
        });
      }).catch(() => null)
    : Promise.resolve(null);
  ipReputationSettled = !ipReputationSettings.enabled;
  pendingRawIpdbTask = rawIpdbTask;
  if (ipReputationSettings.enabled) {
    void rawIpdbTask.then((rep) => {
      ipdbSettledAt = performance.now();
      settledIpReputation = rep;
      ipReputationSettled = true;
    });
  }
  const waitsForRouting = !ipReputationSettings.observeOnly && entryHasIpClassConsumer;
  const waitsForBot = runtime.bots.evidenceMode === "enforce" && env.BOT_ENFORCEMENT !== "off";
  const waitsForExecution = !hasExecutionCtx || Boolean(options.dryRun || options.onReputation);
  // bot_enforce 冷 colo IPDB 预算降级：仅当存在 executionCtx（可异步补写 AE/DO）、无 routing/execution
  // 等强同步消费者、且预算 >0 时启用。默认 0 = strict（完全保持现状：同步等 IPDB，行为与测试不变）。
  const botBudgetMs = botIpdbSyncBudgetMs(env);
  const botBudgeted = waitsForBot && botBudgetMs > 0 && !waitsForRouting && !waitsForExecution;
  const needsSyncIpReputation = waitsForExecution || waitsForRouting || (waitsForBot && !botBudgeted);
  if (ipReputationSettings.enabled) {
    if (waitsForRouting && waitsForBot) ipdbWaitMode = "routing_and_bot";
    else if (waitsForRouting) ipdbWaitMode = "routing";
    else if (waitsForBot) ipdbWaitMode = botBudgeted ? "bot_enforce_budget" : "bot_enforce";
    else ipdbWaitMode = waitsForExecution ? "execution" : "background";
  }
  needsSyncIpReputationForClick = needsSyncIpReputation;
  // 预算模式下 rawIpdbTask 继续飞行（.then 照旧写 settledIpReputation/ipdbSettledAt），这里只等最多
  // botBudgetMs；超时返回 null → evaluateBotEvidence/enforceBotDecision 用便宜证据（无 ipReputationHosting）
  // 判定并继续 302，完整 IPDB 由 writeClick/captureContext 在 waitUntil 里异步补齐 AE/DO。
  const ipdbBudgetStartedAt = botBudgeted && ipReputationSettings.enabled ? performance.now() : undefined;
  let ipdbBudgetTimedOut = false;
  let ipdbBudgetWaitedAt: number | undefined;
  let ipdbBudgetTimer: ReturnType<typeof setTimeout> | undefined;
  const ipdbTask: Promise<IpReputation | null> = !ipReputationSettings.enabled
    ? Promise.resolve(null)
    : botBudgeted
      ? Promise.race([
          rawIpdbTask.then((rep) => rep ?? null),
          new Promise<null>((resolve) => {
            ipdbBudgetTimer = setTimeout(() => {
              ipdbBudgetTimedOut = true;
              ipdbBudgetWaitedAt = performance.now();
              resolve(null);
            }, botBudgetMs);
          }),
        ]).finally(() => {
          if (ipdbBudgetTimer !== undefined) clearTimeout(ipdbBudgetTimer);
        })
      : needsSyncIpReputation
        ? rawIpdbTask
        : Promise.resolve(settledIpReputation);
  // 只有 Flow 实际配置了 operator 过滤器（或测试无 executionCtx）才阻塞等移动运营商；否则后台随 waitUntil 富化日志。
  const entryUsesOperatorFilter = entryFlows.some(
    (flow) => flow.state === "active" && Boolean(flow.filters && flow.filters.includes("operator")),
  );
  // #IPDB-Flat（方案 C）：carrier/ASN 与 CIDR 分离；flat 主路下 carrier 仅在 operator 过滤需要时读取，
  // 不把额外 gen+carrier KV 读带回点击热路径（仍可由异步/管理路径单独刷新）。
  const wantsCarrier = entryUsesOperatorFilter || (!flatMode && ipReputationSettings.enabled);
  const rawMobileCarrierTask: Promise<string | null> = wantsCarrier
    ? lookupMobileCarrier(
        env,
        (input.cf as Record<string, unknown> | undefined)?.asn as number | string | undefined,
        ipPrefetch,
        observeIpdb,
      ).catch(() => null)
    : Promise.resolve(null);
  pendingRawMobileCarrierTask = rawMobileCarrierTask;
  if (wantsCarrier) {
    void rawMobileCarrierTask.then((carrier) => {
      carrierSettledAt = performance.now();
      settledMobileCarrier = carrier;
    });
  }
  const mobileCarrierTask: Promise<string | null> =
    entryUsesOperatorFilter || !hasExecutionCtx ? rawMobileCarrierTask : Promise.resolve(settledMobileCarrier);
  const visitorCodeTask = computeVisitorCode(ip, ua);
  // Explicit Flow links must never bypass a new draft or a missing/archived Flow via token Offer fallback.
  const explicitFlow = entryPayload.flowId ? entryFlows.find((flow) => flow.flowId === entryPayload.flowId) : undefined;
  if (
    entryPayload.flowId &&
    (!explicitFlow || explicitFlow.state !== "active" || flowRuntimeUnavailable(explicitFlow))
  ) {
    recordClickSystemLog({
      category: "click_404",
      action: "not_found",
      status: 404,
      error: "Explicit flow missing or inactive",
      campaignId: entryPayload.campaignId,
      flowId: entryPayload.flowId,
    });
    return c.json({ ok: false, status: 404 }, 404);
  }
  // campaign 配置存在且明确非 active → 404；配置缺失或旧缓存无 state 字段 → 放行。
  if (entryCampaignCfg?.state && entryCampaignCfg.state !== "active") {
    recordClickSystemLog({
      category: "click_404",
      action: "not_found",
      status: 404,
      error: `Campaign state=${entryCampaignCfg.state}`,
      campaignId: entryPayload.campaignId,
    });
    return c.json({ ok: false, status: 404 }, 404);
  }

  const entryBlacklist = Array.isArray(entryCampaignCfg?.blacklist) ? entryCampaignCfg.blacklist : [];
  const entryWhitelist = Array.isArray(entryCampaignCfg?.whitelist) ? entryCampaignCfg.whitelist : [];
  const entryUsesIpClassList = [...entryBlacklist, ...entryWhitelist].some((r) => r?.type === "ip_class");
  const entryHasV2 = entryFlows.some((flow) => flow.flowDeliveryVersion === 2);
  let entryDeliveryControls: DeliverySideEffectControls | null = null;
  let deliveryControlsError = false;
  const entryDeliveryTask = entryHasV2
    ? timed(timingOn, c, "delivery-ctrl", () =>
        loadDeliverySideEffectControlsCached(env, entryPayload.campaignId),
      ).catch(() => {
        deliveryControlsError = true;
        return null;
      })
    : Promise.resolve(null);

  // #perf 措施 2：若黑白名单未引用 ip_class/whitelist 且无非 ip_class 规则拦截，先做 0.1ms 本地 uc Cookie 短路检测，
  // 未命中则把 UNIQUE_DO.isUniqueBatch 与 ipdbTask 并发执行，消除串行等待！
  const preCheckNonIpBlock = !entryUsesIpClassList
    ? matchBlockingRule(
        {
          listMode: entryCampaignCfg?.listMode ?? "blacklist",
          blacklist: entryBlacklist,
          whitelist: entryWhitelist,
        },
        {
          ip,
          country: dims.country,
          ua,
          referrer: dims.referrer,
          ipClass: undefined,
          subId1: input.url.searchParams.get("sub_id_1") ?? input.url.searchParams.get("sub1") ?? undefined,
          subId2: input.url.searchParams.get("sub_id_2") ?? input.url.searchParams.get("sub2") ?? undefined,
          subId3: input.url.searchParams.get("sub_id_3") ?? input.url.searchParams.get("sub3") ?? undefined,
        },
      )
    : null;
  const entryBindVisitors =
    entryCampaignCfg?.bindVisitors === "sl" || entryCampaignCfg?.bindVisitors === "slo"
      ? entryCampaignCfg.bindVisitors
      : undefined;
  // 是否启用任何浏览器访问者绑定模式（s/sl/slo）。绑定即需 await 真实判重并 fail-closed（DO 失败→500），
  // 与 bindingEnabled 同口径，但区别于 entryBindVisitors（后者仅指携带绑键的 sl/slo，用于拼 isUnique 实参）。
  const entryUsesVisitorBinding =
    entryCampaignCfg?.bindVisitors === "s" ||
    entryCampaignCfg?.bindVisitors === "sl" ||
    entryCampaignCfg?.bindVisitors === "slo";
  const entryTtlMs =
    entryCampaignCfg?.cookiesTtl && entryCampaignCfg.cookiesTtl > 0 ? entryCampaignCfg.cookiesTtl * 1000 : undefined;
  const entryColo = (input.cf as Record<string, unknown> | undefined)?.colo;
  const entryActiveFlowIds = entryFlows.filter((flow) => flow.state === "active").map((flow) => flow.flowId);
  // #753 子系统 B / B1：entry campaign 是否有任何 active flow 真正消费 uniqueness（filters 含 uniqueness 行）。
  const entryUsesUniquenessFilter = entryFlows.some(
    (flow) => flow.state === "active" && flowUsesUniquenessFilter(flow),
  );
  // fix-loop #1：entry 是否存在任何 active 转走 flow（send_to_campaign）。若存在转走链，下游转走
  // 目标 campaign 的 flow 同样复用本点击的共享 unique 做过滤；我们无法静态排除下游存在 uniqueness
  // 消费者，故只要可能发生转走，就给本地判重 exclude defer（仍 await 真实判重，守住红线）。
  const entryHasTransferFlow = entryFlows.some(
    (flow) => flow.state === "active" && flow.actionType === "send_to_campaign",
  );
  // #1033 点击状态分档：在入口快照确定本次点击档位（edge / tracked / exact），
  // 供热路径按档裁剪 DO/D1 I/O 并打入 Server-Timing 与 AE 上下文。
  const entryStateTier = classifyCampaignClickTier(entryCampaignCfg, entryFlows, {
    allowCollectingData: privacyCollectionAllowed,
    envOverride: clickStateModeOverride(env),
  });
  collectClickSpan(c, `state-tier:${entryStateTier.tier}`, 0);
  // 按需执行（用户拍板）：默认走边缘签名 Cookie 判重（0 DO 子请求、0 DO 写入）；
  // 只有当 Campaign/Flow 真正需要强一致 DO（启用 bindVisitors / uniqueness 过滤 / 跨 Campaign 转走 / v2 交付 / 同步 onDecision / 显式 exact）
  // 时，才调用 UNIQUE_DO 与 GLOBAL_UNIQUE_DO。
  // Phase 2 FinOps：已知垃圾 Bot 前置零 DO 短路（非 dryRun/非测试回调/未启用 visitor 绑定时），
  // 避免爬虫流量白白消耗付费 UniqueShard DO 请求。
  const earlyStaticBot = isLikelyBot(ua) || isConfiguredBot(ua, ip, runtime);
  const canSkipUniquenessDo =
    !options.onDecision &&
    !entryHasV2 &&
    ((earlyStaticBot && !entryUsesVisitorBinding) ||
      (entryStateTier.tier !== "exact" &&
        !entryUsesUniquenessFilter &&
        !entryUsesVisitorBinding &&
        !entryHasTransferFlow));
  let preEvaluatedCookieState: UniquenessCookieState | null = null;
  let preShortCircuitedByCookie = false;
  let preCookiePerFlow: Record<string, boolean> = {};
  if (
    !options.dryRun &&
    !entryHasV2 &&
    privacyCollectionAllowed &&
    !preCheckNonIpBlock &&
    !entryUsesIpClassList &&
    (entryCampaignCfg?.listMode ?? "blacklist") !== "whitelist" &&
    !entryBindVisitors &&
    env.CLICK_TOKEN_SECRET
  ) {
    const parsedCookie = await readUniquenessCookie(
      header("cookie"),
      env.CLICK_TOKEN_SECRET,
      env.CLICK_TOKEN_SECRET_PREVIOUS,
    );
    if (parsedCookie.valid) {
      preEvaluatedCookieState = parsedCookie.state;
      const evalCookie = evaluateUniquenessCookie(
        parsedCookie.state,
        entryPayload.campaignId,
        entryActiveFlowIds,
        entryPayload.offerId && entryPayload.offerId !== "" ? entryPayload.offerId : undefined,
      );
      if (evalCookie.hitAll) {
        preShortCircuitedByCookie = true;
        preCookiePerFlow = evalCookie.perFlow;
      }
    }
  }
  type UniqueBatchResult = { isUnique: boolean; dupe: string; perFlow: Record<string, boolean> };
  let parallelUniqueStub: UniqueStub | null = null;
  let parallelUniqueTask: Promise<{
    batch?: UniqueBatchResult;
    single?: { isUnique: boolean; dupe: string };
  } | null> | null = null;
  if (
    !options.dryRun &&
    !entryHasV2 &&
    privacyCollectionAllowed &&
    !preCheckNonIpBlock &&
    !entryUsesIpClassList &&
    (entryCampaignCfg?.listMode ?? "blacklist") !== "whitelist" &&
    !preShortCircuitedByCookie &&
    !canSkipUniquenessDo &&
    env.UNIQUE_DO
  ) {
    const visitorShard = visitorShardName(entryPayload.campaignId, String(entryColo ?? ""), env.UNIQUE_SCOPE);
    const stub = env.UNIQUE_DO.get(env.UNIQUE_DO.idFromName(visitorShard)) as unknown as UniqueStub;
    parallelUniqueStub = stub;
    parallelUniqueTask = (
      typeof stub.isUniqueBatch === "function"
        ? timed(timingOn, c, "unique-batch", () =>
            stub.isUniqueBatch!(ip, ua, {
              ttlMs: entryTtlMs,
              bindVisitors: entryBindVisitors,
              landingId: entryBindVisitors ? entryPayload.landingId : undefined,
              offerId: entryBindVisitors === "slo" ? entryPayload.offerId : undefined,
              flows: entryActiveFlowIds,
            }),
          ).then((batch) => ({ batch }))
        : timed(timingOn, c, "unique-single", () =>
            stub.isUnique(ip, ua, {
              ttlMs: entryTtlMs,
              bindVisitors: entryBindVisitors,
              landingId: entryBindVisitors ? entryPayload.landingId : undefined,
              offerId: entryBindVisitors === "slo" ? entryPayload.offerId : undefined,
            }),
          ).then((single) => ({ single }))
    ).catch((error: unknown) => {
      throw error;
    });
  }

  const ipdbWaitStart =
    ipReputationSettings.enabled && (needsSyncIpReputation || botBudgeted) && !ipReputationSettled
      ? performance.now()
      : undefined;
  const [ipReputation, resolvedDeliveryControls] = await Promise.all([ipdbTask, entryDeliveryTask]);
  if (botBudgeted && ipdbBudgetTimedOut) {
    // 预算超时：rawIpdbTask 仍在飞行；记录实际预算等待（race 启动→计时器触发）保证 AE 可观测。
    ipdbWaitMs = Math.max(
      0,
      Math.round((ipdbBudgetWaitedAt ?? performance.now()) - (ipdbBudgetStartedAt ?? performance.now())),
    );
  } else if (ipdbWaitStart !== undefined && ipdbSettledAt !== undefined) {
    ipdbWaitMs = Math.max(0, Math.round(ipdbSettledAt - ipdbWaitStart));
  }
  if (deliveryControlsError) {
    return c.json({ ok: false, status: 503, error: "Live delivery authorization unavailable" }, 503);
  }
  entryDeliveryControls = resolvedDeliveryControls;
  // #622：entry 是 pre-delivery 副作用的主授权来源。查询不完整（partial）必须 fail-closed——
  // 读不到隐私/收集授权就不能放心做 uniqueness/cookie/markFlowSeen 副作用（安全违规 0 次），
  // 与「拿不到→回源/D1 权威」的保守语义一致；原因已由 loadDeliverySideEffectControls 记录。
  if (entryDeliveryControls?.status === "partial") {
    return c.json({ ok: false, status: 503, error: "Live delivery authorization unavailable" }, 503);
  }
  if (ipReputation && options.onReputation) {
    try {
      options.onReputation(ipReputation);
    } catch {
      // 观测回调不得影响点击/模拟结果。
    }
  }
  // 分类不可用（功能关闭/索引缺失）时传 undefined：ip_class 规则整体忽略（fail-open）。
  // observeOnly=true 只写标记：分类结果不进入名单/Flow 决策。
  const ipClassForRules =
    ipReputation && ipReputation.ipClass !== "unclassified" && !ipReputationSettings.observeOnly
      ? ipReputation.ipClass
      : undefined;
  const privacyIpMode = runtime.privacy?.ipMode ?? "full";
  const privacyIpSecret = privacyIpMode === "hash" ? resolveIpHashSecret(env) : undefined;
  const blockedRequestContext = await extractClickRequestContextWithPrivacy(
    { headers: input.headers, cf: input.cf },
    {
      ipMode: privacyIpMode,
      ipHashSecret: privacyIpSecret,
      ipOverride: input.ip,
      ipSource: input.ip ? "click_api_asserted" : "cloudflare_header",
    },
  );
  // 被名单拦截的点击仍计入 AE（独立 index `<campaign>:blocked`），现有报表/rollup 默认不读。
  const recordBlockedClick = (campaignId: string, reason: string) => {
    if (options.dryRun) return;
    if (!env.CLICK_AE || !privacyCollectionAllowed) return;
    try {
      writeClick({
        routeReadyMs: elapsedMs(),
        campaignId: `${campaignId}:blocked`,
        clickId,
        offerId: "",
        flowId: "",
        landingId: "",
        sourceId: "",
        subId: "",
        country: dims.country,
        device: dims.device,
        os: dims.os,
        browser: dims.browser,
        isBot: isLikelyBot(ua) || isConfiguredBot(ua, ip, runtime) ? "1" : "0",
        referrer: dims.referrer,
        ts: new Date().toISOString(),
        isUnique: 0,
        ipScore: ipReputation?.score ?? 0,
        blocked: 1,
        cost: 0,
        revenue: 0,
        requestContext: {
          ...blockedRequestContext,
          ...(ipReputation ? ipReputationContext(ipReputation) : {}),
          blocked: true,
          blocked_reason: reason,
        },
        context: { blocked: true, blocked_reason: reason },
      });
    } catch {
      // 统计写入失败不得改变拦截响应。
    }
  };
  // 2.0 黑白名单（F7 #9）：在去重/写 AE 之前判定，命中不消耗名额/成本；blocked 点击单独记账。
  //     旧缓存无名单字段 → 空规则 fail-open；命中可选 302 跳转，否则 404。
  const entryBlockRule = entryCampaignCfg
    ? matchBlockingRule(
        {
          listMode: entryCampaignCfg.listMode ?? "blacklist",
          blacklist: entryCampaignCfg.blacklist ?? [],
          whitelist: entryCampaignCfg.whitelist ?? [],
        },
        {
          ip,
          country: dims.country,
          ua,
          referrer: dims.referrer,
          ipClass: ipClassForRules,
          subId1: input.url.searchParams.get("sub_id_1") ?? input.url.searchParams.get("sub1") ?? undefined,
          subId2: input.url.searchParams.get("sub_id_2") ?? input.url.searchParams.get("sub2") ?? undefined,
          subId3: input.url.searchParams.get("sub_id_3") ?? input.url.searchParams.get("sub3") ?? undefined,
        },
      )
    : null;
  if (entryBlockRule) {
    const blockReason = entryBlockRule.value ? `${entryBlockRule.type}:${entryBlockRule.value}` : "whitelist_gate";
    recordBlockedClick(entryPayload.campaignId, blockReason);
    const target = safeBlockRedirect(entryCampaignCfg?.blockRedirect);
    if (target) {
      recordClickSystemLog({
        category: "click_blocked",
        action: "block_redirect",
        status: 302,
        error: `Blocked (${blockReason})`,
        campaignId: entryPayload.campaignId,
        url: target,
      });
      c.header("Cache-Control", "no-store");
      return c.redirect(target, 302);
    }
    recordClickSystemLog({
      category: "click_blocked",
      action: "blocked_404",
      status: 404,
      error: `Blocked (${blockReason})`,
      campaignId: entryPayload.campaignId,
    });
    return c.json({ ok: false, status: 404 }, 404);
  }

  // 2.1 Flow 决策（#101，对齐 Keitaro 三层顺序 docs streams.html「How flows work」）：
  //     ① Forced 组：按 position 升序取第一个 filters 命中的 active Forced flow；
  //     token 显式绑定任何 active Flow 时直接选择该 Flow（绑定失效不拦组）。
  //     ② Regular 组：否则在 active 且过滤器命中的
  //        Regular flow 中按 campaign.flow_rotation 档位抽签（#103：weighted/sequential/random）；
  //     ③ Default 兜底：全组未命中用 Default flow（Default 不过滤——Keitaro 语义
  //        「click isn't suitable for any other flows to don't pass traffic away」）；
  //     ④ 无任何可选项 → selectedFlow 空 → 2.2 段走 token offer / 404（Do Nothing 等价）。
  //     种子=clickId，分布可复现（无需额外状态）；旧 KV 快照 isDefault 为 boolean 时
  //     toFlowConfig 已收敛三态（true→1，false→0），行为与旧决策一致。
  // #446：Bot 证据先于 isBot 计算——enforce 档需要它参与判定。
  // shadow（默认）只写证据不改判定；enforce 且分数达阈值才改 isBot。
  // 环境变量 BOT_ENFORCEMENT=off 是无需改配置的 kill switch。
  const requestContext: ClickRequestContext = {
    ...blockedRequestContext,
    ...(ipReputation ? (ipReputationContext(ipReputation) as ClickRequestContext) : {}),
  };
  const botSourceBase: Omit<BotEvidenceSource, "ipReputationHosting"> = {
    ua,
    ip,
    asn: requestContext.asn as string | number | undefined,
    verifiedBotCategory: requestContext.verifiedBotCategory as string | undefined,
    botScore: requestContext.score as number | undefined, // botManagement.score 投影
    botVerified: requestContext.verifiedBot as boolean | undefined,
    clientTrustScore: requestContext.clientTrustScore as number | undefined,
    tlsVersion: requestContext.tlsVersion as string | undefined,
    clientTcpRtt: requestContext.clientTcpRtt as number | undefined,
    clientQuicRtt: requestContext.clientQuicRtt as number | undefined,
    httpProtocol: requestContext.httpProtocol as string | undefined,
    clientAcceptEncoding: requestContext.clientAcceptEncoding as string | undefined,
    acceptLanguageHeader: requestContext.acceptLanguage as string | undefined,
    asOrganization: requestContext.asOrganization as string | undefined,
    secChUa: requestContext.secChUa as string | undefined,
    forwarded: Boolean(input.ip),
  };
  botSourceBaseForAsync = botSourceBase;
  runtimeBotsForAsync = runtime.bots;
  const shadowEvidence = evaluateBotEvidence(
    {
      ...botSourceBase,
      ipReputationHosting: ipReputation?.ipClass === "hosting",
    },
    botEvidenceSettingsFrom(runtime.bots),
  );
  const botDecision = enforceBotDecision(
    isLikelyBot(ua) || isConfiguredBot(ua, ip, runtime),
    shadowEvidence,
    runtime.bots,
    env.BOT_ENFORCEMENT === "off",
  );
  const isBot = botDecision.isBot;
  if (botDecision.enforced) requestContext.bot_enforced = true;
  mark("pre-normalize");
  const normalizedInput = normalizeClickInput({
    url: requestUrl,
    headers: input.headers,
    cf: input.cf,
    ip: ip === "0.0.0.0" ? undefined : ip,
    isBot,
    campaignAliases: entryCampaignCfg?.inboundAliases,
    sourceAliases: live
      ? live.sourceAliases
      : await loadSourceInboundAliases(env.DOMAIN_CONFIG_CACHE, entryCampaignCfg?.defaultSourceId, env.DB),
    globalAliases: Object.fromEntries(
      INBOUND_PARAMETER_KEYS.map((key) => [key, (runtime.main.aliases as Record<string, string>)[key] ?? ""]),
    ),
    sourceFallback: normalizeSourceId(entryPayload.sourceId) || normalizeSourceId(entryCampaignCfg?.defaultSourceId),
  });
  if (normalizedInput.warnings.length)
    console.warn({ event: "click_input_unavailable", reasons: normalizedInput.warnings });
  const sourceId = normalizeSourceId(normalizedInput.canonical.source);
  const subId = normalizedInput.canonical.sub_id_1;
  // B 阶段：把 IP 信誉投影进 Flow 过滤器输入；unclassified/功能关闭 → 不注入（过滤器行 unavailable，fail-closed）。
  const availableValue = (value: string) => ({ state: "available" as const, value });
  // Publish computed Bot evidence before filters read the request projection.
  if (shadowEvidence.reasons.length) requestContext.bot_reason = shadowEvidence.reasons;
  requestContext.bot_score = shadowEvidence.score;
  // #A/B：把服务版本（version_metadata tag）投影进 requestContext，A/B 期间日志/AE 可见每击版本。
  const _cfVm = env.CF_VERSION_METADATA;
  if (_cfVm) {
    requestContext.v = _cfVm.tag || _cfVm.id.slice(0, 8);
    c.res.headers.set("x-cf-version", String(requestContext.v));
  }
  const requestValues = { ...normalizedInput.values, ...requestFilterValues(requestContext) };
  const flowInput: NormalizedClickInput =
    ipReputation && ipReputation.ipClass !== "unclassified" && !ipReputationSettings.observeOnly
      ? {
          ...normalizedInput,
          values: {
            ...requestValues,
            ip_class: availableValue(ipReputation.ipClass),
            proxy: availableValue(String(ipReputation.proxy)),
          },
        }
      : { ...normalizedInput, values: requestValues };
  // Forwarded Click API requests carry the forwarding server TLS, not the visitor TLS.
  if (!input.ip) {
    const tlsLite = await tlsLiteV1(requestContext);
    if (tlsLite) requestContext.tls_lite = tlsLite;
  }
  const availableText = (key: string) => {
    const v = normalizedInput.values[key];
    return v?.state === "available" ? v.value : "";
  };
  const resolvedDeviceModel =
    typeof requestContext.deviceModel === "string" && requestContext.deviceModel
      ? requestContext.deviceModel
      : availableText("device_model");
  if (resolvedDeviceModel && !requestContext.deviceModel) requestContext.deviceModel = resolvedDeviceModel;

  const osVersionVal = availableText("os_version");
  const browserVersionVal = availableText("browser_version");
  const siteVal = availableText("site");
  const externalIdVal = normalizedInput.canonical.external_id;
  const adCampaignIdVal = normalizedInput.canonical.ad_campaign_id;
  const creativeIdVal = normalizedInput.canonical.creative_id;
  const currencyVal = normalizedInput.canonical.currency;

  let collection = {
    subIds: Array.from(
      { length: 10 },
      (_, i) => normalizedInput.canonical[`sub_id_${i + 1}` as keyof typeof normalizedInput.canonical] ?? "",
    ),
    requestContext,
    ipScore: ipReputation?.score ?? 0,
    context: {
      userAgent: ua.slice(0, 512),
      keyword: normalizedInput.canonical.keyword,
      searchEngine: dims.searchEngine,
      searchEngineSource:
        requestUrl.searchParams.has("se") ||
        requestUrl.searchParams.has("search_engine") ||
        requestUrl.searchParams.has("se_referrer")
          ? "client_asserted"
          : "referrer",
      xRequestedWith: header("x-requested-with").slice(0, 256),
      clickContextStatus: "not_enabled",
      ...(osVersionVal ? { osVersion: osVersionVal } : {}),
      ...(browserVersionVal ? { browserVersion: browserVersionVal } : {}),
      ...(siteVal ? { site: siteVal } : {}),
      inboundUrl: requestUrl.toString().slice(0, 1024),
      ...(externalIdVal ? { externalId: externalIdVal } : {}),
      ...(adCampaignIdVal ? { adCampaignId: adCampaignIdVal } : {}),
      ...(creativeIdVal ? { creativeId: creativeIdVal } : {}),
      ...(currencyVal ? { currency: currencyVal } : {}),
      // Worker version (CF_VERSION_METADATA) to compare latency and bot rates per release.
      ...(env.CF_VERSION_METADATA?.id ? { workerVersion: env.CF_VERSION_METADATA.id } : {}),
    },
  };
  const keyword = normalizedInput.canonical.keyword;
  const clickCost = resolveClickCost(entryCampaignCfg, runtime, requestUrl, normalizedInput, { isBot });
  // #102：Uniqueness filter 需要判重结果——判重本身与 flow 选择无关，故提前到决策前。
  //   privacy.allowCollectingData=false → 不产生统计口径，判重按「新访客」处理（不写 DO 指纹）。
  //   DO 异常时不额外处理：与旧行为一致，由 isUnique 自身语义决定。
  type UniqueStub = VisitorBundleStub & {
    selectVisitorFlow(input: VisitorBindingRequest): Promise<VisitorBindingResult>;
    isUnique(
      ip: string,
      ua: string,
      opts?: { ttlMs?: number; bindVisitors?: "s" | "sl" | "slo"; landingId?: string; offerId?: string },
    ): Promise<{ isUnique: boolean; dupe: string }>;
    // #347 stream 层（可选方法）：单 RPC 批判定（campaign+候选 flow 复合键）。旧 DO 类/测试替身
    // 可能只有 isUnique——按能力探测回退，保持既有 campaign 层行为兼容（设计 §3 回滚路径）。
    isUniqueBatch?(
      ip: string,
      ua: string,
      opts?: {
        ttlMs?: number;
        bindVisitors?: "s" | "sl" | "slo";
        landingId?: string;
        offerId?: string;
        flows?: string[];
      },
    ): Promise<{ isUnique: boolean; dupe: string; perFlow: Record<string, boolean> }>;
    // 选中 flow 后的 stream 首见写回（调用方以 waitUntil 异步执行，不加响应延迟）。
    markFlowSeen?(flowId: string, ip: string, ua: string, opts?: { ttlMs?: number }): Promise<void>;
    // Limit clicks: atomic cap reservation (optional so older DO classes and test doubles keep working).
    reserveFlowClick?(input: FlowCapBatchRequest): Promise<FlowCapResult>;
    // Limit clicks: symmetric refund of a reserved receipt (optional so older DO classes keep working).
    releaseFlowClick?(input: FlowCapReleaseRequest): Promise<{ released: boolean }>;
  };
  // #347 Phase 2：global 层 DO stub（GLOBAL_UNIQUE_DO.get(idFromName(globalShardName))）。
  type GlobalUniqueShardStub = {
    isUnique(ip: string, ua: string, opts?: { ttlMs?: number }): Promise<{ isUnique: boolean }>;
  };
  let unique = true;
  // #347：entry campaign 候选 flow 的 stream 判定结果（未走批判定时为空 → d5 记 0，不伪造）。
  let streamPerFlow: Record<string, boolean> = {};
  // #347 Phase 2：global 层判定值。null = 该层不可用（GLOBAL_UNIQUE_DO 缺失或 RPC 失败），
  // 不得以 false 冒充「不唯一」；privacy 关闭时保持 null（整层不判）。
  let globalUnique: boolean | null = null;
  let globalUniquePromise: Promise<boolean | null> = Promise.resolve(null);
  let globalUniqueResolved = false;
  const resolveGlobalUnique = async (): Promise<boolean | null> => {
    if (!globalUniqueResolved) {
      globalUniqueResolved = true;
      globalUnique = await globalUniquePromise;
    }
    return globalUnique;
  };
  let uniqueStub: UniqueStub | null = null;
  // #135：TTL/bindVisitors 按 campaign 快照配置（旧快照无字段 → undefined → DO 回退默认窗口）。
  // sl/slo 的旧判重维度仍取签发时 payload 值；这不是 visitor 目标绑定。
  const bindVisitors =
    entryCampaignCfg?.bindVisitors === "sl" || entryCampaignCfg?.bindVisitors === "slo"
      ? entryCampaignCfg.bindVisitors
      : undefined;
  const ttlMs =
    entryCampaignCfg?.cookiesTtl && entryCampaignCfg.cookiesTtl > 0 ? entryCampaignCfg.cookiesTtl * 1000 : undefined;
  // side-effect 授权在同一请求内可能被多次需要（entry + 选中 flow + parent），按 campaignId memoize，
  // 避免同一次点击重复跨区读 D1（每次 ~170ms）。
  const sideEffectControlsMemo = new Map<string, Promise<DeliverySideEffectControls>>();
  const sideEffectControlsFor = (campaignId: string) => {
    let pending = sideEffectControlsMemo.get(campaignId);
    if (!pending) {
      pending = timed(timingOn, c, "d1-side-effects", () => loadDeliverySideEffectControlsCached(env, campaignId));
      sideEffectControlsMemo.set(campaignId, pending);
    }
    return pending;
  };
  let cookieState: UniquenessCookieState = { c: {}, o: {}, f: {} };
  let shortCircuitedByCookie = false;
  // #1033 点击收集闸门：只要隐私允许采集（privacyCollectionAllowed && entryDeliveryControls?.privacy !== false）
  // 且非 dryRun，即使 edge/cookie-only 跳过 UNIQUE_DO（uniqueStub === null），依然正常写 AE。
  const canCollectClick = !options.dryRun && privacyCollectionAllowed && entryDeliveryControls?.privacy !== false;
  // Uniqueness feeds Campaign-wide filters: only global privacy can suppress it, never one Flow's collect flag.
  if (canCollectClick) {
    const visitorShard = visitorShardName(entryPayload.campaignId, String(requestContext.colo ?? ""), env.UNIQUE_SCOPE);
    const stub =
      parallelUniqueStub ??
      (canSkipUniquenessDo
        ? null
        : (env.UNIQUE_DO.get(env.UNIQUE_DO.idFromName(visitorShard)) as unknown as UniqueStub));
    uniqueStub = stub;
    const activeFlowIds = entryActiveFlowIds;
    // P2 Cookie-first 短路：未开启 bindVisitors 且带有合法签名 `uc` Cookie 且命中当前 Campaign + 全部候选 active flows 时，
    // Worker 在边缘 0ms 判定 repeat（isUnique=false），彻底免去 UNIQUE_DO 与 GLOBAL_UNIQUE_DO RPC 往返。
    if (preShortCircuitedByCookie) {
      cookieState = preEvaluatedCookieState ?? { c: {}, o: {}, f: {} };
      shortCircuitedByCookie = true;
      unique = false;
      streamPerFlow = preCookiePerFlow;
      globalUnique = false;
      globalUniqueResolved = true;
      collectClickSpan(c, "unique-src:cookie", 0);
    } else if (!bindVisitors && env.CLICK_TOKEN_SECRET && !parallelUniqueTask) {
      const parsedCookie = preEvaluatedCookieState
        ? { valid: true as const, state: preEvaluatedCookieState }
        : await readUniquenessCookie(header("cookie"), env.CLICK_TOKEN_SECRET, env.CLICK_TOKEN_SECRET_PREVIOUS);
      if (parsedCookie.valid) {
        cookieState = parsedCookie.state;
        const evalCookie = evaluateUniquenessCookie(
          cookieState,
          entryPayload.campaignId,
          activeFlowIds,
          entryPayload.offerId && entryPayload.offerId !== "" ? entryPayload.offerId : undefined,
        );
        if (evalCookie.hitAll) {
          shortCircuitedByCookie = true;
          unique = false;
          streamPerFlow = evalCookie.perFlow;
          globalUnique = false;
          globalUniqueResolved = true;
          collectClickSpan(c, "unique-src:cookie", 0);
        }
      }
    }
    if (!shortCircuitedByCookie) {
      if (canSkipUniquenessDo) {
        // 纯 Cookie 判重模式（0 DO 子请求）：Cookie 未命中即为新访客（unique=true），响应头会签发 uc Cookie。
        // 不再向 UNIQUE_DO / GLOBAL_UNIQUE_DO 发起任何 RPC，彻底省掉每击 2 次 DO 子请求与行写。
        // 注意：未调用 GLOBAL_UNIQUE_DO 时 globalUnique 保持 null（AE d6=0，不伪造全球层判定）。
        unique = true;
        globalUnique = null;
        globalUniqueResolved = true;
        collectClickSpan(c, "unique-src:cookie-only", 0);
      } else {
        // #455 两层判定（用户 2026-11-24）：本地层已确定「重复」→ 简单路径，不再发起全球层调用；
        // 只有本地判「新」（跨 colo 是否见过不确定）才走复杂流程核对全球层。
        // binding 缺失或 RPC 异常 → globalUnique=null（不可用），不冒充「不唯一」。
        const checkGlobalUnique = (): Promise<boolean | null> =>
          env.GLOBAL_UNIQUE_DO
            ? (
                env.GLOBAL_UNIQUE_DO.get(
                  env.GLOBAL_UNIQUE_DO.idFromName(
                    globalShardName(ip, ua, String(requestContext.colo ?? ""), env.UNIQUE_SCOPE),
                  ),
                ) as unknown as GlobalUniqueShardStub
              )
                .isUnique(ip, ua, { ttlMs })
                .then((result) => result.isUnique)
                .catch(() => null)
            : Promise.resolve(null);
        if (parallelUniqueTask) {
          mark("pre-uniqueness");
          const resolved = await parallelUniqueTask;
          if (resolved?.batch) {
            unique = resolved.batch.isUnique;
            streamPerFlow = resolved.batch.perFlow;
          } else if (resolved?.single) {
            unique = resolved.single.isUnique;
          }
        } else if (stub && typeof stub.isUniqueBatch === "function") {
          mark("pre-uniqueness");
          const batch = await timed(timingOn, c, "unique-batch", () =>
            stub.isUniqueBatch!(ip, ua, {
              ttlMs,
              bindVisitors,
              landingId: bindVisitors ? entryPayload.landingId : undefined,
              offerId: bindVisitors === "slo" ? entryPayload.offerId : undefined,
              flows: activeFlowIds,
            }),
          );
          unique = batch.isUnique;
          streamPerFlow = batch.perFlow;
        } else if (stub) {
          unique = (
            await timed(timingOn, c, "unique-single", () =>
              stub.isUnique(ip, ua, {
                ttlMs,
                bindVisitors,
                landingId: bindVisitors ? entryPayload.landingId : undefined,
                offerId: bindVisitors === "slo" ? entryPayload.offerId : undefined,
              }),
            )
          ).isUnique;
        }
        globalUniquePromise = unique ? timed(timingOn, c, "global-unique", checkGlobalUnique) : Promise.resolve(false);
      }
    }
  }
  mark("post-uniqueness");
  // 解析移动运营商与访客码：这两个是 async KV/SHA 读取，值不影响与本请求的判定（uniqueness/flow/容量）。
  // #fix #765：必须在此之后（unique task 已消费）再 await，避免给预先启动的 parallelUniqueTask 的
  // 拒绝值空出一个 Vitest 未处理拒绝窗口（visitor-binding `storage unavailable` 单测复现）。
  const carrierWaitStart =
    carrierSettledAt === undefined && (entryUsesOperatorFilter || (!hasExecutionCtx && ipReputationSettings.enabled))
      ? performance.now()
      : undefined;
  const [mobileCarrier, visitorCode] = await Promise.all([mobileCarrierTask, visitorCodeTask]);
  if (carrierWaitStart !== undefined && carrierSettledAt !== undefined) {
    carrierWaitMs = Math.max(0, Math.round(carrierSettledAt - carrierWaitStart));
  }
  if (mobileCarrier && !requestContext.mobileOperator) requestContext.mobileOperator = mobileCarrier;
  if (visitorCode && !(collection.context as Record<string, unknown>).visitorCode)
    (collection.context as Record<string, unknown>).visitorCode = visitorCode;
  let identityPromise: ReturnType<typeof visitorIdentity> | undefined;
  const identity = () =>
    (identityPromise ??= visitorIdentity(header("cookie"), env.CLICK_TOKEN_SECRET, env.CLICK_TOKEN_SECRET_PREVIOUS));
  // Limit clicks: the AE count in the filter is eventually consistent, so concurrent clicks can all read the
  // same stale value. Before committing to a capped Flow, reserve a slot atomically in the campaign's
  // UniqueShard; a denied reservation means the cap is reached. RPC failure falls back to the AE decision.
  // Hard bound on cap re-selections per click, independent of `capped` growth, so the hot path cannot loop.
  const MAX_CAP_RESELECTIONS = 8;
  const flowCapReached = async (
    campaignId: string,
    flow: FlowConfig,
    usedDegradedCounts = false,
  ): Promise<{ reached: boolean; reservationId: string | null }> => {
    // 模拟点击不占真实 Flow 名额：上限按“未满”继续评估，结果只用于展示。
    if (options.dryRun) return { reached: false, reservationId: null };
    const parsed = parseFlowFilters(flow.filters);
    // Under OR a full cap is only one alternative (another row may still admit the Flow): keep the AE decision.
    if (!parsed.ok || parsed.config.mode === "OR") return { reached: false, reservationId: null };
    const rows = parsed.config.rows.filter(
      (row) => row.type === "limit_clicks" && row.mode !== "IS_NOT" && row.values.length > 0,
    );
    if (!rows.length) return { reached: false, reservationId: null };
    // 容量计数按 (campaignId, flowId) 分片，避免多条限流 Flow 共用单 Campaign DO 造成热点。
    // #664 H3：显式 locationHint=wnam 与 D1 主库同区，减少跨洲 DO 创建与调度延迟。
    const capShardName = `cap:${campaignId}:${flow.flowId}`;
    const stub = env.UNIQUE_DO
      ? (env.UNIQUE_DO.get(env.UNIQUE_DO.idFromName(capShardName), { locationHint: "wnam" }) as unknown as UniqueStub)
      : null;
    if (!stub || typeof stub.reserveFlowClick !== "function") {
      return { reached: usedDegradedCounts, reservationId: null };
    }
    const caps = rows
      .map((row) => ({ window: row.window ?? "rolling_24h", limit: Number(row.values[0]) }))
      .filter((cap) => Number.isSafeInteger(cap.limit) && cap.limit >= 1);
    if (!caps.length) return { reached: false, reservationId: null };
    const capMemoTtl = hasExecutionCtx ? flowCapExhaustedMemoMs(env) : 0;
    const capMemoKey = `${campaignId}:${flow.flowId}:${caps.map((cap) => `${cap.window}=${cap.limit}`).join(",")}`;
    if (capMemoTtl > 0) {
      const exhaustedAt = flowCapExhaustedMemo.get(capMemoKey);
      if (exhaustedAt !== undefined && Date.now() - exhaustedAt <= capMemoTtl) {
        return { reached: true, reservationId: null };
      }
    }
    try {
      // One all-or-nothing RPC for every cap row: no per-row round-trips, no slot leak when a later row is full.
      // admitted 时把 reservationId（可退还凭据）一路带出 selectFlow，供「转走/下游失败」路径退还。
      const reservation = await stub.reserveFlowClick({ flowId: flow.flowId, caps });
      if (!reservation.admitted && capMemoTtl > 0) {
        if (flowCapExhaustedMemo.size >= FLOW_CAP_EXHAUSTED_MEMO_MAX) {
          const oldest = flowCapExhaustedMemo.keys().next().value;
          if (oldest !== undefined) flowCapExhaustedMemo.delete(oldest);
        }
        flowCapExhaustedMemo.set(capMemoKey, Date.now());
      }
      return {
        reached: !reservation.admitted,
        reservationId: reservation.admitted ? (reservation.reservationId ?? null) : null,
      };
    } catch (error) {
      console.warn({ event: "flow_cap_unavailable", flowId: flow.flowId, error: String(error) });
      // #1187 D1 F2：DO 预留失败不再只有日志——受限频地写一条 CACHE_AE 遥测（非阻塞、绝不抛出），
      // 供探针/看板发现「限流 Flow 静默断流」；fallback 语义不变（沿用降级计数决定 reached）。
      emitFlowCapUnavailablePoint(env.CACHE_AE, {
        campaignId,
        flowId: flow.flowId,
        reason: "reserve_unavailable",
        at: Date.now(),
      });
      return { reached: usedDegradedCounts, reservationId: null };
    }
  };
  // 中立对称退还：凭据非空且 DO 支持时，把某一 flow 的名额归还。失败只告警（与预留失败同口径，
  // 不致让退还异常反噬点击响应）；同步 await 保证退还先于失败判定/响应落定，紧接的点击即见空余名额。
  const releaseFlowCap = async (campaignId: string, flowId: string, reservationId: string | null): Promise<void> => {
    if (options.dryRun) return;
    if (!reservationId || !flowId) return;
    clearFlowCapExhaustedFor(campaignId, flowId);
    // 退还名额必须命中与 reserveFlowClick 相同的 flow cap 分片 DO。
    const capShardName = `cap:${campaignId}:${flowId}`;
    const stub = env.UNIQUE_DO
      ? (env.UNIQUE_DO.get(env.UNIQUE_DO.idFromName(capShardName), { locationHint: "wnam" }) as unknown as UniqueStub)
      : null;
    if (!stub || typeof stub.releaseFlowClick !== "function") return;
    try {
      await stub.releaseFlowClick({ flowId, reservationId });
    } catch (error) {
      console.warn({ event: "flow_cap_release_unavailable", flowId, error: String(error) });
      // #1187 D1 F2：退还失败同样提升为 AE 遥测；仍只告警+吞错，不让退还异常反噬点击响应。
      emitFlowCapUnavailablePoint(env.CACHE_AE, {
        campaignId,
        flowId,
        reason: "release_unavailable",
        at: Date.now(),
      });
    }
  };
  // visitor_revisited：从签名判重 Cookie 的最近访问历史（campaign/offer → 最近访问秒）构造过滤输入；
  // 无任何历史（未解析到 cookie）→ undefined，规则按 unavailable 安全处理（不命中）。
  const cookieRecentVisits: FlowRecentVisits | undefined = (() => {
    const state = preEvaluatedCookieState ?? cookieState;
    if (!state || (Object.keys(state.c).length === 0 && Object.keys(state.o).length === 0)) return undefined;
    const nowSec = Math.floor(Date.now() / 1000);
    const campaigns: Record<string, number> = {};
    const offers: Record<string, number> = {};
    for (const [k, v] of Object.entries(state.c)) if (v.x > nowSec) campaigns[k] = v.t;
    for (const [k, v] of Object.entries(state.o)) if (v.x > nowSec) offers[k] = v.t;
    return { campaigns, offers };
  })();

  const historyAuthorized = (controls: DeliverySideEffectControls | null, flow?: FlowConfig) =>
    controls?.status === "ok" &&
    controls.privacy === true &&
    controls.cookies === true &&
    !!flow &&
    controls.collectingFlowIds?.includes(flow.flowId) === true;
  const selectFlow = async (
    payload: Ct3TokenPayload,
    campaignCfg: CampaignConfig | null,
    flows: FlowConfig[],
    tokenOffer: OfferRecord | null,
    // #1510：bundle 代次应绑定到本次 Campaign 自己的 config 读取（入口=configReads；
    // transfer 目标=该目标自己的 reads）；undefined=沿用入口 configReads。
    bundleEpoch?: string | null,
    depth = 0,
    capped: ReadonlySet<string> = new Set(),
  ): Promise<{
    payload: Ct3TokenPayload;
    campaignCfg: CampaignConfig | null;
    flows: FlowConfig[];
    tokenOffer: OfferRecord | null;
    boundFlow: FlowConfig | undefined;
    selectedFlow: FlowConfig | undefined;
    capReservationId: string | null;
    historyAllowed: boolean;
    kernelRoute: { flagSource: "flagship" | "fallback"; bundleSource: "memo" | "kv" | "compiled" } | null;
  }> => {
    const boundFlow = payload.flowId ? flows.find((f) => f.flowId === payload.flowId) : undefined;
    // Phase 3 灰度接管：仅当 CLICK_KERNEL_MODE=canary 且命中 CLICK_KERNEL_CANARY_CAMPAIGNS 时，
    // 走 0-D1/0-AE 纯核 click-kernel 裁决（跳过复杂多轨兼容分支），同时保留后续容灾与退还语义。
    // #1510：liveConfig 已在 config 阶段就绪；L0 miss 时本地编译 bundle（<1ms），不再在 select-flow 内等冷 KV。
    if (!boundFlow && !capped.size && !payload.flowId) {
      const canary = await trySelectFlowWithClickKernelFromKv({
        env,
        kv: env.DOMAIN_CONFIG_CACHE,
        epoch: bundleEpoch === undefined ? resolveBundleEpochFromConfigReads(configReads) : bundleEpoch,
        campaignId: payload.campaignId,
        clickId,
        liveConfig: liveConfigsByCampaign.get(payload.campaignId) ?? live,
        input: normalizedInput,
        flows,
        filterDeps: { unique, recentVisits: cookieRecentVisits, env: c.env },
        flagshipContext: {
          host: new URL(c.req.url).hostname,
          country:
            normalizedInput.values.country?.state === "available" ? normalizedInput.values.country.value : undefined,
        },
      });
      if (canary) {
        collectClickSpan(c, `kernel:canary:${canary.bundleSource}:${canary.flagSource}`, 0);
        return {
          payload,
          campaignCfg,
          flows,
          tokenOffer,
          boundFlow,
          selectedFlow: canary.selectedFlow,
          capReservationId: null,
          historyAllowed: canary.selectedFlow?.collectClicks !== false,
          kernelRoute: { flagSource: canary.flagSource, bundleSource: canary.bundleSource },
        };
      }
    }
    const lifetimeFlows = flows
      .filter((flow) => {
        if (flow.state !== "active" || flow.isDefault === 1) return false;
        const parsed = parseFlowFilters(flow.filters);
        return (
          parsed.ok &&
          parsed.config.rows.some(
            (row) => row.type === "limit_clicks" && row.window === "all_time" && row.values.length > 0,
          )
        );
      })
      .map((flow) => ({ flowId: flow.flowId, createdAt: flow.createdAt ?? "" }));
    // P1-b: 启用 5s 缓存 + 短超时（≤60ms）+ 计数不可用时降级放行（由 DO reserveFlowClick 兜底硬容量）。
    const hasLimitClicksFlows = flows.some((flow) => {
      if (flow.state !== "active" || flow.isDefault === 1) return false;
      const parsed = parseFlowFilters(flow.filters);
      return parsed.ok && parsed.config.rows.some((row) => row.type === "limit_clicks" && row.values.length);
    });
    const rawFlowClickCounts = hasLimitClicksFlows
      ? await fetchFlowClickCounts(env, payload.campaignId, {
          bypassCache: false,
          deadlineMs: hasExecutionCtx ? 60 : 200,
          allowStaleOnFailure: true,
          warnOnFailure: true,
          lifetimeFlows,
          waitUntil: (task) => {
            try {
              c.executionCtx.waitUntil(task);
            } catch {
              /* app.request tests have no execution context; the promise handles its own errors. */
            }
          },
        })
      : null;
    // 当 AE 计数不可用（rawFlowClickCounts === null）时，仅在 env.UNIQUE_DO 可用且为非 OR 模式的非 IS_NOT limit_clicks 行降级放行（由后续 DO reserveFlowClick 兜底硬容量）；
    // OR 模式不得注入 ZERO_FLOW_CLICKS（flowCapReached 对 OR 不做 DO 兜底），保持返回 null 让 limit_clicks 维持 unavailable，由其他已匹配分支决定；
    // 对 IS_NOT limit_clicks 行或缺少 env.UNIQUE_DO 时同样保持 fail-closed（matchesNormalizedFlow 中 counts 为 null 时 unavailable）。
    const degradedFlowIds = new Set<string>();
    const effectiveCountsForFlow = (f: FlowConfig): FlowClickCountMap | null => {
      if (rawFlowClickCounts !== null) return rawFlowClickCounts;
      if (!env.UNIQUE_DO) return null;
      const parsed = parseFlowFilters(f.filters);
      if (!parsed.ok || parsed.config.mode === "OR") return null;
      const hasIsNotLimit = parsed.config.rows.some(
        (row) => row.type === "limit_clicks" && row.mode === "IS_NOT" && row.values.length > 0,
      );
      if (hasIsNotLimit) return null;
      const hasPositiveLimit = parsed.config.rows.some(
        (row) => row.type === "limit_clicks" && row.mode !== "IS_NOT" && row.values.length > 0,
      );
      if (!hasPositiveLimit) return null;
      degradedFlowIds.add(f.flowId);
      return new Map([[f.flowId, ZERO_FLOW_CLICKS]]);
    };
    const activeMatching = flows
      .filter(
        (f) =>
          f.state === "active" &&
          f.isDefault !== 1 &&
          !capped.has(f.flowId) &&
          matchesNormalizedFlow(f, flowInput, unique, effectiveCountsForFlow(f), cookieRecentVisits, c.env),
      )
      .sort((a, b) => a.position - b.position || a.flowId.localeCompare(b.flowId));
    const forcedFlow = activeMatching.find((f) => f.isDefault === 2);
    const defaultFlow = flows.find((f) => f.isDefault === 1 && f.state === "active");
    const regulars = activeMatching.filter((f) => f.isDefault === 0);
    // #103：Regular 组抽签按 campaign.flow_rotation 档位（对齐 Keitaro streams.html「Split-testing」）：
    //   sequential = split-testing off——按 position 从前到后取第一个命中（确定性首位优先）；
    //   random     = 等权随机（忽略 weight）；
    //   weighted   = 现逻辑（默认）。旧 campaign KV 快照无 flowRotation 字段 → weighted（回归不破）。
    const rotation = campaignCfg?.flowRotation ?? "weighted";
    let sideEffectControls: DeliverySideEffectControls | null = null;
    const hasV2 = flows.some((flow) => flow.flowDeliveryVersion === 2);
    if (hasV2) {
      try {
        // Filter evaluation may await other services; renew authorization immediately before affinity writes.
        sideEffectControls = await sideEffectControlsFor(payload.campaignId);
      } catch (error) {
        routingStorageUnavailable = true;
        throw error;
      }
    }
    // #622 三态：只有完整「ok」结果能授权该 flow 的 affinity 写入；empty（无 collecting flow）/partial
    // （查询不完整）都不得据此创建浏览器绑定——部分失败保守降级为不绑定，绝不把已知子集当精准成功。
    const bindingAllowed = (flow: FlowConfig) =>
      flow.flowDeliveryVersion !== 2 ||
      (sideEffectControls?.status === "ok" && sideEffectControls.collectingFlowIds.includes(flow.flowId));
    const bindingEnabled =
      !payload.flowId &&
      !forcedFlow &&
      uniqueStub &&
      runtime.main.trackingCookies &&
      (sideEffectControls === null || sideEffectControls === undefined || sideEffectControls.status !== "partial") &&
      sideEffectControls?.privacy !== false &&
      sideEffectControls?.cookies !== false &&
      (campaignCfg?.bindVisitors === "s" ||
        campaignCfg?.bindVisitors === "sl" ||
        campaignCfg?.bindVisitors === "slo") &&
      rotation === "weighted" &&
      campaignCfg.bindingGeneration &&
      campaignCfg.campaignId === payload.campaignId;
    const rotationPool = bindingEnabled ? regulars.filter((flow) => flow.campaignId === payload.campaignId) : regulars;
    const pickedRegular =
      rotation === "sequential"
        ? (rotationPool[0] ?? null) // activeMatching 已按 position 升序稳定排序
        : rotation === "random"
          ? pickRandom(rotationPool, clickId)
          : pickWeighted(rotationPool, clickId);
    let selectedRegular = pickedRegular;
    if (
      bindingEnabled &&
      uniqueStub &&
      campaignCfg?.bindingGeneration &&
      (!pickedRegular || bindingAllowed(pickedRegular))
    ) {
      // Refuse an unavailable new weighted candidate before the RPC can persist a browser binding.
      if (pickedRegular && flowRuntimeUnavailable(pickedRegular)) throw new Error("Flow unavailable");
      const browser = await identity();
      const ttlSeconds = bindingTtlSeconds(campaignCfg.cookiesTtl);
      // Existing bindings bypass filters/weights, but never state/type/ownership or executable-mode checks.
      const eligible = flows.filter(
        (flow) =>
          flow.campaignId === payload.campaignId &&
          flow.state === "active" &&
          flow.isDefault === 0 &&
          !capped.has(flow.flowId) &&
          bindingAllowed(flow) &&
          !flowRuntimeUnavailable(flow),
      );
      const bindingStub =
        payload.campaignId === entryPayload.campaignId
          ? uniqueStub
          : (env.UNIQUE_DO.get(
              env.UNIQUE_DO.idFromName(
                visitorShardName(payload.campaignId, String(requestContext.colo ?? ""), env.UNIQUE_SCOPE),
              ),
            ) as unknown as UniqueStub);
      // 闭包里会丢失外层 narrowing，先把已判真的 generation 取成常量。
      const bindingGeneration = campaignCfg.bindingGeneration;
      const result = await timed(timingOn, c, "do-visitor-binding", () =>
        bindingStub.selectVisitorFlow({
          visitorKey: browser.visitorKey,
          generation: bindingGeneration,
          eligibleFlowIds: eligible.map((flow) => flow.flowId),
          newFlowId: pickedRegular?.flowId ?? null,
          ttlSeconds,
        }),
      );
      selectedRegular = eligible.find((flow) => flow.flowId === result.flowId) ?? null;
      if (selectedRegular && privacyCollectionAllowed)
        c.header("Set-Cookie", visitorCookie(browser.token), { append: true });
    }
    const selectedFlow =
      (boundFlow?.state === "active" ? boundFlow : undefined) ?? forcedFlow ?? selectedRegular ?? defaultFlow;
    if (selectedFlow && flowRuntimeUnavailable(selectedFlow)) throw new Error("Flow unavailable");
    // Token-pinned Flows bypass filters (and therefore caps); others re-select without a Flow whose cap is full.
    let capReservationId: string | null = null;
    if (
      selectedFlow &&
      selectedFlow !== boundFlow &&
      selectedFlow.isDefault !== 1 &&
      depth < MAX_CAP_RESELECTIONS &&
      !capped.has(selectedFlow.flowId)
    ) {
      const cap = await flowCapReached(payload.campaignId, selectedFlow, degradedFlowIds.has(selectedFlow.flowId));
      if (cap.reached) {
        return selectFlow(
          payload,
          campaignCfg,
          flows,
          tokenOffer,
          bundleEpoch,
          depth + 1,
          new Set([...capped, selectedFlow.flowId]),
        );
      }
      // 选中 flow 且未撞上限：保留凭据，随 Selection 带出，供「转走成功/下游失败」时对称退还。
      capReservationId = cap.reservationId;
    }
    const historyAllowed =
      selectedFlow?.collectClicks !== false && (!hasV2 || historyAuthorized(sideEffectControls, selectedFlow));
    return {
      payload,
      campaignCfg,
      flows,
      tokenOffer,
      boundFlow,
      selectedFlow,
      capReservationId,
      historyAllowed,
      kernelRoute: null,
    };
  };
  type Selection = Awaited<ReturnType<typeof selectFlow>>;
  let parents: readonly Selection[] = [];
  const decision = (value: Selection): CampaignTransferDecision<Selection> => {
    const target = resolveFlowTarget(value.selectedFlow ?? {}, requestUrl.toString());
    if (target.mode === "action" && target.actionType === "send_to_campaign") {
      parents = [...parents, value];
      return { kind: "transfer", targetCampaignId: value.selectedFlow?.actionPayload ?? "" };
    }
    return { kind: "terminal", value };
  };
  let routingStorageUnavailable = false;
  let terminal: Selection;
  let entryKernelRoute: Selection["kernelRoute"];
  // 转走链上的每个父 flow 名额在「转走决定」落定后即对称退还：父 flow 只把点击转走、绝不落地，
  // 其预留不应占上限（无论终端成败）。同步 await 保证退还先于失败判定/响应，紧接的点击即见空余名额。
  const releaseTransferredReservations = async (): Promise<void> => {
    for (const parent of parents) {
      await releaseFlowCap(parent.payload.campaignId, parent.selectedFlow?.flowId ?? "", parent.capReservationId);
    }
  };
  try {
    mark("pre-select-flow");
    const first = await timed(timingOn, c, "select-flow", () =>
      selectFlow(entryPayload, entryCampaignCfg, entryFlows, entryTokenOffer),
    );
    entryKernelRoute = first.kernelRoute;
    mark("pre-transfers");
    const traversal = await timed(timingOn, c, "transfers", () =>
      followCampaignTransfers(
        env.DB,
        {
          root: {
            entryCampaignId: entryPayload.campaignId,
            clickId,
            sourceId,
            cost: clickCost,
            macros: normalizedInput.canonical,
          },
          initialDecision: decision(first),
        },
        async (campaignId) => {
          let current: LiveConfig;
          const reads: ConfigCacheReads = {};
          transferReads.push(reads);
          try {
            current = await readLiveClickConfigCached(
              env,
              campaignId,
              "replica",
              undefined,
              (source) => {
                transferConfigSources.push(source);
              },
              cacheBase,
              defer,
              observeConfig(reads),
            );
          } catch {
            routingStorageUnavailable = true;
            throw new Error("Live routing storage unavailable");
          }
          if (!current) return null;
          liveConfigsByCampaign.set(campaignId, current);
          const { campaignConfig: campaignCfg, flows } = current;
          const tokenOffer = null;
          if (!campaignCfg || campaignCfg.campaignId !== campaignId || campaignCfg.state !== "active") return null;
          const transferBlock = matchBlockingRule(
            {
              listMode: campaignCfg.listMode ?? "blacklist",
              blacklist: campaignCfg.blacklist ?? [],
              whitelist: campaignCfg.whitelist ?? [],
            },
            { ip, country: dims.country, ua, referrer: dims.referrer, ipClass: ipClassForRules },
          );
          if (transferBlock) {
            // 转走目标被名单拦截时与 entry 拦截同口径记账（独立 blocked index）。
            recordBlockedClick(
              campaignId,
              transferBlock.value ? `${transferBlock.type}:${transferBlock.value}` : "whitelist_gate",
            );
            return null;
          }
          return decision(
            await selectFlow(
              {
                ...entryPayload,
                campaignId,
                flowId: "",
                landingId: "",
                offerId: String(current.campaign.default_offer_id ?? ""),
                sourceId,
              },
              campaignCfg,
              flows,
              tokenOffer,
              resolveBundleEpochFromConfigReads(reads),
            ),
          );
        },
      ),
    );
    if (!traversal.ok) {
      await releaseTransferredReservations();
      const status = traversal.reason === "storage_unavailable" || routingStorageUnavailable ? 503 : 404;
      recordClickSystemLog({
        category: "click_404",
        action: status === 503 ? "storage_unavailable" : "not_found",
        status,
        error: `Flow transfer failed: ${traversal.reason}`,
        campaignId: entryPayload.campaignId,
      });
      return c.json({ ok: false, status }, status);
    }
    terminal = traversal.value;
    // 转走链已完整收敛：父 flow 名额立即退还；终端 flow 名额保留，仅在后续下游失败时退还。
    await releaseTransferredReservations();
  } catch {
    await releaseTransferredReservations();
    const status = routingStorageUnavailable ? 503 : 404;
    recordClickSystemLog({
      category: "click_404",
      action: status === 503 ? "storage_unavailable" : "not_found",
      status,
      error: "Flow traversal error",
      campaignId: entryPayload.campaignId,
    });
    return c.json({ ok: false, status }, status);
  }
  const { payload, campaignCfg, tokenOffer, boundFlow, selectedFlow, kernelRoute } = terminal;
  // A/B 可观测：把本次内核裁决的来源（flagship/fallback、memo/kv/compiled）写入 AE context，
  // 否则 kernel 命中路径无法按变体/来源拆分指标。非 kernel 路径展开为空对象，不改变既有 AE 结构。
  const kernelRouteContextOf = (route: Selection["kernelRoute"]): Record<string, string> =>
    route ? { kernelFlagSource: route.flagSource, kernelBundleSource: route.bundleSource } : {};
  // terminal 自身命中 kernel 用自身；否则回落到入口内核裁决（canary 选出的 send_to_campaign 转走链）。
  const kernelRouteContext = kernelRouteContextOf(kernelRoute ?? entryKernelRoute);
  // #664 H4：终端 flow 名额退还收拢到单一 try/finally（默认未交付即退还，只有实际交付前才置 true）。
  const releaseTerminalReservation = () =>
    releaseFlowCap(payload.campaignId, selectedFlow?.flowId ?? "", terminal.capReservationId);
  let terminalDelivered = false;
  try {
    // 补充终端 Flow 报表和 Click API 分类；不影响选流、计费或父级共享点击上下文。
    let isBotFinal = isBot;
    if (!isBotFinal && selectedFlow?.customBotUaPatterns) {
      const flowPatterns = parseFlowBotUaPatterns(selectedFlow.customBotUaPatterns);
      if (flowPatterns.length > 0 && matchesFlowBotUa(ua, flowPatterns)) isBotFinal = true;
    }
    // #347 stream 层数据面：AE d5 只对本批批判定覆盖到的 (entry campaign, flow) 组合给出判定值；
    // 转发链上非 entry campaign 的 flow 未在本次 RPC 判定 → 记 0（不伪造「判新」）。
    const streamUniqueFor = (campaignId: string, flowId: string | null | undefined): number =>
      campaignId === entryPayload.campaignId && flowId && streamPerFlow[flowId] !== undefined
        ? streamPerFlow[flowId]
          ? 1
          : 0
        : 0;
    // 选中 flow 的 stream 首见写回：waitUntil 异步（设计 §3 方案 A 的延迟预算——响应热路径 0 新增跳；
    // 仅对判新的 flow 落 v3 键，repeat/未判定的不写）。无 executionCtx（单测 app.request）时落地为
    // 自吞 promise，语义与 541-547 行 fetchFlowClickCounts 的容错一致。
    if (uniqueStub && !shortCircuitedByCookie && typeof uniqueStub.markFlowSeen === "function") {
      const markFlowSeen = uniqueStub.markFlowSeen.bind(uniqueStub);
      for (const entered of [
        ...parents.map((parent) => ({
          campaignId: parent.payload.campaignId,
          flowId: parent.selectedFlow?.flowId,
        })),
        { campaignId: payload.campaignId, flowId: selectedFlow?.flowId },
      ]) {
        if (entered.campaignId !== entryPayload.campaignId || !entered.flowId || streamPerFlow[entered.flowId] !== true)
          continue;
        const task = markFlowSeen(entered.flowId, ip, ua, { ttlMs }).catch(() => {
          /* 写回失败不阻断响应：下次点击按判新重判（与 DO 异常时旧行为一致）。 */
        });
        try {
          c.executionCtx.waitUntil(task);
        } catch {
          /* 无执行上下文的测试环境：promise 已自吞错误。 */
        }
      }
    }
    let observedParents: readonly Selection[] = [];
    const captureContext = async (
      terminalAllowed = true,
      privacyAllowed = privacyCollectionAllowed,
      parentCampaignIds: readonly string[] = parents
        .filter((parent) => parent.selectedFlow?.collectClicks !== false)
        .map((parent) => parent.payload.campaignId),
    ) => {
      if (!env.CLICK_CONTEXT_DO || !privacyAllowed || !runtime.privacySnapshotConfirmed || !uniqueStub) return;
      // #978 按需降额开关：CLICK_RAW_CONTEXT_MODE=off/sample 可跳过 7 天原始上下文 DO 写入（不影响 90 天归因 putAttribution）。
      if (!shouldCaptureRawClickContext(env, clickId)) return;
      const target = resolveFlowTarget(selectedFlow ?? {}, requestUrl.toString());
      const capturesTerminal =
        terminalAllowed &&
        selectedFlow?.collectClicks !== false &&
        !(target.mode === "action" && ["show_404", "do_nothing"].includes(target.actionType));
      const campaignIds = [...parentCampaignIds, ...(capturesTerminal ? [payload.campaignId] : [])];
      if (campaignIds.length) {
        let status = "unavailable";
        try {
          if (ipReputationSettings.enabled && !ipReputationSettled && hasExecutionCtx) {
            const [rep, carrier] = await Promise.race([
              Promise.all([rawIpdbTask, rawMobileCarrierTask]),
              new Promise<[null, null]>((resolve) => setTimeout(() => resolve([null, null]), 3_000)),
            ]);
            if (rep) Object.assign(collection.requestContext, ipReputationContext(rep));
            if (carrier && !collection.requestContext.mobileOperator)
              collection.requestContext.mobileOperator = carrier;
          }
          const observation = await buildClickContext({
            clickId,
            campaignIds,
            capturedAt: new Date().toISOString(),
            network: collection.requestContext,
            client: collection.context,
            subIds: collection.subIds,
            dimensions: {
              country: dims.country,
              device: isBot ? "bot" : dims.device,
              os: dims.os,
              browser: dims.browser,
              referrer: dims.referrer,
              isBot,
            },
            rawCf: input.cf,
          });
          status = (await timed(timingOn, c, "click-context", () => captureClickContext(env, observation))).status;
        } catch {
          /* Invalid/oversize context never breaks the existing click response. */
        }
        collection = { ...collection, context: { ...collection.context, clickContextStatus: status } };
        if (status !== "captured") console.warn({ event: "click-context-capture", status });
      }
    };
    const loadCurrentParentCampaignIds = async (): Promise<readonly string[] | null> => {
      try {
        let campaignIds: readonly string[] = [];
        // Only emitted parents may retain raw context; current primary authority can remove, never add, scopes.
        for (const parent of observedParents) {
          const controls = await sideEffectControlsFor(parent.payload.campaignId);
          // #622：partial（查询不完整）→ 保守回退，不能把已知子集当精准成功——不捕获该 parent 的原始上下文。
          if (controls.status === "partial") return null;
          // #622：empty（无 collecting flow）→ 该 parent 无副作用作用域可保留，无动作，直接跳过。
          if (controls.status === "empty") continue;
          if (!controls.privacy) return null;
          if (parent.selectedFlow && controls.collectingFlowIds.includes(parent.selectedFlow.flowId))
            campaignIds = [...campaignIds, parent.payload.campaignId];
        }
        return campaignIds;
      } catch {
        return null;
      }
    };
    const captureFailedDeliveryParents = async () => {
      if (
        selectedFlow?.flowDeliveryVersion !== 2 ||
        !env.CLICK_CONTEXT_DO ||
        !runtime.privacySnapshotConfirmed ||
        !uniqueStub ||
        !observedParents.length
      )
        return;
      const campaignIds = await timed(timingOn, c, "parent-campaigns", () => loadCurrentParentCampaignIds());
      if (campaignIds) await timed(timingOn, c, "capture-context", () => captureContext(false, true, campaignIds));
    };
    // Legacy routes keep their original capture point; v2 waits for the runtime's final primary authorization.
    // A1：click-context DO 写入改为 waitUntil 后台执行，不再 await 在 302 主路径上（消 ~150ms 冷分片等待）。
    // 语义取舍：同击 AE 行的 clickContextStatus 不再反映本次 DO 结果（仍异步落 DO、可查）；见 #perf 记录。
    if (selectedFlow?.flowDeliveryVersion !== 2) defer(captureContext().catch(() => {}));
    const entryCost = parents.length ? 0 : clickCost;
    // #347 Phase 2 + P1：有同步消费者（Click API / simulate 的 onDecision）时 await 兑现 globalUnique；
    // 普通 302 跳转（!options.onDecision）不再阻塞等待跨区 GLOBAL_UNIQUE_DO（省 24ms–271ms），改由 waitUntil 后台写 DO，
    // 本击 AE d6 按本地 unique 乐观落位（新访客写入 DO 后，后续点击及全球判重均保持一致）。
    if (options.onDecision) {
      await resolveGlobalUnique();
    } else if (unique && !shortCircuitedByCookie && env.GLOBAL_UNIQUE_DO) {
      globalUnique = true;
      defer(globalUniquePromise.catch(() => null));
    }
    const globalUniqueBit = globalUnique === true ? 1 : 0;
    const appendVisitorHistoryCookie = async (visit: { campaignId: string; offerId?: string; landingId?: string }) => {
      if (
        options.dryRun ||
        !privacyCollectionAllowed ||
        !env.VISITOR_COOKIE_SECRET ||
        runtime.main.trackingCookies !== true ||
        (entryHasV2 && !historyAuthorized(entryDeliveryControls, (parents[0] ?? terminal).selectedFlow)) ||
        !parents.every((parent) => parent.historyAllowed) ||
        !terminal.historyAllowed
      ) {
        return;
      }
      // 历史不参与判重；入口、转走链和最终交付都允许后才读取、解密。
      const visitorHistoryCtx = await readClickVisitorHistory(env, requestUrl, input.headers, {
        allowCollectingData: privacyCollectionAllowed,
        honorGpc: runtime.privacy?.honorGpc,
      });
      if (!visitorHistoryCtx.enabled) return;
      const vhHeader = await buildClickVisitorHistorySetCookie(
        env,
        visitorHistoryCtx,
        visit,
        requestUrl.protocol === "https:",
      );
      if (vhHeader) c.header("Set-Cookie", vhHeader, { append: true });
    };
    const appendUniquenessCookie = async (visit?: { campaignId: string; offerId?: string; landingId?: string }) => {
      if (visit) await appendVisitorHistoryCookie(visit);
      if (
        options.dryRun ||
        !privacyCollectionAllowed ||
        entryDeliveryControls?.privacy === false ||
        shortCircuitedByCookie ||
        !env.CLICK_TOKEN_SECRET
      ) {
        return;
      }
      const nextState = mergeUniquenessState(
        cookieState,
        entryPayload.campaignId,
        selectedFlow?.flowId,
        Math.max(1, Math.round((ttlMs ?? 86_400_000) / 1000)),
        Date.now(),
        entryPayload.offerId && entryPayload.offerId !== "" ? entryPayload.offerId : undefined,
      );
      const cookieHeader = await signUniquenessCookieHeader(nextState, env.CLICK_TOKEN_SECRET);
      if (cookieHeader) c.header("Set-Cookie", cookieHeader, { append: true });
    };
    // Parent/child observations share one root; only the original entry carries cost and uniqueness is never rerun.
    const reportDecision = (
      value: Omit<
        ClickDecisionInfo,
        "clickId" | "unique" | "streamUnique" | "globalUnique" | "isBot" | "cookiesTtlSeconds"
      >,
    ) => {
      const collecting = privacyCollectionAllowed;
      // dryRun 未执行判重（不占 DO）；unique 相关字段一律 null，不伪造“判新”。
      const evaluated = collecting && !options.dryRun;
      // stream 层只对 entry campaign 内、本次批处理判定覆盖到的 flow 给出判定；转发链上非 entry campaign 的
      // flow 未判定 → null（不伪造）。privacy 关闭 → 整层 null。
      const streamUniqueness: boolean | null =
        evaluated && value.campaignId === entryPayload.campaignId && !!value.flowId
          ? (streamPerFlow[value.flowId] ?? null)
          : null;
      options.onDecision?.({
        ...value,
        clickId,
        unique: evaluated ? unique : null,
        streamUnique: streamUniqueness,
        globalUnique: evaluated ? globalUnique : null,
        isBot: isBotFinal,
        cookiesTtlSeconds: campaignCfg?.cookiesTtl ?? null,
      });
      if (!options.dryRun && isClickKernelShadowEnabled(env)) {
        const legacyOutcome =
          value.type === "action" || value.type === "do_nothing"
            ? "action"
            : selectedFlow?.directUrl
              ? "direct"
              : value.offerId
                ? "offer"
                : "not_found";
        defer(
          Promise.resolve().then(() => {
            runClickKernelShadowCompare({
              campaignId: value.campaignId,
              clickId,
              liveConfig: live,
              input: normalizedInput,
              legacy: {
                outcome: legacyOutcome,
                flowId: value.flowId || null,
                offerId: value.offerId || null,
                landingId: value.landingId || null,
                directUrl: selectedFlow?.directUrl ?? null,
                actionType: selectedFlow?.actionType ?? null,
              },
            });
          }),
        );
      }
    };
    if (canCollectClick)
      for (const [index, parent] of parents.entries()) {
        if (parent.selectedFlow?.collectClicks === false) continue;
        writeClick({
          ...collection,
          context: { ...collection.context, ...kernelRouteContextOf(parent.kernelRoute) },
          campaignId: parent.payload.campaignId,
          clickId,
          offerId: "",
          landingId: "",
          flowId: parent.selectedFlow?.flowId ?? "",
          sourceId,
          subId,
          country: dims.country,
          device: isBot ? "bot" : dims.device,
          os: dims.os,
          browser: dims.browser,
          isBot: isBot ? "1" : "0",
          referrer: dims.referrer,
          ts: new Date().toISOString(),
          isUnique: unique ? 1 : 0,
          streamUnique: streamUniqueFor(parent.payload.campaignId, parent.selectedFlow?.flowId),
          globalUnique: globalUniqueBit,
          cost: index === 0 ? clickCost : 0,
          revenue: 0,
        });
        observedParents = [...observedParents, parent];
      }

    if (selectedFlow && (selectedFlow.flowDeliveryVersion === 2 || selectedFlow.landingOfferMode === "independent")) {
      try {
        let version: Awaited<ReturnType<typeof loadFlowRuntimeVersion | typeof loadFlowDeliveryVersion>>;
        try {
          version =
            selectedFlow.flowDeliveryVersion === 2
              ? await timed(timingOn, c, "flow-version", () =>
                  loadFlowDeliveryVersionCached(
                    hotPathSession(env.DB, hotPathReadMode(env.CLICK_READ_MODE)),
                    env.DOMAIN_CONFIG_CACHE,
                    selectedFlow.flowId,
                    selectedFlow.flowVersionId!,
                  ),
                )
              : await timed(timingOn, c, "flow-version", () =>
                  loadFlowRuntimeVersionCached(
                    env.DB,
                    env.DOMAIN_CONFIG_CACHE,
                    selectedFlow.flowId,
                    selectedFlow.flowVersionId!,
                  ),
                );
        } catch {
          await captureFailedDeliveryParents();
          return c.json({ ok: false, status: 503 }, 503);
        }
        if (!version || version.campaignId !== payload.campaignId) {
          await captureFailedDeliveryParents();
          return c.json({ ok: false, status: 404 }, 404);
        }
        const macros = Object.fromEntries(INBOUND_PARAMETER_KEYS.map((key) => [key, normalizedInput.canonical[key]]));
        const browser =
          campaignCfg?.bindingGeneration &&
          runtime.main.trackingCookies &&
          selectedFlow.collectClicks !== false &&
          uniqueStub &&
          (campaignCfg.bindVisitors === "sl" || campaignCfg.bindVisitors === "slo")
            ? await identity()
            : null;
        const targetBinding =
          browser && campaignCfg?.bindingGeneration
            ? independentVisitorBinding(
                env.UNIQUE_DO.get(
                  env.UNIQUE_DO.idFromName(
                    visitorShardName(payload.campaignId, String(requestContext.colo ?? ""), env.UNIQUE_SCOPE),
                  ),
                ) as unknown as VisitorBundleStub,
                {
                  visitorKey: browser.visitorKey,
                  generation: campaignCfg.bindingGeneration,
                  flowId: selectedFlow.flowId,
                  policy: campaignCfg.bindVisitors,
                  ttlSeconds: campaignCfg.cookiesTtl,
                  privacy: privacyCollectionAllowed,
                  trackingCookies: runtime.main.trackingCookies,
                },
              )
            : undefined;
        const dimensions: IndependentDimensions = {
          country: dims.country,
          device: isBot ? "bot" : dims.device === "other" ? "unknown" : dims.device,
          os: dims.os,
          browser: dims.browser,
        };
        const deliveryInput = {
          root: { ...payload, clickId, flowId: selectedFlow.flowId, sourceId, issuedAt: new Date().toISOString() },
          audience: requestUrl.origin,
          macros: { ...macros, source: sourceId, cost: decimalClickCost(clickCost) },
          privacy: privacyCollectionAllowed,
          collectClicks: selectedFlow.collectClicks !== false,
          dimensions,
          // #530 ordinal11：dry-run 不读取 capture generation（本地 authority 探针也算读取，须为 0）。
          captureGeneration: options.dryRun
            ? null
            : ((
                await timed(timingOn, c, "capture-authority", () =>
                  readTrustedCapture(
                    env,
                    {
                      campaignId: version.campaignId,
                      flowId: version.flowId,
                      schemaRevision: version.schemaRevision,
                    },
                    version.v === 2 ? { verifiedDeliveryVersion: version } : undefined,
                  ),
                )
              )?.generation ?? null),
          binding: targetBinding,
          defer,
          // #530 ordinal11：V1/V2 独立交付上下文携带 dryRun，守卫 DO 归因与 progression 观察。
          dryRun: options.dryRun ?? false,
        };
        const prepared:
          { kind: "v2"; result: DeliveryRuntimeResult } | { kind: "legacy"; result: IndependentRuntimeResult } =
          version.v === 2
            ? {
                kind: "v2",
                result: await timed(timingOn, c, "delivery-prepare", () =>
                  prepareDeliveryEntry(env, { ...deliveryInput, version }),
                ),
              }
            : {
                kind: "legacy",
                result: await timed(timingOn, c, "delivery-prepare", () =>
                  prepareIndependentEntry(env, { ...deliveryInput, version }),
                ),
              };
        mark("delivery-ready");
        const routeReadyMs = elapsedMs();
        const result = prepared.result;
        if (!result.ok) {
          await captureFailedDeliveryParents();
          const status = result.reason === "storage_unavailable" ? 503 : 404;
          // Preserve the empty terminal delivery failure used by paired Offer responses and Click API.
          if (version.v === 2 && status === 404) return c.body(null, 404);
          return c.json({ ok: false, status }, status);
        }
        const finalControls = prepared.kind === "v2" && prepared.result.ok ? prepared.result.deliveryControls : null;
        const finalObserve = prepared.kind !== "v2" || finalControls?.observe === true;
        const finalCookies = prepared.kind !== "v2" || finalControls?.cookies === true;
        if (prepared.kind === "v2") {
          const parentCampaignIds = await timed(timingOn, c, "parent-campaigns", () => loadCurrentParentCampaignIds());
          // v2 需在交付控制终态后同步完成 parent 原始 context 的再授权捕获（语义要求），不 defer（A1 仅主路径）。
          if (parentCampaignIds) await captureContext(finalObserve, finalControls?.privacy === true, parentCampaignIds);
        }
        // 先定型 worker 耗时，再写 AE 与响应头，保证 d7 与 Server-Timing 严格同源（同一次取值）。
        const workerMsV2 = Math.max(0, Math.round(performance.now() - t0));
        if (canCollectClick && selectedFlow.collectClicks !== false && finalObserve) {
          writeClick({
            routeReadyMs,
            ...collection,
            context: {
              ...collection.context,
              ...kernelRouteContext,
              outboundAction: result.landingId ? "landing" : "redirect",
              ...(result.url ? { destinationUrl: result.url.slice(0, 512) } : {}),
            },
            campaignId: payload.campaignId,
            clickId,
            offerId: result.actualOfferId,
            flowId: selectedFlow.flowId,
            landingId: result.landingId,
            sourceId,
            subId,
            country: dims.country,
            device: isBotFinal ? "bot" : dims.device,
            os: dims.os,
            browser: dims.browser,
            isBot: isBotFinal ? "1" : "0",
            referrer: dims.referrer,
            ts: new Date().toISOString(),
            isUnique: unique ? 1 : 0,
            streamUnique: streamUniqueFor(payload.campaignId, selectedFlow.flowId),
            globalUnique: globalUniqueBit,
            // #65 TTB：请求到达(startedAt)→桥接点击记录 的毫秒（≥0；记录不到时由 AE 层回 0=TTB_ABSENT）。
            bridgeTimeMs: workerMsV2,
            httpStatus: result.response.status,
            // #1187 d14–d16 分段耗时（口径见 clickPhaseSegments / src/lib/ae.ts）。
            ...clickPhaseSegments(c),
            cost: entryCost,
            revenue: 0,
          });
        }
        if (browser && targetBinding && finalCookies && privacyCollectionAllowed)
          c.header("Set-Cookie", visitorCookie(browser.token), { append: true });
        if (
          runtime.main.trackingCookies &&
          uniqueStub &&
          selectedFlow.collectClicks !== false &&
          finalCookies &&
          privacyCollectionAllowed
        )
          c.header("Set-Cookie", `ct=${clickId}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`, { append: true });
        c.header("Server-Timing", `worker;dur=${workerMsV2.toFixed(1)}`);
        reportDecision({
          campaignId: payload.campaignId,
          flowId: selectedFlow.flowId,
          landingId: result.landingId,
          offerId: result.actualOfferId,
          token: result.entryToken,
          type: result.landingId ? "landing" : "redirect",
          url: result.url,
        });
        terminalDelivered = true;
        return c.newResponse(result.response.body, result.response);
      } catch {
        await captureFailedDeliveryParents();
        return c.json({ ok: false, status: 404 }, 404);
      }
    }

    // Paired rows resolve configured fallbacks before eligibility; an empty filtered set stays unavailable.
    const schemaTarget = resolveFlowTarget(selectedFlow ?? {}, requestUrl.toString());
    let rowOfferId: string | null = null;
    let rowLandingId: string | null = null;
    let eligibleRows: ReturnType<typeof pairedRows> | undefined;
    if (selectedFlow && schemaTarget.mode === "landings") {
      const originalRows = pairedRows(selectedFlow, payload.offerId);
      const cachedElig = liveConfigsByCampaign.get(payload.campaignId)?.pairedEligibility;
      const canFilterInMemory =
        !!cachedElig &&
        originalRows.every(
          (row) =>
            (!row.landingId || cachedElig.checkedLandingIds.includes(row.landingId)) &&
            (!row.offerId || cachedElig.checkedOfferIds.includes(row.offerId)),
        );
      if (canFilterInMemory && cachedElig) {
        const activeLandings = new Set(cachedElig.activeLandingIds);
        const activeOffers = new Set(cachedElig.activeOfferIds);
        eligibleRows = originalRows.filter(
          (row) => (!row.landingId || activeLandings.has(row.landingId)) && activeOffers.has(row.offerId),
        );
      } else {
        try {
          eligibleRows = env.DB
            ? await timed(timingOn, c, "d1-paired-eligibility", () => loadEligiblePairedRows(env.DB, originalRows))
            : originalRows;
        } catch {
          return c.json({ ok: false, status: 503, error: "Live paired target storage unavailable" }, 503);
        }
      }
      if (!eligibleRows.length) {
        return c.json({ ok: false, status: 404 }, 404);
      }
      const picked = pickPairedRow(eligibleRows, hash32(`${clickId}:row`));
      rowOfferId = picked.offerId;
      rowLandingId = picked.landingId;
    }

    // Paired affinity selects a complete legal row atomically; capacity fallback is resolved afterwards.
    if (
      selectedFlow &&
      eligibleRows &&
      campaignCfg?.bindingGeneration &&
      runtime.main.trackingCookies &&
      uniqueStub &&
      (campaignCfg.bindVisitors === "sl" || campaignCfg.bindVisitors === "slo")
    ) {
      try {
        const browser = await identity();
        const pair = await pairedVisitorBinding(
          env.UNIQUE_DO.get(
            env.UNIQUE_DO.idFromName(
              visitorShardName(payload.campaignId, String(requestContext.colo ?? ""), env.UNIQUE_SCOPE),
            ),
          ) as unknown as VisitorBundleStub,
          {
            visitorKey: browser.visitorKey,
            generation: campaignCfg.bindingGeneration,
            flowId: selectedFlow.flowId,
            policy: campaignCfg.bindVisitors,
            ttlSeconds: campaignCfg.cookiesTtl,
            privacy: privacyCollectionAllowed,
            trackingCookies: runtime.main.trackingCookies,
          },
          selectedFlow,
          payload.offerId,
          hash32(`${clickId}:row`),
          eligibleRows,
        );
        rowLandingId = pair.landingId;
        rowOfferId = pair.offerId;
        if (privacyCollectionAllowed) c.header("Set-Cookie", visitorCookie(browser.token), { append: true });
      } catch {
        return c.json({ ok: false, status: 404 }, 404);
      }
    }

    // 2.1.2 #104-S2：Direct URL schema（Keitaro「Direct Redirect」）——direct_url 完全取代 offer 决策，
    //  不走 offer/LP（与 rows 互斥，写入层已拦）。点击侧防御性校验：仅 https 且非本域（防把流量弹回
    //  自身造成回环）；不合规 → 回退下方 offer 链（不让点击落空）。AE 沿用 #107 collectClicks 判定。
    if (selectedFlow && schemaTarget.mode === "direct") {
      const tsDirect = new Date().toISOString();
      // Direct URL 无 offer/landing 维度：token 与 AE 记空串（归因记 flow 级）。
      const directToken = await ct3.sign(
        { ...payload, clickId, offerId: "", flowId: selectedFlow.flowId, landingId: "", issuedAt: tsDirect },
        env.CLICK_TOKEN_SECRET,
      );
      // 出站 subid 只承载短点击引用；directToken 仍用于 reportDecision / Click API 输出。
      const outboundSubId = await timed(timingOn, c, "outbound-subid", () =>
        emitOutboundSubId(
          env,
          {
            clickId,
            campaignId: payload.campaignId,
            offerId: "",
            flowId: selectedFlow.flowId,
            landingId: "",
            sourceId,
          },
          directToken,
          defer,
          options.dryRun,
          runtime.main.attributionWindowMinutes * 60_000,
          entryCampaignCfg?.statePolicy === "edge" && entryStateTier.tier === "edge",
        ),
      );
      // 先定型 worker 耗时，再写 AE 与响应头，保证 d7 与 Server-Timing 严格同源（同一次取值）。
      const workerMsDirect = Math.max(0, Math.round(performance.now() - t0));
      const outboundParams = campaignOutboundParams(
        campaignCfg,
        requestUrl,
        runtime,
        outboundSubId,
        header("referer"),
        sourceId,
        subId,
        keyword,
        clickCost,
        normalizedInput,
      );
      const targetUrl = buildOfferRedirectUrl(schemaTarget.directUrl, outboundSubId, "subid", outboundParams);
      const routeReadyMs = elapsedMs();
      if (canCollectClick && selectedFlow.collectClicks !== false) {
        writeClick({
          routeReadyMs,
          ...collection,
          context: {
            ...collection.context,
            ...kernelRouteContext,
            outboundAction: "direct_redirect",
            offerUrl: schemaTarget.directUrl.slice(0, 512),
            destinationUrl: targetUrl.slice(0, 512),
          },
          campaignId: payload.campaignId,
          clickId,
          offerId: "",
          flowId: selectedFlow.flowId,
          landingId: "",
          sourceId,
          subId,
          country: dims.country,
          device: isBotFinal ? "bot" : dims.device,
          os: dims.os,
          browser: dims.browser,
          isBot: isBotFinal ? "1" : "0",
          referrer: dims.referrer,
          ts: tsDirect,
          isUnique: unique ? 1 : 0,
          streamUnique: streamUniqueFor(payload.campaignId, selectedFlow.flowId),
          globalUnique: globalUniqueBit,
          cost: entryCost,
          revenue: 0,
          // #perf d7 口径统一：direct-url 也是真实用户响应，同样记「生成响应前的 worker 耗时」。
          // 缺了它，按 d7 读 P95 会把这类流量静默排除成 TTB_ABSENT。
          bridgeTimeMs: workerMsDirect,
          httpStatus: 302,
          // #1187 d14–d16 分段耗时（口径见 clickPhaseSegments / src/lib/ae.ts）。
          ...clickPhaseSegments(c),
        });
      }
      await appendUniquenessCookie({ campaignId: payload.campaignId });
      if (privacyCollectionAllowed)
        c.header("Set-Cookie", `ct=${clickId}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`, { append: true });
      c.header("Server-Timing", `worker;dur=${workerMsDirect.toFixed(1)}`);
      reportDecision({
        campaignId: payload.campaignId,
        flowId: selectedFlow.flowId,
        landingId: "",
        offerId: "",
        token: directToken,
        type: "redirect",
        url: targetUrl,
      });
      mark("pre-redirect");
      terminalDelivered = true;
      return c.redirect(targetUrl, 302);
    }

    // 2.1.3 #104-S3：Action schema（Keitaro「Action」）——actionType 非空时完全取代 offer 决策。
    //  show_text/show_html → 写 AE（沿 #107 collectClicks）+ 200 返回 payload；
    //  show_404 → 404（不写 AE）；do_nothing → 200 空体（不写 AE）。优先级在 directUrl 之后
    //  （旧配置保留 direct → action → offer 优先级；新写入三类互斥）。
    //  防御：快照可能来自旧数据/直写 KV（未经 toFlowConfig 归一）——界外 actionType 视为无 action，
    //  回退 offer 链（不让点击落空；与 toFlowConfig 收敛口径一致，双保险）。
    const actionType = schemaTarget.mode === "action" ? schemaTarget.actionType : null;
    // actionType 非空蕴含 selectedFlow 存在（上面条件式全部以 selectedFlow?. 起头）；
    // 显式再取一次供 TS 收窄（避免闭包内 selectedFlow 被判 possibly undefined）。
    const actionFlow = actionType ? selectedFlow : null;
    if (actionType && actionFlow) {
      if (actionType === "show_404") {
        recordClickSystemLog({
          category: "click_404",
          action: "show_404",
          status: 404,
          error: "Flow action: show_404",
          campaignId: payload.campaignId,
          flowId: actionFlow.flowId,
        });
        reportDecision({
          campaignId: payload.campaignId,
          flowId: actionFlow.flowId,
          landingId: "",
          offerId: "",
          token: null,
          type: "action",
        });
        terminalDelivered = true;
        return c.json({ ok: false, status: 404 }, 404); // 与现有 404 路径同口径（不写 AE）
      }
      if (actionType === "do_nothing") {
        recordClickSystemLog({
          category: "click_404",
          action: "do_nothing",
          status: 200,
          error: "Flow action: do_nothing",
          campaignId: payload.campaignId,
          flowId: actionFlow.flowId,
        });
        if (privacyCollectionAllowed)
          c.header("Set-Cookie", `ct=${clickId}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`, { append: true });
        c.header("Server-Timing", `worker;dur=${(performance.now() - t0).toFixed(1)}`);
        reportDecision({
          campaignId: payload.campaignId,
          flowId: actionFlow.flowId,
          landingId: "",
          offerId: "",
          token: null,
          type: "do_nothing",
        });
        terminalDelivered = true;
        return c.body(null, 200); // 200 空体，不写 AE、不跳转
      }
      // show_text / show_html：写 AE（offer/landing 维度空、flow 归因保留）+ 200 返回内容。
      //  action 分支无跳转（直接回内容），故不签发 clickToken——下游无 302 目标可携带。
      const tsAction = new Date().toISOString();
      // 先定型 worker 耗时，再写 AE 与响应头，保证 d7 与 Server-Timing 严格同源（同一次取值）。
      const workerMsAction = Math.max(0, Math.round(performance.now() - t0));
      if (canCollectClick && actionFlow.collectClicks !== false) {
        writeClick({
          routeReadyMs: workerMsAction,
          ...collection,
          context: {
            ...collection.context,
            ...kernelRouteContext,
            outboundAction: actionType,
          },
          campaignId: payload.campaignId,
          clickId,
          offerId: "",
          flowId: actionFlow.flowId,
          landingId: "",
          sourceId,
          subId,
          country: dims.country,
          device: isBotFinal ? "bot" : dims.device,
          os: dims.os,
          browser: dims.browser,
          isBot: isBotFinal ? "1" : "0",
          referrer: dims.referrer,
          ts: tsAction,
          isUnique: unique ? 1 : 0,
          streamUnique: streamUniqueFor(payload.campaignId, actionFlow.flowId),
          globalUnique: globalUniqueBit,
          cost: entryCost,
          revenue: 0,
          // #perf d7 口径统一：action 交付同样是一条真实响应，记「生成响应前的 worker 耗时」。
          bridgeTimeMs: workerMsAction,
          httpStatus: 200,
          // #1187 d14–d16 分段耗时（口径见 clickPhaseSegments / src/lib/ae.ts）。
          ...clickPhaseSegments(c),
        });
      }
      await appendUniquenessCookie({ campaignId: payload.campaignId });
      if (privacyCollectionAllowed)
        c.header("Set-Cookie", `ct=${clickId}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`, { append: true });
      c.header("Server-Timing", `worker;dur=${workerMsAction.toFixed(1)}`);
      reportDecision({
        campaignId: payload.campaignId,
        flowId: actionFlow.flowId,
        landingId: "",
        offerId: "",
        token: null,
        type: "action",
      });
      terminalDelivered = true;
      return actionType === "show_html"
        ? c.html(actionFlow.actionPayload ?? "", 200)
        : c.text(actionFlow.actionPayload ?? "", 200);
    }

    // 2.2 Offer 决策：行 offer 优先 → flow 绑定 offer → token 绑定 offer（签发时已含 campaign 默认 offer）。
    const selectedOfferId = rowOfferId || selectedFlow?.offerId || payload.offerId;
    let offerId = selectedOfferId;
    // #perf 容量判定来源（memo|cache|kv|d1|none）：只有 d1 表示本击付了跨区往返。
    // 用对象持有：赋值发生在回调里，TS 的控制流分析看不见，直接写 let 会被窄化成字面量。
    const capState: { src: CapacitySource } = { src: "none" };
    // 记录「实际决策」而不是 token 名义值：绑定 flow 被停用时 resolved 为空，
    // 避免 AE/归因把未参与的 flow 记成已使用；flow 快照整体缺失（历史数据）时保留 token 值。
    const resolvedFlowId = selectedFlow?.flowId ?? (boundFlow ? "" : payload.flowId);
    // #104-S1：命中行时 AE 记实际命中的行值；未命中行回退 flow 顶层（与旧行为一致）。
    const resolvedLandingId =
      rowLandingId || (selectedFlow ? (selectedFlow.landingId ?? "") : boundFlow ? "" : payload.landingId);
    // #753 B2：landing HTML 与 offer 容量决策互不依赖——在容量读取之前即并行发起 landing 读取，
    // 消除旧的「capacity → landing」串行等待。需判重场景的 isUniqueBatch / ipdbTask 已在 config
    // 读取后立即创建（本段之前），与 selectFlow / capacity / landing 天然并发。
    const landingTask = timed(timingOn, c, "d1-landing-html", () =>
      readLandingHtmlCached(
        env,
        resolvedLandingId,
        undefined,
        cacheBase,
        defer,
        (source) => {
          landingSource = source;
        },
        observeConfig(landingReads),
      ),
    ).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    let offer: Pick<
      OfferRecord,
      "url" | "status" | "redirectType" | "networkOfferParameters" | "offerName" | "offerValues"
    > | null;
    if (env.DB) {
      // 仅当 LiveConfig 明确来自边缘缓存（memo/cache/kv）且 Offer 未开 Cap 时才走内联直出，
      // 既让稳态热点击达到 0 KV / 0 Cache / 0 D1，又保留冷击/无版本回源时 resolveCapacityOffer 的完整契约。
      const uncapped =
        capacityCacheEnabled(env) && cfgSrc !== "d1" && selectedOfferId
          ? liveConfigsByCampaign.get(payload.campaignId)?.uncappedOffers?.[selectedOfferId]
          : undefined;
      if (uncapped) {
        // 按需执行：未开启容量限制（conversion_cap_enabled=0）的 Offer 直接使用 LiveConfig 内联快照，
        // 0 KV / 0 Cache API / 0 D1 子请求；Offer 编辑或开启 Cap 时会触发 campaign epoch 失效，自动切换回容量路径。
        capState.src = "memo";
        offerCapacitySource = "inline";
        offer = uncapped;
        offerId = uncapped.offerId;
      } else {
        try {
          mark("pre-capacity-offer");
          // #perf 第二杠杆：开启 Cap 的 Offer 走版本化边缘缓存（Cache API → KV → D1 回源），
          // 稳态点击不再付单次 ≈160ms 的跨区 D1 往返。开关 CLICK_CAP_CACHE=off 立即回退逐击 D1。
          const actual = await resolveCapacityOfferCached(
            env,
            selectedOfferId,
            env.DB,
            cacheBase,
            (source) => {
              capState.src = source;
              offerCapacitySource = source;
            },
            undefined,
            defer,
            observeConfig(capacityReads),
          );
          mark("post-capacity-offer");
          offer = actual;
          offerId = actual?.offerId ?? "";
        } catch {
          return c.json({ ok: false, status: 503, error: "Live offer storage unavailable" }, 503);
        }
      }
    } else {
      offer = selectedOfferId === payload.offerId ? tokenOffer : await loadOffer(env, selectedOfferId);
    }
    if (!offer || !offer.url) {
      recordClickSystemLog({
        category: "click_404",
        action: "not_found",
        status: 404,
        error: "Offer not found or missing URL",
        campaignId: payload.campaignId,
        flowId: resolvedFlowId,
        offerId,
      });
      return c.json({ ok: false, status: 404 }, 404);
    }
    // paused/archived offer 不跳转；旧 KV 缓存无 status 字段时按 active 处理（向后兼容）。
    if (offer.status && offer.status !== "active") {
      recordClickSystemLog({
        category: "click_404",
        action: "not_found",
        status: 404,
        error: `Offer status=${offer.status}`,
        campaignId: payload.campaignId,
        flowId: resolvedFlowId,
        offerId,
      });
      return c.json({ ok: false, status: 404 }, 404);
    }
    let landing: LandingHtmlValue | null;
    {
      const outcome = await landingTask;
      if (!outcome.ok) {
        return c.json({ ok: false, status: 503, error: "Live Landing storage unavailable" }, 503);
      }
      landing = outcome.value;
    }
    if (env.DB && landing && !landing.available) {
      recordClickSystemLog({
        category: "click_404",
        action: "not_found",
        status: 404,
        error: "Landing not found or inactive",
        campaignId: payload.campaignId,
        flowId: resolvedFlowId,
        offerId,
        landingId: resolvedLandingId,
      });
      return c.json({ ok: false, status: 404 }, 404);
    }
    // Active paired Landings without HTML keep their established Offer fallback and attribution.
    const landingHtml = landing?.html ?? null;

    // 3) 写 AE（非阻塞，不 await）。判重已在 2.1 前完成（#102 Uniqueness filter 需要；
    //    privacy.allowCollectingData=false 时不判重也不写 AE，只做跳转）。
    // #107：Collect clicks（streams.html）——被选中 flow 关闭采集时仍照常 302/LP，
    // 但不写 AE 统计；快照缺失（历史数据）或旧快照无字段（undefined）→ 按 true 回退，正常写。
    mark("pre-ae-write");
    const ts = new Date().toISOString();
    const clickToken = await ct3.sign(
      {
        ...payload,
        clickId,
        offerId,
        flowId: resolvedFlowId,
        landingId: resolvedLandingId,
        sourceId,
        issuedAt: ts,
        attributionLocked: true,
      },
      env.CLICK_TOKEN_SECRET,
    );
    // 出站 subid 换成短点击引用并落归因；clickToken 仍用于 reportDecision / Click API 输出与 CTA 能力令牌。
    const outboundSubId = await timed(timingOn, c, "outbound-subid", () =>
      emitOutboundSubId(
        env,
        {
          clickId,
          campaignId: payload.campaignId,
          offerId,
          flowId: resolvedFlowId,
          landingId: resolvedLandingId,
          sourceId,
        },
        clickToken,
        defer,
        options.dryRun,
        runtime.main.attributionWindowMinutes * 60_000,
        entryCampaignCfg?.statePolicy === "edge" && entryStateTier.tier === "edge",
      ),
    );
    mark("post-token-sign");
    // Validate the actual post-capacity delivery before recording a successful target or ct cookie.
    // Empty active Landing HTML takes this same Offer fallback. Healthy 301/302 are successful too.
    mark("pre-response");
    let response: Response;
    let targetUrl: string | undefined;
    let routeReadyMs: number;
    if (landingHtml) {
      routeReadyMs = elapsedMs();
      response = rewriteLandingCta(landingHtml, null, offer);
      response.headers.set("Cache-Control", "no-store");
    } else {
      const outboundParams = campaignOutboundParams(
        campaignCfg,
        requestUrl,
        runtime,
        outboundSubId,
        header("referer"),
        sourceId,
        subId,
        keyword,
        clickCost,
        normalizedInput,
      );
      targetUrl = buildOfferRedirectUrl(
        offer.url,
        outboundSubId,
        "subid",
        outboundParams,
        networkOfferOutboundParams(offer.networkOfferParameters, outboundSubId, {
          ...normalizedInput.canonical,
          offer_id: offerId,
          campaign_id: payload.campaignId,
          flow_id: resolvedFlowId,
          landing_id: resolvedLandingId,
          referrer: header("referer"),
          title: keyword,
          source: sourceId,
          cost: decimalClickCost(clickCost),
        }),
      );
      routeReadyMs = elapsedMs();
      response = await createOfferResponseAsync(targetUrl, offer.redirectType);
    }
    // #perf 真实用户时长回读：302 是在 Server-Timing 打出时定型的，d7 必须记「生成首跳响应前的
    // worker 耗时」，否则该指标无量可读（此前只有 flow-v2 分支写 d7，主 302 路径恒为 0）。
    const workerMs302 = Math.max(0, Math.round(performance.now() - t0));
    c.header("Server-Timing", `worker;dur=${workerMs302.toFixed(1)}`);
    // #perf D1 落地证据：把本击命中了哪些回源段也记入 AE，才能按「真实用户」区分
    // 稳态（配置+容量均命中缓存 → 零 D1）与冷击（回源 D1）。否则 d7 一列无法归因。
    const servedFromD1: string[] = [];
    for (const span of getClickSpans(c)) {
      // `capacity-offer` 是 mark（ph-*）不是 span，不会出现在这里；只看真正的 cfg 回源 span。
      if (span.name === "cfg-src:d1") servedFromD1.push(span.name);
    }
    // 只有真的回源 D1 才有资格记冷击；none/memo/cache/kv 都不是。
    if (capState.src === "d1") servedFromD1.push("cap-src:d1");
    // 容量判定来源始终进 Server-Timing：线上可直接区分稳态（memo/cache/kv）与冷击（d1）。
    collectClickSpan(c, `cap-src:${capState.src}`, 0);
    if (response.status < 200 || response.status >= 400) {
      return c.newResponse(response.body, response);
    }

    if (canCollectClick && selectedFlow?.collectClicks !== false) {
      // 4) 写 AE（非阻塞，不 await）。
      const row: ClickAnalyticsRow = {
        ...collection,
        campaignId: payload.campaignId,
        clickId,
        offerId: offerId,
        flowId: resolvedFlowId,
        landingId: resolvedLandingId,
        sourceId,
        subId,
        country: dims.country,
        device: isBotFinal ? "bot" : dims.device,
        os: dims.os,
        browser: dims.browser,
        isBot: isBotFinal ? "1" : "0",
        referrer: dims.referrer,
        ts,
        isUnique: unique ? 1 : 0,
        streamUnique: streamUniqueFor(payload.campaignId, resolvedFlowId),
        globalUnique: globalUniqueBit,
        // #65 TTB / #perf：主 302 路径此前不写 d7，导致真实用户 worker 耗时无法回读（AE d7 恒 0）。
        bridgeTimeMs: workerMs302,
        httpStatus: response.status,
        // #perf 本击回源 D1 的段名（逗号分隔，""=全部命中缓存）。按 d7 × 此列可分稳态/冷击 P95。
        // 同时记录 cfgSrc / capSrc，供 AE SQL 统计全局热路径缓存达成率。
        context: {
          ...collection.context,
          ...kernelRouteContext,
          outboundAction: landingHtml
            ? "landing"
            : !offer.redirectType || offer.redirectType === "302"
              ? "redirect"
              : offer.redirectType,
          offerUrl: offer.url.slice(0, 512),
          ...(targetUrl ? { destinationUrl: targetUrl.slice(0, 512) } : {}),
          cfgSrc,
          capSrc: capState.src,
          stateTier: entryStateTier.tier,
          ...(servedFromD1.length ? { d1From: servedFromD1.join(",") } : {}),
        },
        // #1187 d14–d16 分段耗时（口径见 clickPhaseSegments / src/lib/ae.ts）：
        // 让「真实用户/历史点击」也能按段聚合，不再只有逐次 Server-Timing 可看。
        ...clickPhaseSegments(c),
        cost: entryCost,
        revenue: 0,
      };
      writeClick({ ...row, routeReadyMs });
      mark("post-ae-write");
    }

    // 5) 附 cookie 佐证（不改变判重；仅写身份 cookie 供 M3 报表佐证）
    // Set-Cookie 记录访客身份；本轮不入 DO，只经 AE 预留槽佐证。
    const cookieVal = `ct=${clickId}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`;
    await appendUniquenessCookie({
      campaignId: payload.campaignId,
      offerId,
      landingId: resolvedLandingId,
    });
    if (privacyCollectionAllowed) c.header("Set-Cookie", cookieVal, { append: true });

    // 5.1 Serve the current Landing HTML already validated before attribution; no Landing means direct Offer delivery.
    if (landingHtml) {
      reportDecision({
        campaignId: payload.campaignId,
        flowId: resolvedFlowId,
        landingId: resolvedLandingId,
        offerId,
        token: clickToken,
        type: "landing",
      });
      terminalDelivered = true;
      return c.newResponse(response.body, response);
    }

    // 6) 按 Offer 跳转方式返回目标（仅来自 offers 表映射，绝不由 client 提供 URL）。
    //    每击新签的 clickToken 作为 subid 交给下游，postback 用它回查本次点击。
    reportDecision({
      campaignId: payload.campaignId,
      flowId: resolvedFlowId,
      landingId: resolvedLandingId,
      offerId,
      token: clickToken,
      type: "redirect",
      url: targetUrl,
    });
    terminalDelivered = true;
    return c.newResponse(response.body, response);
  } finally {
    if (!terminalDelivered) await releaseTerminalReservation();
  }
}
