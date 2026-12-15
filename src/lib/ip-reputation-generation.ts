// ip-reputation-generation.ts —— 点击热路径的 IPDB 代际指针读取（KV + Cache API + isolate memo 唯一真源）。
// 代际指针在 isolate 内 memo 默认 24h（IPDB_GENERATION_TTL_SEC），避免每击多读一次 KV；
// 指针边缘缓存与 isolate memo TTL 对齐并夹到 KV 上限（缓存 24h），冷 colo 间隔点击不再逐击回中心。
// 任何读取失败都返回 null → 分类器回落 unclassified（fail-open，不阻断点击）。
import type { Env } from "../types";
import { KV_EDGE_CACHE_TTL_MAX_SEC, contentKvCacheTtlSeconds, ipdbGenerationTtlSeconds } from "./env-tuning";
import { readKvTextStatus } from "../infra/cache";

type GenerationEnv = Pick<
  Env,
  "IP_DB_CACHE" | "CLICK_CONFIG_KV_CACHE_TTL_SEC" | "IPDB_GENERATION_TTL_SEC" | "IPDB_GENERATION_TTL_MS"
>;

export type IpdbPart = "generation" | "metadata" | "bucket" | "asn_hosting" | "asn_vpn" | "carrier";
export type IpdbSource = "memo" | "cache_api" | "kv";
export type IpdbOutcome = "value" | "empty" | "error" | "miss" | "stale" | "pending";
export type ObserveIpdbRead = (
  part: IpdbPart,
  source: IpdbSource,
  outcome: IpdbOutcome,
  ms?: number,
  generation?: string,
) => void;

const GENERATION_KEY = "ipdb:idx:gen";

let generationMemo: { value: string | null; at: number; outcome: IpdbOutcome } | null = null;

export function generationKey(gen: string, base: string): string {
  return base.replace("ipdb:idx:", `ipdb:idx:${gen}:`);
}

/** gen 指针的边缘缓存 TTL：与 isolate memo（IPDB_GENERATION_TTL_SEC，默认 86400s）对齐并夹到 KV 上限。 */
function generationEdgeTtlSec(env: GenerationEnv): number {
  return Math.min(KV_EDGE_CACHE_TTL_MAX_SEC, ipdbGenerationTtlSeconds(env));
}

async function readGenerationMeta(env: GenerationEnv, gen: string, observe?: ObserveIpdbRead): Promise<string | null> {
  const started = observe ? performance.now() : 0;
  observe?.("metadata", "kv", "pending");
  let value: string | null = null;
  let outcome: IpdbOutcome = "error";
  // KV 跨键复制无序：指针可见不代表桶已可见。meta 最后写且必须完整，才把“缺桶”解释为空。
  // meta 对每个代际不可变 → 可与内容键同源长缓存。
  const metaRes = await readKvTextStatus(env.IP_DB_CACHE, `ipdb:idx:${gen}:meta`, {
    cacheTtl: contentKvCacheTtlSeconds(env),
  });
  if (metaRes.status === "hit") {
    try {
      const parsed = JSON.parse(metaRes.value) as { version?: unknown; generation?: unknown; complete?: unknown };
      if (parsed.version === 2 && parsed.generation === gen && parsed.complete === true) value = gen;
    } catch {
      value = null;
    }
    outcome = value ? "value" : "error";
  } else if (metaRes.status === "miss") {
    outcome = "empty";
  }
  observe?.("metadata", "kv", outcome, performance.now() - started, value ?? undefined);
  return value;
}

async function fetchGenerationFromKv(env: GenerationEnv, observe?: ObserveIpdbRead): Promise<string | null> {
  const started = observe ? performance.now() : 0;
  let value: string | null = null;
  let outcome: IpdbOutcome = "error";
  // #1187：裸读会退回 KV 默认 60s 边缘缓存且冷 isolate 每击回中心（实测冷击 ipdb=365ms）。
  // gen 指针边缘缓存（默认 86400s）后，冷 colo 的间隔点击不再逐击回中心。
  observe?.("generation", "kv", "pending");
  const genRes = await readKvTextStatus(env.IP_DB_CACHE, GENERATION_KEY, {
    cacheTtl: generationEdgeTtlSec(env),
  });
  if (genRes.status === "error") {
    observe?.("generation", "kv", "error", performance.now() - started);
  } else {
    const gen = genRes.status === "hit" ? genRes.value : null;
    observe?.("generation", "kv", gen ? "value" : "empty", performance.now() - started);
    if (gen) {
      value = await readGenerationMeta(env, gen, observe);
      outcome = value ? "value" : "error";
    } else {
      outcome = "empty";
    }
  }
  generationMemo = { value, at: Date.now(), outcome };
  return value;
}

export async function readGeneration(
  env: GenerationEnv,
  now: number,
  defer?: (task: Promise<unknown>) => void,
  observe?: ObserveIpdbRead,
): Promise<string | null> {
  if (generationMemo && now - generationMemo.at < ipdbGenerationTtlSeconds(env) * 1000) {
    observe?.("generation", "memo", generationMemo.outcome, 0, generationMemo.value ?? undefined);
    return generationMemo.value;
  }
  // SWR：热 isolate 已有有效代际指针且处于点击热路径时，0ms 返回旧代际，后台 waitUntil 静默刷新，
  // 消除到期时的 2 跳串行 KV（gen + meta）阻塞。
  if (generationMemo?.value && defer) {
    const generation = generationMemo.value;
    generationMemo = { ...generationMemo, at: now };
    observe?.("generation", "memo", "stale", 0, generation);
    defer(fetchGenerationFromKv(env).catch(() => null));
    return generationMemo.value;
  }
  return fetchGenerationFromKv(env, observe);
}

/** 测试/管理端可主动失效 isolate 内代际缓存。 */
export function resetIpReputationGenerationMemo(): void {
  generationMemo = null;
}
