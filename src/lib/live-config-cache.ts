// live-config-cache.ts —— #379 P1：点击热路径的「版本化」路由配置 + Landing HTML 边缘缓存。
//
// 目标：热点击对 live-config 与 landing HTML 都零 D1 读（现在 config ≈50ms、landing ≈47ms）。
//
// 全局配置版本：
// - KV key `livecfg:v1:version` 存随机 token（crypto.randomUUID()）。管理写路径成功后 bump
//   （覆写新 token）。版本变更 → 缓存 key 变化 → 旧 key 靠 TTL(300s) 自然过期，无需 purge。
// - 版本读取：isolate 内 memo ≥5s 后才回 KV；KV 不可用/缺失/抛错 → 视为 null，走「直接回源 D1
//   且不写缓存」的降级路径（绝不用常量版本冒充）。版本不随每次点击读 KV。
//
// 键与值：
// - config ：`livecfg:v2:<version>:<campaignId>` → loadLiveClickConfig 完整返回值的 JSON。
// - landing：`livecfg:v2:<version>:landing:<landingId>` → { html, available } 等价 loadLandingHtml。
// 两者 TTL 默认 300s（CLICK_CONFIG_CACHE_TTL 可覆盖）。
//
// Cache API L1：
// - KV 之前先查 caches.default；key 用 URL `https://livecfg.internal/v2/<version>/<campaignId>`
//   （landing 同理），`Cache-Control: max-age=60`。无 caches（node 单测）或读写失败 → 静默跳过。
// - 命中解析失败 → 删除该条目并回源。
//
// 热路径约束（配额）：
// - 读顺序：isolate memo(≤2s) → Cache API → KV（仅 miss）→ D1。版本号独立 memo(≥5s)。
// - 任何 KV/Cache 写都在点击响应路径上 fire-and-forget（不 await；内部 try/catch），绝无新增 KV 键。
// - 不新增 D1 查询：cold fill 只复用 loadLiveClickConfig 的一次 batch 与 loadLandingHtml 的一次读。
// - 命中/回源类型经 onSource 回报（memo|cache|kv|d1），供线上统计命中率。
import { loadLiveClickConfig } from "./live-click-config";
import { hotPathSession, hotPathReadMode, type HotPathReadMode } from "./hot-path-session";
import { landingConfigKey } from "./landing-config";
import { flowCampaignReferencesSql } from "./flow-visibility";
import type { D1Database } from "@cloudflare/workers-types";
import type { Env } from "../types";

/** loadLiveClickConfig 的完整返回形状（含 null=不可用）。 */
export type LiveConfig = Awaited<ReturnType<typeof loadLiveClickConfig>>;

/** loadLandingHtml 的返回形状（等价原 click.ts 私有实现）。 */
export interface LandingHtmlValue {
  available: boolean;
  html: string | null;
}

/** 缓存命中/回源来源：memo=进程内、cache=Cache API、kv=KV、d1=回源 D1。 */
export type LiveConfigCacheSource = "memo" | "cache" | "kv" | "d1";

export type LiveConfigLoader = (
  database: D1Database,
  campaignId: string,
  readMode: HotPathReadMode,
) => Promise<LiveConfig>;

const defaultLoader: LiveConfigLoader = (database, campaignId, readMode) =>
  loadLiveClickConfig(database, campaignId, readMode);

export type LandingHtmlLoader = (env: Env, landingId: string) => Promise<LandingHtmlValue | null>;

const defaultLandingLoader: LandingHtmlLoader = (env, landingId) => loadLandingHtml(env, landingId);

interface LiveConfigCache {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

const kv = (env: Env): LiveConfigCache | null =>
  (env.DOMAIN_CONFIG_CACHE as unknown as LiveConfigCache | undefined) ?? null;

export const liveConfigVersionKey = "livecfg:v1:version";
export const liveConfigCacheKey = (version: string, campaignId: string): string =>
  `livecfg:v2:${version}:${campaignId}`;
export const landingHtmlCacheKey = (version: string, landingId: string): string =>
  `livecfg:v2:${version}:landing:${landingId}`;
/**
 * #perf 容量判定缓存键（由 offer-capacity-cache 使用）。放在本模块是因为 `livecfg:v2:` 命名空间
 * 与失效逻辑都归这里；键类型显式分段，避免和 campaign id / `landing:` 前缀混淆。
 */
export const capacityCacheKey = (version: string, offerId: string): string => `livecfg:v2:${version}:cap:${offerId}`;
// Cache API 的 key URL 必须落在本 zone 内（Workers Cache API 的 put 限制），
// 因此由调用方传入请求 origin；测试/无 origin 时回退内部占位 host。
const DEFAULT_CACHE_BASE = "https://livecfg.internal";
const configApiUrl = (version: string, campaignId: string, base = DEFAULT_CACHE_BASE): string =>
  `${base}/__livecfg/v2/${version}/${campaignId}`;
const landingApiUrl = (version: string, landingId: string, base = DEFAULT_CACHE_BASE): string =>
  `${base}/__livecfg/v2/${version}/landing/${landingId}`;

const DEFAULT_TTL_SECONDS = 300;
const MAX_TTL_SECONDS = 86_400;
const CACHE_API_MAX_AGE_SECONDS = 60;

const MEMO_TTL_MS = 2_000;
const MEMO_MAX_ENTRIES = 200;
const VERSION_MEMO_TTL_MS = 5_000;

/** 单 isolate 短时 memo：跳过 KV/含 DB 往返承接同 campaign 突发。有界、过期即弃。 */
const liveConfigMemo = new Map<string, { savedAt: number; config: LiveConfig }>();

/** 全局版本 memo：null = 无条目；value 可为 null（版本不可用/缺失）。 */
let versionMemo: { at: number; value: string | null } | null = null;

/** 测试/运维用：清空全部进程内 memo（隔离单测，不改变写入语义）。 */
export function resetLiveConfigCacheMemos(): void {
  liveConfigMemo.clear();
  versionMemo = null;
}

function memoGet(memoKey: string): LiveConfig | null {
  const entry = liveConfigMemo.get(memoKey);
  if (!entry) return null;
  if (Date.now() - entry.savedAt > MEMO_TTL_MS) {
    liveConfigMemo.delete(memoKey);
    return null;
  }
  return entry.config;
}

function memoSet(memoKey: string, config: LiveConfig): void {
  liveConfigMemo.set(memoKey, { savedAt: Date.now(), config });
  if (liveConfigMemo.size > MEMO_MAX_ENTRIES) {
    const oldest = liveConfigMemo.keys().next().value;
    if (oldest !== undefined) liveConfigMemo.delete(oldest);
  }
}

/** 形状校验：只认完整的路由图；半成品/空对象视为无效 → 回源 D1。 */
function isLiveConfig(value: unknown): value is LiveConfig {
  if (!value || typeof value !== "object") return false;
  const o = value as Record<string, unknown>;
  return (
    !!o.campaign &&
    typeof o.campaign === "object" &&
    !!o.campaignConfig &&
    typeof o.campaignConfig === "object" &&
    Array.isArray(o.flows) &&
    !!o.runtimeSettings &&
    typeof o.runtimeSettings === "object" &&
    !!o.sourceAliases &&
    typeof o.sourceAliases === "object"
  );
}

function isLandingValue(value: unknown): value is LandingHtmlValue {
  if (!value || typeof value !== "object") return false;
  const o = value as Record<string, unknown>;
  return typeof o.available === "boolean" && (typeof o.html === "string" || o.html === null);
}

function parseConfig(raw: string | null | undefined): LiveConfig | null {
  if (raw === null || raw === undefined || raw === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return isLiveConfig(parsed) ? parsed : null;
}

function parseLanding(raw: string | null | undefined): LandingHtmlValue | null {
  if (raw === null || raw === undefined || raw === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return isLandingValue(parsed) ? parsed : null;
}

/** TTL 秒数：可经 CLICK_CONFIG_CACHE_TTL 覆盖，非法/越界回落默认 300。 */
export function liveConfigCacheTtlSeconds(env: Env): number {
  const raw = Number(env.CLICK_CONFIG_CACHE_TTL);
  if (Number.isFinite(raw) && raw > 0) return Math.min(raw, MAX_TTL_SECONDS);
  return DEFAULT_TTL_SECONDS;
}

/** 全局配置版本：isolate memo(≥5s) → KV。不可用（缺失/抛错/无 KV）→ null。绝不随点击读 KV。 */
export async function readLiveConfigVersion(env: Env): Promise<string | null> {
  if (versionMemo && Date.now() - versionMemo.at <= VERSION_MEMO_TTL_MS) return versionMemo.value;
  const cache = kv(env);
  let value: string | null = null;
  if (cache && typeof cache.get === "function") {
    try {
      const raw = await cache.get(liveConfigVersionKey);
      value = raw && raw.trim() ? raw.trim() : null;
    } catch {
      value = null;
    }
  }
  versionMemo = { at: Date.now(), value };
  return value;
}

/** 管理写路径成功后的全局版本 bump：覆写新随机 token（best-effort，失败 TTL 兜底）。 */
export async function bumpLiveConfigVersion(env: Env): Promise<void> {
  const cache = kv(env);
  const token = crypto.randomUUID();
  if (!cache || typeof cache.put !== "function") {
    versionMemo = { at: Date.now(), value: null };
    return;
  }
  try {
    await cache.put(liveConfigVersionKey, token);
    versionMemo = { at: Date.now(), value: token };
    liveConfigMemo.clear();
  } catch {
    console.warn({ event: "livecfg_cache_version_bump_failed" });
    versionMemo = { at: Date.now(), value: null };
  }
}

/** Cache API：`caches.default` 存在时使用；命中/写失败一律静默降级。 */
interface ApiCache {
  match(request: Request | string): Promise<Response | undefined>;
  put(request: Request | string, response: Response): Promise<void>;
  delete(request: Request | string): Promise<boolean>;
}

function apiCache(): ApiCache | null {
  const cachesGlobal = (globalThis as { caches?: { default?: ApiCache } }).caches;
  if (!cachesGlobal || typeof cachesGlobal !== "object") return null;
  const api = cachesGlobal.default;
  return api && typeof api === "object" ? api : null;
}

async function readApiJson<T>(url: string, validate: (value: unknown) => value is T): Promise<T | undefined> {
  const cache = apiCache();
  if (!cache || typeof cache.match !== "function") return undefined;
  let res: Response | undefined;
  try {
    res = await cache.match(url);
  } catch {
    return undefined;
  }
  if (!res) return undefined;
  try {
    const text = await res.text();
    const parsed = JSON.parse(text) as unknown;
    if (validate(parsed)) return parsed;
  } catch {
    /* 落到删除 + 回源 */
  }
  try {
    await cache.delete(url);
  } catch {
    /* 删除失败不影响回源 */
  }
  return undefined;
}

async function writeApiJson(url: string, value: unknown): Promise<void> {
  const cache = apiCache();
  if (!cache || typeof cache.put !== "function") return;
  try {
    await cache.put(
      url,
      new Response(JSON.stringify(value), { headers: { "cache-control": `max-age=${CACHE_API_MAX_AGE_SECONDS}` } }),
    );
  } catch {
    /* 写失败不影响本次响应 */
  }
}

/** fire-and-forget 填缓存：memo 同步落地（下次点击可命中）；KV + Cache API 不 await。 */
function fillConfigCache(
  env: Env,
  version: string,
  campaignId: string,
  apiUrl: string,
  key: string,
  config: LiveConfig,
) {
  memoSet(`${version}:${campaignId}`, config);
  const cache = kv(env);

  void writeApiJson(apiUrl, config);
  if (cache && typeof cache.put === "function") {
    cache.put(key, JSON.stringify(config), { expirationTtl: liveConfigCacheTtlSeconds(env) }).catch(() => {
      /* 缓存写失败不影响本次请求；下次回源 D1 重填。 */
    });
  }
}

/** fire-and-forget 填 landing 缓存：同样不 await。 */
function fillLandingCache(
  env: Env,
  version: string,
  landingId: string,
  apiUrl: string,
  key: string,
  value: LandingHtmlValue,
) {
  const cache = kv(env);

  void writeApiJson(apiUrl, value);
  if (cache && typeof cache.put === "function") {
    cache.put(key, JSON.stringify(value), { expirationTtl: liveConfigCacheTtlSeconds(env) }).catch(() => {
      /* 写失败忽略（HTML 可能较大，KV 25MB 上限内；失败下次回源重填）。 */
    });
  }
}

/**
 * 读 live-config：版本 memo → config memo → Cache API → KV(仅 miss) → D1。
 * 版本不可用（null）→ 直接回源 D1 且不写任何缓存（不冒充常量版本）。
 * onSource 回报本次来源（memo|cache|kv|d1），供线上统计命中率/回源率；不新增 KV 写。
 */
export async function readLiveClickConfigCached(
  env: Env,
  campaignId: string,
  readMode: HotPathReadMode = "replica",
  loader: LiveConfigLoader = defaultLoader,
  onSource?: (source: LiveConfigCacheSource) => void,
  cacheBase?: string,
): Promise<LiveConfig> {
  if (!campaignId) return null;
  const version = await readLiveConfigVersion(env);
  if (version === null) {
    onSource?.("d1");
    return loader(env.DB, campaignId, readMode);
  }

  const memoKey = `${version}:${campaignId}`;
  const memo = memoGet(memoKey);
  if (memo) {
    onSource?.("memo");
    return memo;
  }

  const cache = kv(env);
  const apiUrl = configApiUrl(version, campaignId, cacheBase);
  const key = liveConfigCacheKey(version, campaignId);
  const api = await readApiJson(apiUrl, isLiveConfig);
  if (api) {
    memoSet(memoKey, api);
    onSource?.("cache");
    return api;
  }

  if (cache && typeof cache.get === "function") {
    try {
      const hit = parseConfig(await cache.get(key));
      if (hit) {
        memoSet(memoKey, hit);
        onSource?.("kv");
        return hit;
      }
    } catch {
      /* 缓存读故障不影响正确性：退化回 D1。 */
    }
  }

  const config = await loader(env.DB, campaignId, readMode);
  onSource?.("d1");
  if (config) fillConfigCache(env, version, campaignId, apiUrl, key, config);
  return config;
}

/** 读 Landing HTML：版本 → Cache API → KV → DB。命中零 D1；未命中回源一次并 fire-and-forget 写缓存。 */
export async function readLandingHtmlCached(
  env: Env,
  landingId: string,
  loader: LandingHtmlLoader = defaultLandingLoader,
  cacheBase?: string,
): Promise<LandingHtmlValue | null> {
  if (!landingId) return null;
  const version = await readLiveConfigVersion(env);
  if (version === null) return loader(env, landingId); // 降级：直接回源，不写缓存

  const cache = kv(env);
  const apiUrl = landingApiUrl(version, landingId, cacheBase);
  const api = await readApiJson(apiUrl, isLandingValue);
  if (api) return api;

  if (cache && typeof cache.get === "function") {
    try {
      const hit = parseLanding(await cache.get(landingHtmlCacheKey(version, landingId)));
      if (hit) return hit;
    } catch {
      /* 退化回源 */
    }
  }

  const value = await loader(env, landingId);
  if (value) fillLandingCache(env, version, landingId, apiUrl, landingHtmlCacheKey(version, landingId), value);
  return value;
}

/** 回源读当前 active Landing HTML（原 click.ts 私有实现迁移至此，供缓存 miss 回源）。 */
export async function loadLandingHtml(env: Env, landingId: string): Promise<LandingHtmlValue | null> {
  if (!landingId) return null;
  if (env.DB) {
    const db = hotPathSession(env.DB, hotPathReadMode(env.CLICK_READ_MODE));
    const row = await db
      .prepare("SELECT html FROM landings WHERE id=? AND state='active' AND archived_at IS NULL")
      .bind(landingId)
      .first<{ html: string | null }>();
    return { available: !!row, html: row?.html?.trim() ? row.html : null };
  }
  return { available: true, html: await env.DOMAIN_CONFIG_CACHE.get(landingConfigKey(landingId)) };
}

/**
 * 主动失效（单 campaign 当前版本 key + memo）。管理写路径已改用 bump 全局版本（更省、一次写清全量），
 * 本函数保留供精确清理与旧调用兼容。版本从 KV 直读（绕过 memo），避免清理读到旧版本。
 */
export async function invalidateLiveClickConfig(env: Env, campaignId?: string): Promise<void> {
  if (!campaignId) return;
  liveConfigMemo.clear();
  const cache = kv(env);
  if (!cache || typeof cache.get !== "function" || typeof cache.delete !== "function") return;
  let version: string | null = null;
  try {
    const raw = await cache.get(liveConfigVersionKey);
    version = raw && raw.trim() ? raw.trim() : null;
  } catch {
    version = null;
  }
  versionMemo = { at: Date.now(), value: version };
  if (!version) return;
  try {
    await cache.delete(liveConfigCacheKey(version, campaignId));
  } catch {
    console.warn({ event: "livecfg_cache_invalidate_failed", campaignId });
  }
}

/** #445：受影响 Campaign 集合。取所有引用路径，宁可多清也不能漏清（漏清=陈旧路由）。
 *  #622 三态：complete=全部引用路径成功（ids 可为空=完整空）；incomplete=任一路径异常/畸形/截断/溢出，
 *  调用方必须保守回退，不得把已知子集当精准成功。 */
type AffectedSet = { status: "complete"; ids: string[] } | { status: "incomplete"; stage: string };
type ReadRows = { ok: true; rows: string[] } | { ok: false };

/** 定向失效上限：唯一 Campaign 达到该值即视为溢出（保守回退），与 invalidateConfigForEntity 守卫一致。 */
const MAX_TARGETED = 200;
/** Network 候选语义上限（LIMIT 51 sentinel 的完好边界）。 */
const NETWORK_OFFER_BATCH = 50;

/** 有界去重累积：唯一 Campaign 达到 MAX_TARGETED 即返回 true（溢出），不 spread/物化超大结果集（防 RangeError）。 */
function accumulateCampaigns(target: Set<string>, rows: string[]): boolean {
  for (const cid of rows) {
    if (target.has(cid)) continue;
    if (target.size >= MAX_TARGETED) return true;
    target.add(cid);
  }
  return false;
}

/** 所选字段必须存在且为 string|number（D1 关联 ID 型别）；缺失/错误类型 = 畸形行，不算真实空。 */
function isRowField(row: unknown, field: string): boolean {
  if (!row || typeof row !== "object" || Array.isArray(row)) return false;
  const value = (row as Record<string, unknown>)[field];
  return typeof value === "string" || typeof value === "number";
}

async function affectedCampaignIds(env: Env, entity: string, id: string): Promise<AffectedSet> {
  if (!env.DB || !id) return { status: "incomplete", stage: "db-unavailable" };
  const db = env.DB;
  /** 异常 / success!==true / results 非数组 / 畸形行一律 { ok:false }，与「真实空」分开，绝不吞成空。 */
  const collect = async (sql: string, ...params: unknown[]): Promise<ReadRows> => {
    try {
      const res = await db
        .prepare(sql)
        .bind(...params)
        .all<{ campaign_id: string | number }>();
      if (!res || res.success !== true || !Array.isArray(res.results)) return { ok: false };
      const rows: string[] = [];
      for (const row of res.results) {
        if (!isRowField(row, "campaign_id")) return { ok: false };
        const value = String(row.campaign_id);
        if (value) rows.push(value);
      }
      return { ok: true, rows };
    } catch {
      return { ok: false };
    }
  };
  // D1 caps bound parameters at 100 per statement. An unbounded `IN (...)` throws once a shared
  // Flow is referenced widely, and every reader here swallows that error as empty → invalidation
  // silently misses Campaigns → stale routing. Each statement is chunked by how many times its
  // placeholder list repeats, so the binds stay under the cap instead of hoping the fan-out is small.
  // flowCampaignReferencesSql and the offer-reference UNION both repeat their list → 49 and 33.
  const chunkBy = <T>(values: T[], size: number): T[][] => {
    const out: T[][] = [];
    for (let index = 0; index < values.length; index += size) out.push(values.slice(index, index + size));
    return out;
  };
  if (entity === "campaigns") return { status: "complete", ids: [id] };
  const flowCampaigns = async (
    flowIds: string[],
  ): Promise<{ status: "ok"; ids: string[] } | { status: "overflow" } | { status: "failed" }> => {
    const unique = [...new Set(flowIds.filter(Boolean))];
    const campaigns = new Set<string>();
    for (const chunk of chunkBy(unique, 49)) {
      const placeholders = chunk.map(() => "?").join(",");
      const got = await collect(flowCampaignReferencesSql(placeholders), ...chunk, ...chunk);
      if (!got.ok) return { status: "failed" };
      if (accumulateCampaigns(campaigns, got.rows)) return { status: "overflow" };
    }
    return { status: "ok", ids: [...campaigns] };
  };
  const flowIds = async (sql: string, ...params: unknown[]): Promise<ReadRows> => {
    try {
      const res = await db
        .prepare(sql)
        .bind(...params)
        .all<{ id: string | number }>();
      if (!res || res.success !== true || !Array.isArray(res.results)) return { ok: false };
      const rows: string[] = [];
      for (const row of res.results) {
        if (!isRowField(row, "id")) return { ok: false };
        const value = String(row.id);
        if (value) rows.push(value);
      }
      return { ok: true, rows };
    } catch {
      return { ok: false };
    }
  };
  if (entity === "flows") {
    const fc = await flowCampaigns([id]);
    if (fc.status === "overflow") return { status: "incomplete", stage: "targeted-overflow" };
    if (fc.status === "failed") return { status: "incomplete", stage: "flow-campaign-refs-failed" };
    return { status: "complete", ids: fc.ids };
  }
  if (entity === "offers") {
    const referencing = await flowIds(
      `SELECT id FROM flows WHERE offer_id = ?
       UNION SELECT flow_id AS id FROM flow_offer_pool WHERE offer_id = ?
       UNION SELECT flow_id AS id FROM flow_schema_rows WHERE offer_id = ?`,
      id,
      id,
      id,
    );
    if (!referencing.ok) return { status: "incomplete", stage: "offer-refs-union-failed" };
    const [flowCams, defaults] = await Promise.all([
      flowCampaigns(referencing.rows),
      collect("SELECT id AS campaign_id FROM campaigns WHERE default_offer_id=?", id),
    ]);
    if (flowCams.status === "overflow") return { status: "incomplete", stage: "targeted-overflow" };
    if (flowCams.status === "failed") return { status: "incomplete", stage: "flow-campaign-refs-failed" };
    if (!defaults.ok) return { status: "incomplete", stage: "default-offer-refs-failed" };
    const merged = new Set<string>();
    if (accumulateCampaigns(merged, flowCams.ids)) return { status: "incomplete", stage: "targeted-overflow" };
    if (accumulateCampaigns(merged, defaults.rows)) return { status: "incomplete", stage: "targeted-overflow" };
    return { status: "complete", ids: [...merged] };
  }
  if (entity === "landings") {
    const referencing = await flowIds(
      `SELECT id FROM flows WHERE landing_id = ?
       UNION SELECT flow_id AS id FROM flow_landing_pool WHERE landing_id = ?
       UNION SELECT flow_id AS id FROM flow_schema_rows WHERE landing_id = ?`,
      id,
      id,
      id,
    );
    if (!referencing.ok) return { status: "incomplete", stage: "landing-refs-union-failed" };
    const fc = await flowCampaigns(referencing.rows);
    if (fc.status === "overflow") return { status: "incomplete", stage: "targeted-overflow" };
    if (fc.status === "failed") return { status: "incomplete", stage: "flow-campaign-refs-failed" };
    return { status: "complete", ids: fc.ids };
  }
  if (entity === "networks" || entity === "sources") {
    // 网络/来源经 Offer 影响路由：先取该网络下的 Offer，再取其引用 Campaign。
    if (entity === "sources") {
      const rows = await collect("SELECT id AS campaign_id FROM campaigns WHERE default_source_id=?", id);
      if (!rows.ok) return { status: "incomplete", stage: "default-source-refs-failed" };
      const merged = new Set<string>();
      if (accumulateCampaigns(merged, rows.rows)) return { status: "incomplete", stage: "targeted-overflow" };
      return { status: "complete", ids: [...merged] };
    }
    // #622 有界 sentinel：LIMIT 50 的截断不能被当作完整。基线实测 51 个 Offer 才溢出，
    // 故以 LIMIT 51 探测：51 行 = 候选被截断 → 保守回退；≤50 保持既有 33 分块（≤99 binds）。
    const offers = await flowIds("SELECT id FROM offers WHERE network_id = ? LIMIT 51", id);
    if (!offers.ok) return { status: "incomplete", stage: "network-offers-read-failed" };
    if (offers.rows.length > NETWORK_OFFER_BATCH) return { status: "incomplete", stage: "network-offers-truncated" };
    if (offers.rows.length === 0) return { status: "complete", ids: [] };
    const merged = new Set<string>();
    const referencing: string[] = [];
    // This UNION repeats the placeholder list three times → 33 ids = 99 binds, just under the cap.
    for (const chunk of chunkBy(offers.rows, 33)) {
      const placeholders = chunk.map(() => "?").join(",");
      const got = await flowIds(
        `SELECT id FROM flows WHERE offer_id IN (${placeholders})
         UNION SELECT flow_id AS id FROM flow_offer_pool WHERE offer_id IN (${placeholders})
         UNION SELECT flow_id AS id FROM flow_schema_rows WHERE offer_id IN (${placeholders})`,
        ...chunk,
        ...chunk,
        ...chunk,
      );
      if (!got.ok) return { status: "incomplete", stage: "offer-in-refs-failed" };
      // 逐项 push：避免 spread 超大结果集（RangeError）；最终按去重后 Campaign 数由 flowCampaigns 有界化。
      for (const flowId of got.rows) referencing.push(flowId);
    }
    const fc = await flowCampaigns(referencing);
    if (fc.status === "overflow") return { status: "incomplete", stage: "targeted-overflow" };
    if (fc.status === "failed") return { status: "incomplete", stage: "flow-campaign-refs-failed" };
    if (accumulateCampaigns(merged, fc.ids)) return { status: "incomplete", stage: "targeted-overflow" };
    // #622 补充：Network Offer 仅作 Campaign 默认引用（不经任何 Flow）也必须失效——
    // default_offer_id IN 批取（≤50 个网络 Offer，binds ≤50），并入同一去重/200 阈值。
    const offerPlaceholders = offers.rows.map(() => "?").join(",");
    const defaults = await collect(
      `SELECT id AS campaign_id FROM campaigns WHERE default_offer_id IN (${offerPlaceholders})`,
      ...offers.rows,
    );
    if (!defaults.ok) return { status: "incomplete", stage: "default-offer-refs-failed" };
    if (accumulateCampaigns(merged, defaults.rows)) return { status: "incomplete", stage: "targeted-overflow" };
    return { status: "complete", ids: [...merged] };
  }
  return { status: "incomplete", stage: "entity-unsupported" };
}

/**
 * #445 定向失效：只清受影响 Campaign 的快照键，避免「改一个 Offer 让全站冷读」。
 * 影响面无法确定、引用过多或开关要求时回退全局 bump（保守，绝不放行陈旧路由）。
 *
 * #622 三态：complete 空 → 零版本读写、零 delete、零 memo 清理；complete 非空 → 只定向唯一去重后的
 * Campaign 键（不误伤无关键）；incomplete（异常/无 DB/畸形/有界截断/引用溢出 >200）→ 保守全局 bump 一次 +
 * 稳定原因事件（不含原始错误、参数、token/ID），已知子集绝不当作精准成功。
 * 显式 `CLICK_CACHE_INVALIDATION=global` 仍是 rollback 开关。
 *
 * 注意：定向失效**不**覆盖容量判定缓存（`<version>:cap:<offerId>`）。那是有意的——
 * 容量条目自带回源时间戳，陈旧上限严格等于自身 TTL（默认 2s），不需要跨 PoP purge；
 * 而在此处 `delete` 单个 cap 键既清不掉别的 PoP 的 Cache API/isolate memo，又会造成
 * 「改完立即生效」的错觉。要即时生效只能是全局 bump（`CLICK_CACHE_INVALIDATION=global`）。
 */
export async function invalidateConfigForEntity(env: Env, entity: string, id: string): Promise<void> {
  if (env.CLICK_CACHE_INVALIDATION === "global") return bumpLiveConfigVersion(env);
  let affected: AffectedSet;
  try {
    affected = await affectedCampaignIds(env, entity, id);
  } catch {
    // 顶层意外分类兜底（评审要求恢复）：任何未预期异常都不能静默放行或半定向。
    return conservativeInvalidationFallback(env, "unexpected-classification");
  }
  if (affected.status !== "complete") return conservativeInvalidationFallback(env, affected.stage);
  if (affected.ids.length === 0) return; // 完整空：无版本读写、无 delete、无 memo 清理
  if (affected.ids.length > MAX_TARGETED) return conservativeInvalidationFallback(env, "targeted-overflow");
  for (const campaignId of affected.ids) await invalidateLiveClickConfig(env, campaignId);
}

/** 保守回退：部分失败不得把已知子集计为成功；事件只含稳定枚举 stage，不带原始错误/参数/token/ID。 */
function conservativeInvalidationFallback(env: Env, stage: string): Promise<void> {
  console.warn({ event: "livecfg_invalidation_incomplete", stage });
  return bumpLiveConfigVersion(env);
}
