// live-config-l1.ts —— 点击热路径的 colo-local L1 快照（命名 Cache API）。
//
// 问题（2026-12-08 实测）：生产点击 72% 至少付一次网络往返，冷 isolate 的 workerMs p50=197ms、
// p95=728ms，而同一批请求的 CPU 只有 5–124ms——瓶颈是 I/O 等待。其中最大的一笔固定成本是
// 「取选择器（全局 version + campaign epoch）」的跨区 KV 往返（实测 ~180ms），它发生在
// Cache API 内容查询**之前**，所以即使边缘缓存本来会命中，冷 isolate 也要先付这笔钱。
//
// 方案：把「已验证的配置 + 它对应的选择器」打包写进一个**稳定 URL** 的 colo-local 快照条目。
// 冷 isolate 只做 1 次 Cache API 读（0 KV / 0 D1）即可拿到完整配置并直接服务 302。
//
// 新鲜度契约（必须与既有 5s 选择器 memo 语义对齐，不得静默降级）：
// - 快照与既有 epoch 分片内容**并存**，不替换它；快照只是「上一份已验证配置 + 它的选择器」。
// - 每次快照命中都会按 CONFIG_SELECTOR_MEMO_MS 节流触发一次后台（waitUntil）选择器重验；
//   重验发现 version/epoch 变化即删除本 colo 快照，下一击走权威路径（KV 选择器 → 内容）并回填。
// - 因此最坏陈旧窗口 = 编辑后每个 colo 的**第一条**点击（随后一个 KV 往返内纠正），
//   而不是快照 TTL；TTL 只是「该 colo 完全没有后续点击」时的兜底上界。
// - 需要零陈旧窗口时把 CLICK_CONFIG_L1_SNAPSHOT 设为 off，立即回到权威路径。
import { deleteCacheEntry, readCacheJson, writeCacheJson } from "./livecfg-cache-store";

/** L1 快照条目：配置 + 产出该配置的选择器（version/代次 token）。 */
export interface LiveConfigL1Snapshot<T> {
  version: string;
  token: string | null;
  config: T;
}

const DEFAULT_BASE = "https://livecfg.internal";

/** 稳定快照 URL：不含 version/token，故冷 isolate 无需先读 KV 即可构造（v3 瘦 CampaignDecisionBlockV3）。 */
export function l1SnapshotUrl(campaignId: string, base?: string): string {
  return `${base ?? DEFAULT_BASE}/__livecfg/v3/latest/${campaignId}`;
}

function isSnapshotShape(value: unknown): value is { version: string; token: string | null; config: unknown } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const o = value as Record<string, unknown>;
  return typeof o.version === "string" && (o.token === null || typeof o.token === "string") && "config" in o;
}

/** 形状校验：选择器字段合法且 config 通过调用方的领域校验才接受；否则视为无效 → 回源。 */
export function parseL1Snapshot<T>(
  value: unknown,
  isConfig: (candidate: unknown) => candidate is T,
): LiveConfigL1Snapshot<T> | null {
  if (!isSnapshotShape(value)) return null;
  if (!isConfig(value.config)) return null;
  return { version: value.version, token: value.token, config: value.config };
}

/** 读 colo-local 快照；未命中/形状不符/无 caches → null（调用方走权威路径）。 */
export async function readL1Snapshot<T>(
  campaignId: string,
  base: string | undefined,
  isConfig: (candidate: unknown) => candidate is T,
): Promise<LiveConfigL1Snapshot<T> | null> {
  if (!campaignId) return null;
  const raw = await readCacheJson<unknown>(l1SnapshotUrl(campaignId, base), (_v): _v is unknown => true);
  return raw === undefined ? null : parseL1Snapshot(raw, isConfig);
}

/** 写 colo-local 快照（fire-and-forget 由调用方决定；失败静默）。 */
export async function writeL1Snapshot<T>(
  campaignId: string,
  base: string | undefined,
  snapshot: LiveConfigL1Snapshot<T>,
  ttlSeconds: number,
): Promise<void> {
  if (!campaignId) return;
  await writeCacheJson(l1SnapshotUrl(campaignId, base), snapshot, ttlSeconds);
}

/** 删除本 colo 快照（Cache API delete 仅当前 colo 生效，故只能作为 best-effort）。 */
export async function deleteL1Snapshot(campaignId: string, base: string | undefined): Promise<void> {
  if (!campaignId) return;
  await deleteCacheEntry(l1SnapshotUrl(campaignId, base));
}

/**
 * 后台重验节流：同 campaign 距上次重验不足 intervalMs 则跳过，避免每击都付 KV 读。
 * 返回 true 表示本次应当发起重验（调用方负责记录时间戳）。
 */
export function l1RevalidationDue(
  state: Map<string, number>,
  campaignId: string,
  now: number,
  intervalMs: number,
): boolean {
  if (intervalMs <= 0) return true;
  const last = state.get(campaignId);
  return last === undefined || now - last >= intervalMs;
}
