// 三层唯一性共享契约（docs/uniqueness-three-layer-design-2026-11-15.md）。
// - campaign 层 + stream 层判定在 UniqueShard（src/durable/UniqueShard.ts）。
// - global 层判定在 GlobalUniqueShard（src/durable/GlobalUniqueShard.ts），按身份哈希 N=16 分片。
// 两个 DO 共用同一 TTL（默认 24h 固定窗口）、清理间隔与 seen 记录判据（§3 方案 A / §1.3 对齐 Keitaro cookies_ttl）。
// 本文件提取自 UniqueShard 的共享常量与判据，供两 DO 及 click 链路的 global 分片命名共用。

// #347 P0（A1 差异 #5）：默认窗口 30min → 24h，对齐 Keitaro Campaign.cookies_ttl 默认 24（小时）；
// campaign.cookies_ttl（秒）仍可覆盖（clampUniqueTtlMs）。
export const DEFAULT_UNIQUE_KEY_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_UNIQUE_KEY_TTL_MS = 31_536_000 * 1000; // 365d 上限
// #753 子系统 C：清理周期 60s → 4h。索引化 seen_keys（WHERE exp <= ? LIMIT N）使过期回收一次即可
// 成批完成，不再需要高频逐键扫描；空表（无过期 + 无存活行时）不调度 Alarm（见 UniqueSqlCore.alarm）。
export const SEEN_CLEANUP_INTERVAL_MS = 14_400_000;
export const SEEN_CLEANUP_BATCH = 32;

/** #753：seen:* 写入模式开关。dual=双写 seen_keys+KV（迁移过渡，读任一层都不丢判重）；sqlite=只写新表（收敛）。 */
export type SeenWriteMode = "dual" | "sqlite";
export const SEEN_WRITE_MODE: SeenWriteMode = "dual";

export interface SeenRecord {
  firstSeen: number;
  expiresAt: number;
}

export function validSeenRecord(value: unknown): value is SeenRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<SeenRecord>;
  return (
    typeof record.firstSeen === "number" &&
    Number.isFinite(record.firstSeen) &&
    typeof record.expiresAt === "number" &&
    Number.isFinite(record.expiresAt) &&
    record.expiresAt > record.firstSeen
  );
}

/** 固定窗口 TTL 夹取：界内保留，缺失回退默认（24h），超出 365d 截断。 */
export function clampUniqueTtlMs(ttlMs?: number): number {
  return Number.isFinite(ttlMs) && ttlMs! > 0
    ? Math.min(Math.max(1, Math.trunc(ttlMs!)), MAX_UNIQUE_KEY_TTL_MS)
    : DEFAULT_UNIQUE_KEY_TTL_MS;
}

/** FNV-1a 32 位稳定哈希（无网络、无状态；与 click.ts 抽签 hash32 同算法）。 */
export function fnv1a32(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// N=16 一票否决项不可变（设计 §3 方案 A / §5 风险 1）：分片数变更会重排身份→判重键重置。
export const GLOBAL_UNIQUE_SHARD_COUNT = 16;

/** global 层 DO 分片名 g0..g15。hash(ip|ua) % 16 决定，同一身份恒进同片（避免单实例全 tracker 热点）。
 * #455 第二段：带 colo 时在名字后追加入口 colo（`g3@AMS`），让这一层也落在入口 colo 本地——
 * 按纯身份分片时全球点击仍要跨洲往返到同一实例（生产实测 209ms，占点击耗时 60%+）。
 * colo 为空或 scope=global 时保持旧名字，作为回滚与测试兼容路径。 */
export function globalShardName(ip: string, ua: string, colo?: string, scope?: string): string {
  const shard = `g${fnv1a32(`${ip}|${ua}`) % GLOBAL_UNIQUE_SHARD_COUNT}`;
  return scope === "global" || !colo ? shard : `${shard}@${colo}`;
}
