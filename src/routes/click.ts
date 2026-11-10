// 点击热路径：GET /c/:token —— 验签 → 去重(DO) → 写 AE → 302 到 offer URL。
// token 只携 offerId 引用；目标 URL 仅从 offers 表（KV 缓存）alias→URL 映射解析。
import { Hono } from "hono";
import type { Env, Ct3TokenPayload } from "../types";
import { createCt3 } from "../lib/ct3";
import { buildOfferRedirectUrl } from "../lib/click-url";
import { createOfferResponse } from "../lib/click-response";
import { writeClickDataPoint, type ClickAnalyticsRow } from "../lib/ae";
import { extractDimensions, isLikelyBot } from "../lib/dimensions";
import { campaignConfigKey, normalizeSourceId, type CampaignConfig } from "../lib/campaign-config";
import { campaignFlowsKey, type FlowConfig } from "../lib/flow-config";
import { landingConfigKey } from "../lib/landing-config";
import { flowModeUnavailable, resolveFlowTarget } from "../../shared/flow-schema";
import {
  bindingTtlSeconds,
  visitorIdentity,
  visitorCookie,
  type VisitorBindingRequest,
  type VisitorBindingResult,
} from "../lib/visitor-binding";
import { isBlocked, safeBlockRedirect } from "../lib/list-rules";
import { clickAeTable, clickAeDataset } from "../lib/ae-dataset";
import {
  isConfiguredBot,
  loadRuntimeSettings,
  resolveAliasParam,
  resolveSourceId,
  resolveSubId,
  type RuntimeSettings,
} from "../lib/runtime-settings";
// Workers 运行时内建全局 performance（web 标准），无需 node:perf_hooks。

const ct3 = createCt3();

interface OfferRecord {
  offerId: string;
  alias: string;
  url: string;
  campaignId: string;
  status?: string; // active | paused | archived；旧缓存缺省视为 active
  redirectType?: string; // 旧 KV/界外值按 HTTP 302 处理
}

// KV 缓存键：全量 offer 配置（alias→{url, offerId, campaignId}）。M2 由 seed 脚本预置。
function cacheKeyForOffer(offerId: string): string {
  return `offer:${offerId}`;
}

async function loadOffer(env: Env, offerId: string): Promise<OfferRecord | null> {
  const raw = await env.DOMAIN_CONFIG_CACHE.get(cacheKeyForOffer(offerId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as OfferRecord;
  } catch {
    return null;
  }
}

/** Campaign 点击配置（状态/默认 source）。未配置/缓存缺失均返回 null，点击照常放行。 */
async function loadCampaignConfig(env: Env, campaignId: string): Promise<CampaignConfig | null> {
  if (!campaignId) return null;
  const raw = await env.DOMAIN_CONFIG_CACHE.get(campaignConfigKey(campaignId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as CampaignConfig;
  } catch {
    return null;
  }
}

/** Campaign 下的 flow 快照（F3）。缺失/损坏视为无 flow 配置，回退 token 绑定 offer。
 * #101：旧 KV 快照 isDefault 存 boolean——JSON.parse 直通不经 toFlowConfig，
 * 此处归一化 boolean→三态数字（true→1/false→0/其余原样），决策链按 0/1/2 消费。 */
async function loadCampaignFlows(env: Env, campaignId: string): Promise<FlowConfig[]> {
  if (!campaignId) return [];
  const raw = await env.DOMAIN_CONFIG_CACHE.get(campaignFlowsKey(campaignId));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((f: Record<string, unknown>) => {
      // 旧快照 boolean（JSON 直通不经 toFlowConfig）→ 三态数字；其余按数字收敛。
      const raw = f.isDefault as unknown;
      const isDefault: FlowConfig["isDefault"] =
        raw === true
          ? 1
          : raw === false
            ? 0
            : (((Number(raw) || 0) === 2 ? 2 : Number(raw) === 1 ? 1 : 0) as 0 | 1 | 2);
      return { ...(f as unknown as FlowConfig), isDefault };
    });
  } catch {
    return [];
  }
}

/** 落地页 HTML（F3）：未预置返回 null，点击回退 offer 302。 */
async function loadLandingHtml(env: Env, landingId: string): Promise<string | null> {
  if (!landingId) return null;
  return await env.DOMAIN_CONFIG_CACHE.get(landingConfigKey(landingId));
}

/** #102：单条 filter 定义（编辑器存储形：JSON 键 = type，值 = string[]）。
 * 具体口径见 entities.ts flowFilters 与 web EntityEditor 的 STRUCTURED_TYPES。 */
interface FlowFilterDef {
  type: string;
  values: string[];
  /** #138 per-row IS / IS NOT（Keitaro FilterStreamRequest mode accept|reject）——parse 层
   *  统一收敛：① 新形 __negate 平行键含该维度；② 存量 uniqueness 的 values:["false"] hack。 */
  negate?: boolean;
}

interface FlowFilters {
  defs: FlowFilterDef[];
  mode: "AND" | "OR";
}

/** 值列表规范化：去空白、丢弃空串（编辑器空行存 []，语义等同「该条不生效」）。 */
function normValues(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => String(x).trim()).filter(Boolean);
}

/** filters 为 JSON 文本；空/损坏一律视为「不过滤」（fail-open，避免配置笔误掐死流量）。
 * #102：解析为有序条目列表 + __mode（AND 默认 / OR），供统一求值器消费。 */
function parseFlowFilters(raw: string | null | undefined): FlowFilters | null {
  if (!raw) return null;
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const rec = o as Record<string, unknown>;
  const mode: "AND" | "OR" = rec.__mode === "OR" ? "OR" : "AND";
  // #138：__negate 平行键（string[]）= 被 IS NOT 的维度集合（键名小写化匹配）。
  const rawNegate = rec.__negate;
  const negates = new Set<string>(Array.isArray(rawNegate) ? rawNegate.map((x) => String(x).toLowerCase()) : []);
  const defs: FlowFilterDef[] = [];
  const seen = new Set<string>();
  for (const [k, v] of Object.entries(rec)) {
    if (k === "__mode" || k === "__negate") continue;
    const key = k.toLowerCase();
    if (seen.has(key)) continue; // JSON 键大小写重名时以首个为准
    seen.add(key);
    const values = normValues(v);
    // 存量 uniqueness hack（values:["false"] 表 IS NOT）与 __negate 统一收敛进 def.negate。
    defs.push({ type: k, values, negate: negates.has(key) || (key === "uniqueness" && values.includes("false")) });
  }
  return { defs, mode };
}

/** 未知维度告警去重表（进程级）——fail-open 但要可观测，不再纯静默。 */
let warnedFilterTypes = new Set<string>();
/** 测试辅助：清空告警去重表。 */
export function __resetFilterWarnings(): void {
  warnedFilterTypes = new Set<string>();
}

/** #102 单条求值：返回 true/false=命中判定，null=该条不参与布尔组合（未知维/空值）。
 *  - IS / IS NOT：negate = values 含 "false"（编辑器 Uniqueness 勾选框的存储形）；
 *  - keyword 为「包含」语义（Keitaro Keyword filter 匹配参数内关键词，非全等）；
 *  - uniqueness：values ["true"]=只要新访客，["false"]=只要老访客。 */
function evalFilter(
  def: FlowFilterDef,
  dims: { country: string; device: string; subId: string; keyword: string },
  sourceId: string,
  unique: boolean,
  flowClicksToday?: number,
): boolean | null {
  const key = def.type.toLowerCase();
  // #138：per-row IS/IS NOT 由 parse 层收敛进 def.negate（__negate 平行键 / 存量 uniqueness hack）。
  const negate = def.negate === true;
  const has = (hay: string, needle: string) => hay.toLowerCase() === needle.toLowerCase();
  let hit: boolean | null;
  switch (key) {
    case "country":
      hit = def.values.length === 0 ? null : def.values.some((v) => has(dims.country, v));
      break;
    case "device":
      hit = def.values.length === 0 ? null : def.values.some((v) => has(dims.device, v));
      break;
    case "sourceid":
      hit = def.values.length === 0 ? null : def.values.some((v) => has(sourceId, v));
      break;
    case "subid":
      hit = def.values.length === 0 ? null : def.values.some((v) => has(dims.subId, v));
      break;
    case "keyword": {
      const hay = dims.keyword.toLowerCase();
      hit = def.values.length === 0 ? null : def.values.some((v) => v !== "" && hay.includes(v.toLowerCase()));
      break;
    }
    case "uniqueness":
      hit = unique;
      break;
    case "limit_clicks": {
      // #138 Limit clicks（Keitaro streams 过滤器）：当日累计点击 < 上限才命中（软限流）。
      // 值形态 values[0]=上限；非正数 → 该条不参与。计数源 AE 聚合（fetchFlowClicksToday）；
      // 未预取（null/undefined，含 AE 故障 fail-open）→ 该条不参与组合（不因数据缺失掐流量）。
      const limit = Number(def.values[0]);
      hit = Number.isFinite(limit) && limit > 0 ? (flowClicksToday == null ? null : flowClicksToday < limit) : null;
      break;
    }
    default:
      if (!warnedFilterTypes.has(key)) {
        warnedFilterTypes.add(key);
        console.warn(`[click] unknown flow filter type "${key}" — fail-open (放行)`);
      }
      return null;
  }
  if (hit === null) return null;
  return negate ? !hit : hit;
}

/** #102：统一求值器（对齐 Keitaro filtering.html「IS / IS NOT」+「AND / OR」）。
 *  AND（默认）= 全部生效条件为真；OR = 任一为真。无生效条件 = 不过滤（fail-open）。 */
export function flowMatches(
  flow: FlowConfig,
  dims: { country: string; device: string; subId: string; keyword: string },
  sourceId: string,
  unique = true,
  flowClicksToday: Map<string, number> | null = null,
): boolean {
  const f = parseFlowFilters(flow.filters);
  if (!f) return true;
  const results: boolean[] = [];
  for (const def of f.defs) {
    const r = evalFilter(def, dims, sourceId, unique, flowClicksToday?.get(flow.flowId));
    if (r !== null) results.push(r);
  }
  if (results.length === 0) return true;
  return f.mode === "OR" ? results.some(Boolean) : results.every(Boolean);
}

// —— #138 Limit clicks 计数源：AE 当日（滚动 24h）per-flow 点击聚合 ——
// 口径：Keitaro「Limit clicks」细分口径（日界 vs 滚动窗）官方未明示 [未验证]，取滚动 24h
// （实现最简且无时区歧义）；AE 采样近实时（秒级延迟）→ 限流存在小幅过冲，与 Keitaro 同为软限流。
// 进程级 60s 缓存 + fail-open（AE 异常返回 null，该过滤条不参与组合）。
const flowClicksCache = new Map<string, { at: number; counts: Map<string, number> }>();
const FLOW_CLICKS_CACHE_MS = 60_000;

async function fetchFlowClicksToday(env: Env, campaignId: string): Promise<Map<string, number> | null> {
  const cached = flowClicksCache.get(campaignId);
  if (cached && Date.now() - cached.at < FLOW_CLICKS_CACHE_MS) return cached.counts;
  try {
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const res = await env.ANALYTICS_SQL.query<{ flowId: string; clicks: number | null }>({
      query: `SELECT blob3 AS flowId, COUNT() AS clicks
FROM ${clickAeTable(clickAeDataset(env.ENVIRONMENT))}
WHERE index1 = $campaign AND timestamp >= $since
GROUP BY blob3`,
      params: { campaign: campaignId, since },
    });
    const counts = new Map<string, number>();
    for (const r of res?.data ?? []) {
      if (r?.flowId) counts.set(r.flowId, +(r.clicks ?? 0) || 0);
    }
    flowClicksCache.set(campaignId, { at: Date.now(), counts });
    return counts;
  } catch {
    return null; // fail-open
  }
}

/** FNV-1a 32 位：用 clickId 作稳定种子做加权抽签（无状态、可复现、无需 DO）。 */
function hash32(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 加权轮换：position 升序稳定排序后按权重抽签；total=0（全 0 权重）时返回 null。 */
function pickWeighted(flows: FlowConfig[], seed: string): FlowConfig | null {
  const candidates = flows
    .filter((f) => f.state === "active" && f.weight > 0)
    .sort((a, b) => a.position - b.position || a.flowId.localeCompare(b.flowId));
  if (candidates.length === 0) return null;
  const total = candidates.reduce((sum, f) => sum + f.weight, 0);
  let r = hash32(seed) % total;
  for (const f of candidates) {
    if (r < f.weight) return f;
    r -= f.weight;
  }
  return candidates[candidates.length - 1];
}

/** #103：等权随机（flow_rotation=random）——忽略 weight，hash 抽签均匀落组内任一 active flow。 */
function pickRandom(flows: FlowConfig[], seed: string): FlowConfig | null {
  const candidates = flows
    .filter((f) => f.state === "active")
    .sort((a, b) => a.position - b.position || a.flowId.localeCompare(b.flowId));
  if (candidates.length === 0) return null;
  return candidates[hash32(seed) % candidates.length];
}

// 简单 UA 粗判 bot（M2 留空/轻量；M3 可由参数映射强化）。
export const click = new Hono<{ Bindings: Env }>();

/** #135 per-click cost 解析（plan §11 优先级口径，对齐 SourceParameters.cost placeholder 语义）：
 *  ① costAuto=1 且出站 URL 的 cost 别名参数命中 → 用参数值（原值 per-click）；
 *  ② 否则 campaign.cost 静态值按 cost_model 折算：cpc/cpa/fixed = 原值；cpm = 原值/1000
 *     （行业惯例 per-click 折算，Keitaro 官方未明示 [未验证]，plan 已标注妥协）。
 *  campaignCfg 缺失/旧快照无字段 → 全回退 0（回归不破）。 */
export function resolveClickCost(
  campaignCfg: CampaignConfig | null,
  runtime: RuntimeSettings,
  requestUrl: URL,
): number {
  const model = campaignCfg?.costModel ?? "cpc";
  if (campaignCfg?.costAuto) {
    const param = resolveAliasParam(requestUrl, runtime, "cost");
    if (param !== "") {
      const n = Number(param);
      if (Number.isFinite(n) && n >= 0) return n;
    }
  }
  const staticCost =
    Number.isFinite(Number(campaignCfg?.cost)) && Number(campaignCfg?.cost) >= 0 ? Number(campaignCfg?.cost) : 0;
  return model === "cpm" ? staticCost / 1000 : staticCost;
}

const PARAMETER_TOKEN_RE = /\{([a-z][a-z0-9_]*)\}/gi;
const RESERVED_OUTBOUND_PARAMS = new Set(["subid", "click_id", "token"]);

function campaignOutboundParams(
  campaign: CampaignConfig | null,
  requestUrl: URL,
  runtime: RuntimeSettings,
  clickToken: string,
  referrer: string,
  sourceId: string,
  subId: string,
  keyword: string,
  cost: number,
): Record<string, string> {
  if (!campaign) return {};
  const values: Record<string, string> = {
    subid: clickToken,
    click_id: clickToken,
    referrer,
    source: sourceId,
    sub_id_1: subId,
    keyword,
    title: keyword,
    cost: String(cost),
  };
  for (let i = 2; i <= 30; i++) values[`sub_id_${i}`] = resolveAliasParam(requestUrl, runtime, `sub_id_${i}`);

  const params: Record<string, string> = {};
  for (const row of campaign.parameters ?? []) {
    const name = row.name.trim();
    if (!name || name.length > 100 || RESERVED_OUTBOUND_PARAMS.has(name.toLowerCase())) continue;
    PARAMETER_TOKEN_RE.lastIndex = 0;
    const value = row.value.replace(PARAMETER_TOKEN_RE, (token, key: string) => values[key.toLowerCase()] ?? token);
    params[name] = value.slice(0, 2048);
  }
  if (campaign.sendSeReferrer && referrer) params.se_referrer = referrer;
  if (campaign.useTitleAsKeyword && keyword) params.keyword = keyword;
  if (campaign.sendQueryParams) {
    for (const [name, value] of requestUrl.searchParams) {
      if (Object.keys(params).length >= 50) break;
      if (
        name.length > 100 ||
        RESERVED_OUTBOUND_PARAMS.has(name.toLowerCase()) ||
        name.toLowerCase() === "q_params" ||
        name in params
      )
        continue;
      params[name] = value.slice(0, 2048);
    }
  }
  return params;
}

click.get("/:token", async (c) => {
  const token = c.req.param("token");
  const env = c.env;
  // 源站侧热路径计时：Server-Timing header 回报 worker 自身处理耗时（隔离代理/边缘往返）。
  // M3.2 云端实测判据 p100<300ms 以此为口径（回源测）。见 ops/scripts/dev/hit-click-cloud.mjs。
  const t0 = performance.now();

  // 1) 验签（失败统一 422，不回显原因）
  const payload: Ct3TokenPayload | null = await ct3.verify(
    token,
    env.CLICK_TOKEN_SECRET,
    env.CLICK_TOKEN_SECRET_PREVIOUS,
  );
  if (!payload) {
    // 签名错/过期/格式错一律 422
    return c.json({ ok: false, status: 422 }, 422);
  }

  // 1.1 每击新 clickId（入站 token 的 clickId 只是签发占位）；维度/UA 先解析，供 flow 过滤与抽签。
  const ua = c.req.header("user-agent") || "";
  const ip = c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "0.0.0.0";
  const clickId = crypto.randomUUID();
  const requestUrl = new URL(c.req.url);
  const dims = extractDimensions(
    ua,
    (c.req.raw as Request & { cf?: { country?: string } }).cf?.country,
    requestUrl,
    c.req.header("referer") || "",
  );

  // 2) 并行读取 campaign 配置、flow 快照、token 绑定的 offer 与运行时设置（各 1 次 KV get）。
  //    campaign 配置缺失视为历史数据（fail-open）；配置存在且非 active → 404，不跳转。
  //    运行时设置缺失/损坏时回落代码默认值（loadRuntimeSettings 内部告警，不阻断点击）。
  const [tokenOffer, campaignCfg, flows, runtime] = await Promise.all([
    loadOffer(env, payload.offerId),
    loadCampaignConfig(env, payload.campaignId),
    loadCampaignFlows(env, payload.campaignId),
    loadRuntimeSettings(env),
  ]);
  // Explicit Flow links must never bypass a new draft or a missing/archived Flow via token Offer fallback.
  const explicitFlow = payload.flowId ? flows.find((flow) => flow.flowId === payload.flowId) : undefined;
  if (payload.flowId && (!explicitFlow || flowModeUnavailable(explicitFlow.landingOfferMode))) {
    return c.json({ ok: false, status: 404 }, 404);
  }
  // campaign 配置存在且明确非 active → 404；配置缺失或旧缓存无 state 字段 → 放行。
  if (campaignCfg?.state && campaignCfg.state !== "active") {
    return c.json({ ok: false, status: 404 }, 404);
  }
  // 2.0 黑白名单（F7 #9）：在去重/写 AE 之前判定，命中不计数（明确不计入报表）。
  //     旧缓存无名单字段 → 空规则 fail-open；命中可选 302 跳转，否则 404。
  if (
    campaignCfg &&
    isBlocked(
      {
        listMode: campaignCfg.listMode ?? "blacklist",
        blacklist: campaignCfg.blacklist ?? [],
        whitelist: campaignCfg.whitelist ?? [],
      },
      { ip, country: dims.country, ua, referrer: dims.referrer },
    )
  ) {
    const target = safeBlockRedirect(campaignCfg.blockRedirect);
    if (target) {
      c.header("Cache-Control", "no-store");
      return c.redirect(target, 302);
    }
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
  const sourceId =
    resolveSourceId(requestUrl, runtime) ||
    normalizeSourceId(payload.sourceId) ||
    normalizeSourceId(campaignCfg?.defaultSourceId) ||
    "";
  const subId = resolveSubId(requestUrl, runtime) || dims.subId;
  // #102：Keyword filter 消费的维度——沿用 settings.main.aliases.keyword（默认
  // `keyword, utm_term, utm_kwd`），与 Source/SubId 同一套 alias 解析口径。
  const keyword = resolveAliasParam(requestUrl, runtime, "keyword") || dims.keyword;
  // #135：per-click cost 一次解析，三处 AE 写入分支共用（direct/action/offer）。
  const clickCost = resolveClickCost(campaignCfg, runtime, requestUrl);
  const isBot = isLikelyBot(ua) || isConfiguredBot(ua, ip, runtime);
  const matchDims = { country: dims.country, device: isBot ? "bot" : dims.device, subId, keyword };
  // #102：Uniqueness filter 需要判重结果——判重本身与 flow 选择无关，故提前到决策前。
  //   privacy.allowCollectingData=false → 不产生统计口径，判重按「新访客」处理（不写 DO 指纹）。
  //   DO 异常时不额外处理：与旧行为一致，由 isUnique 自身语义决定。
  type UniqueStub = {
    selectVisitorFlow(input: VisitorBindingRequest): Promise<VisitorBindingResult>;
    isUnique(
      ip: string,
      ua: string,
      opts?: { ttlMs?: number; bindVisitors?: "s" | "sl" | "slo"; landingId?: string; offerId?: string },
    ): Promise<{ isUnique: boolean; dupe: string }>;
  };
  let unique = true;
  let uniqueStub: UniqueStub | null = null;
  if (runtime.privacy.allowCollectingData) {
    const stub = env.UNIQUE_DO.get(env.UNIQUE_DO.idFromName(payload.campaignId)) as unknown as UniqueStub;
    uniqueStub = stub;
    // #135：TTL/bindVisitors 按 campaign 快照配置（旧快照无字段 → undefined → DO 回退 30min/仅 ip_ua）。
    // sl/slo 的旧判重维度仍取签发时 payload 值；这不是 visitor 目标绑定。
    const bindVisitors =
      campaignCfg?.bindVisitors === "sl" || campaignCfg?.bindVisitors === "slo" ? campaignCfg.bindVisitors : undefined;
    const ttlMs = campaignCfg?.cookiesTtl && campaignCfg.cookiesTtl > 0 ? campaignCfg.cookiesTtl * 1000 : undefined;
    unique = (
      await stub.isUnique(ip, ua, {
        ttlMs,
        bindVisitors,
        landingId: bindVisitors ? payload.landingId : undefined,
        offerId: bindVisitors === "slo" ? payload.offerId : undefined,
      })
    ).isUnique;
  }
  const boundFlow = payload.flowId ? flows.find((f) => f.flowId === payload.flowId) : undefined;
  // #138 Limit clicks：仅当该 campaign 任一 flow 配了 limit_clicks 才预取 AE 当日计数
  //（60s 进程缓存；AE 故障 → null = fail-open 该条不参与）。零配置 campaign 零查询成本。
  const flowClicksToday = flows.some((f) => (f.filters ?? "").includes("limit_clicks"))
    ? await fetchFlowClicksToday(env, payload.campaignId)
    : null;
  const activeMatching = flows
    .filter((f) => f.state === "active" && flowMatches(f, matchDims, sourceId, unique, flowClicksToday))
    .sort((a, b) => a.position - b.position || a.flowId.localeCompare(b.flowId));
  const forcedFlow = activeMatching.find((f) => f.isDefault === 2);
  const defaultFlow = flows.find((f) => f.isDefault === 1 && f.state === "active");
  const regulars = activeMatching.filter((f) => f.isDefault === 0);
  // #103：Regular 组抽签按 campaign.flow_rotation 档位（对齐 Keitaro streams.html「Split-testing」）：
  //   sequential = split-testing off——按 position 从前到后取第一个命中（确定性首位优先）；
  //   random     = 等权随机（忽略 weight）；
  //   weighted   = 现逻辑（默认）。旧 campaign KV 快照无 flowRotation 字段 → weighted（回归不破）。
  const rotation = campaignCfg?.flowRotation ?? "weighted";
  const bindingEnabled =
    !payload.flowId &&
    !forcedFlow &&
    uniqueStub &&
    runtime.main.trackingCookies &&
    campaignCfg?.bindVisitors === "s" &&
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
  if (bindingEnabled && uniqueStub && campaignCfg?.bindingGeneration) {
    // Refuse an unavailable new weighted candidate before the RPC can persist a browser binding.
    if (pickedRegular && flowModeUnavailable(pickedRegular.landingOfferMode))
      return c.json({ ok: false, status: 404 }, 404);
    const identity = await visitorIdentity(
      c.req.header("cookie") ?? "",
      env.CLICK_TOKEN_SECRET,
      env.CLICK_TOKEN_SECRET_PREVIOUS,
    );
    const ttlSeconds = bindingTtlSeconds(campaignCfg.cookiesTtl);
    // Existing bindings bypass filters/weights, but never state/type/ownership or executable-mode checks.
    const eligible = flows.filter(
      (flow) =>
        flow.campaignId === payload.campaignId &&
        flow.state === "active" &&
        flow.isDefault === 0 &&
        !flowModeUnavailable(flow.landingOfferMode),
    );
    const result = await uniqueStub.selectVisitorFlow({
      visitorKey: identity.visitorKey,
      generation: campaignCfg.bindingGeneration,
      eligibleFlowIds: eligible.map((flow) => flow.flowId),
      newFlowId: pickedRegular?.flowId ?? null,
      ttlSeconds,
    });
    selectedRegular = eligible.find((flow) => flow.flowId === result.flowId) ?? null;
    if (selectedRegular) c.header("Set-Cookie", visitorCookie(identity.token), { append: true });
  }
  const selectedFlow =
    (boundFlow?.state === "active" ? boundFlow : undefined) ?? forcedFlow ?? selectedRegular ?? defaultFlow;
  if (selectedFlow && flowModeUnavailable(selectedFlow.landingOfferMode))
    return c.json({ ok: false, status: 404 }, 404);

  // 2.1.1 #104-S1：多行 rotation 二级抽行（Keitaro streams.html「Schema」）。
  //  行权重为相对权重（行和≠100 允许）；全 0 或无行 → 回退 flow 顶层 offer/landing。
  //  行 offerId/landingId 缺省 → 回退 flow 顶层值（再往下 2.2 还有 payload.offerId 兜底）。
  let rowOfferId: string | null = null;
  let rowLandingId: string | null = null;
  const rows = (selectedFlow?.rows ?? []).filter((r) => r.weight > 0);
  if (rows.length > 0) {
    const total = rows.reduce((sum, r) => sum + r.weight, 0);
    let r = hash32(`${clickId}:row`) % total;
    let picked = rows[rows.length - 1];
    for (const row of rows) {
      if (r < row.weight) {
        picked = row;
        break;
      }
      r -= row.weight;
    }
    rowOfferId = picked.offerId;
    rowLandingId = picked.landingId;
  }

  // 2.1.2 #104-S2：Direct URL schema（Keitaro「Direct Redirect」）——direct_url 完全取代 offer 决策，
  //  不走 offer/LP（与 rows 互斥，写入层已拦）。点击侧防御性校验：仅 https 且非本域（防把流量弹回
  //  自身造成回环）；不合规 → 回退下方 offer 链（不让点击落空）。AE 沿用 #107 collectClicks 判定。
  const schemaTarget = resolveFlowTarget(selectedFlow ?? {}, c.req.url);
  if (selectedFlow && schemaTarget.mode === "direct") {
    const tsDirect = new Date().toISOString();
    // Direct URL 无 offer/landing 维度：token 与 AE 记空串（归因记 flow 级）。
    const directToken = await ct3.sign(
      { ...payload, clickId, offerId: "", flowId: selectedFlow.flowId, landingId: "", issuedAt: tsDirect },
      env.CLICK_TOKEN_SECRET,
    );
    if (uniqueStub && selectedFlow.collectClicks !== false) {
      writeClickDataPoint(env.CLICK_AE, {
        campaignId: payload.campaignId,
        clickId,
        offerId: "",
        flowId: selectedFlow.flowId,
        landingId: "",
        sourceId,
        subId,
        country: dims.country,
        device: isBot ? "bot" : dims.device,
        os: dims.os,
        browser: dims.browser,
        isBot: isBot ? "1" : "0",
        referrer: dims.referrer,
        ts: tsDirect,
        isUnique: unique ? 1 : 0,
        cost: clickCost,
        revenue: 0,
      });
    }
    c.header("Set-Cookie", `ct=${clickId}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`, { append: true });
    c.header("Server-Timing", `worker;dur=${(performance.now() - t0).toFixed(1)}`);
    const outboundParams = campaignOutboundParams(
      campaignCfg,
      requestUrl,
      runtime,
      directToken,
      c.req.header("referer") || "",
      sourceId,
      subId,
      keyword,
      clickCost,
    );
    return c.redirect(buildOfferRedirectUrl(schemaTarget.directUrl, directToken, "subid", outboundParams), 302);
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
      return c.json({ ok: false, status: 404 }, 404); // 与现有 404 路径同口径（不写 AE）
    }
    if (actionType === "do_nothing") {
      c.header("Set-Cookie", `ct=${clickId}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`, { append: true });
      c.header("Server-Timing", `worker;dur=${(performance.now() - t0).toFixed(1)}`);
      return c.body(null, 200); // 200 空体，不写 AE、不跳转
    }
    // show_text / show_html：写 AE（offer/landing 维度空、flow 归因保留）+ 200 返回内容。
    //  action 分支无跳转（直接回内容），故不签发 clickToken——下游无 302 目标可携带。
    const tsAction = new Date().toISOString();
    if (uniqueStub && actionFlow.collectClicks !== false) {
      writeClickDataPoint(env.CLICK_AE, {
        campaignId: payload.campaignId,
        clickId,
        offerId: "",
        flowId: actionFlow.flowId,
        landingId: "",
        sourceId,
        subId,
        country: dims.country,
        device: isBot ? "bot" : dims.device,
        os: dims.os,
        browser: dims.browser,
        isBot: isBot ? "1" : "0",
        referrer: dims.referrer,
        ts: tsAction,
        isUnique: unique ? 1 : 0,
        cost: clickCost,
        revenue: 0,
      });
    }
    c.header("Set-Cookie", `ct=${clickId}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`, { append: true });
    c.header("Server-Timing", `worker;dur=${(performance.now() - t0).toFixed(1)}`);
    return actionType === "show_html"
      ? c.html(actionFlow.actionPayload ?? "", 200)
      : c.text(actionFlow.actionPayload ?? "", 200);
  }

  // 2.2 Offer 决策：行 offer 优先 → flow 绑定 offer → token 绑定 offer（签发时已含 campaign 默认 offer）。
  const offerId = rowOfferId || selectedFlow?.offerId || payload.offerId;
  const offer = offerId === payload.offerId ? tokenOffer : await loadOffer(env, offerId);
  if (!offer || !offer.url) {
    return c.json({ ok: false, status: 404 }, 404);
  }
  // paused/archived offer 不跳转；旧 KV 缓存无 status 字段时按 active 处理（向后兼容）。
  if (offer.status && offer.status !== "active") {
    return c.json({ ok: false, status: 404 }, 404);
  }
  // 记录「实际决策」而不是 token 名义值：绑定 flow 被停用时 resolved 为空，
  // 避免 AE/归因把未参与的 flow 记成已使用；flow 快照整体缺失（历史数据）时保留 token 值。
  const resolvedFlowId = selectedFlow?.flowId ?? (boundFlow ? "" : payload.flowId);
  // #104-S1：命中行时 AE 记实际命中的行值；未命中行回退 flow 顶层（与旧行为一致）。
  const resolvedLandingId =
    rowLandingId || (selectedFlow ? (selectedFlow.landingId ?? "") : boundFlow ? "" : payload.landingId);

  // 3) 写 AE（非阻塞，不 await）。判重已在 2.1 前完成（#102 Uniqueness filter 需要；
  //    privacy.allowCollectingData=false 时不判重也不写 AE，只做跳转）。
  // #107：Collect clicks（streams.html）——被选中 flow 关闭采集时仍照常 302/LP，
  // 但不写 AE 统计；快照缺失（历史数据）或旧快照无字段（undefined）→ 按 true 回退，正常写。
  const ts = new Date().toISOString();
  const clickToken = await ct3.sign(
    { ...payload, clickId, offerId, flowId: resolvedFlowId, landingId: resolvedLandingId, issuedAt: ts },
    env.CLICK_TOKEN_SECRET,
  );
  if (uniqueStub && selectedFlow?.collectClicks !== false) {
    // 4) 写 AE（非阻塞，不 await）。
    const row: ClickAnalyticsRow = {
      campaignId: payload.campaignId,
      clickId,
      offerId: offerId,
      flowId: resolvedFlowId,
      landingId: resolvedLandingId,
      sourceId,
      subId,
      country: dims.country,
      device: isBot ? "bot" : dims.device,
      os: dims.os,
      browser: dims.browser,
      isBot: isBot ? "1" : "0",
      referrer: dims.referrer,
      ts,
      isUnique: unique ? 1 : 0,
      cost: clickCost,
      revenue: 0,
    };
    writeClickDataPoint(env.CLICK_AE, row);
  }

  // 5) 附 cookie 佐证（不改变判重；仅写身份 cookie 供 M3 报表佐证）
  // Set-Cookie 记录访客身份；本轮不入 DO，只经 AE 预留槽佐证。
  const cookieVal = `ct=${clickId}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`;
  c.header("Set-Cookie", cookieVal, { append: true });

  // 5.1 LP 路由（F3）：flow 绑定 landing 且 KV 有预渲染 HTML → 200 HTML；
  //     缺失时回退下面的 offer 302（不让点击落空）。
  const landingHtml = await loadLandingHtml(env, resolvedLandingId);
  if (landingHtml) {
    const workerMs = performance.now() - t0;
    c.header("Cache-Control", "no-store");
    c.header("Server-Timing", `worker;dur=${workerMs.toFixed(1)}`);
    return c.html(landingHtml, 200);
  }

  // 6) 按 Offer 跳转方式返回目标（仅来自 offers 表映射，绝不由 client 提供 URL）。
  //    每击新签的 clickToken 作为 subid 交给下游，postback 用它回查本次点击。
  const workerMs = performance.now() - t0;
  c.header("Server-Timing", `worker;dur=${workerMs.toFixed(1)}`);
  const outboundParams = campaignOutboundParams(
    campaignCfg,
    requestUrl,
    runtime,
    clickToken,
    c.req.header("referer") || "",
    sourceId,
    subId,
    keyword,
    clickCost,
  );
  const targetUrl = buildOfferRedirectUrl(offer.url, clickToken, "subid", outboundParams);
  const response = createOfferResponse(targetUrl, offer.redirectType);
  return c.newResponse(response.body, response);
});
