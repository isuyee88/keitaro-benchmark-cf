import { describe, expect, it } from "vitest";
import {
  clampUniqueTtlMs,
  DEFAULT_UNIQUE_KEY_TTL_MS,
  fnv1a32,
  globalShardName,
  GLOBAL_UNIQUE_SHARD_COUNT,
  MAX_UNIQUE_KEY_TTL_MS,
  validSeenRecord,
} from "./uniqueness";

describe("global 分片与 TTL 契约（#347 Phase 2）", () => {
  it("clampUniqueTtlMs：缺失回退默认 24h，负/界外截断到 365d，整数化", () => {
    expect(clampUniqueTtlMs()).toBe(DEFAULT_UNIQUE_KEY_TTL_MS);
    expect(clampUniqueTtlMs(0)).toBe(DEFAULT_UNIQUE_KEY_TTL_MS);
    expect(clampUniqueTtlMs(-5)).toBe(DEFAULT_UNIQUE_KEY_TTL_MS);
    expect(clampUniqueTtlMs(60_000)).toBe(60_000);
    expect(clampUniqueTtlMs(1.99)).toBe(1);
    expect(clampUniqueTtlMs(MAX_UNIQUE_KEY_TTL_MS * 2)).toBe(MAX_UNIQUE_KEY_TTL_MS);
  });

  it("globalShardName：hash(ip|ua) % 16 决定，同一身份恒进同片、确定性", () => {
    const name = globalShardName("1.2.3.4", "Mozilla/5.0");
    expect(name).toMatch(/^g\d{1,2}$/);
    expect(globalShardName("1.2.3.4", "Mozilla/5.0")).toBe(name); // 确定性
    // 分片名落 0..15 界内
    const index = Number(name.slice(1));
    expect(index).toBeGreaterThanOrEqual(0);
    expect(index).toBeLessThan(GLOBAL_UNIQUE_SHARD_COUNT);
    // 与 FNV 一致性：globalShardName = g + fnv % 16
    expect(index).toBe(fnv1a32("1.2.3.4|Mozilla/5.0") % GLOBAL_UNIQUE_SHARD_COUNT);
  });

  it("分布：一批不同身份至少覆盖到多个分片（N=16 均摊才成立）", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) seen.add(globalShardName(`1.1.${i % 256}.${i % 16}`, `UA-${i}`));
    expect(seen.size).toBeGreaterThan(8); // 合理均匀 → 覆盖过半
  });

  it("validSeenRecord：合法记录通过，缺字段/非法拒绝", () => {
    expect(validSeenRecord({ firstSeen: 1, expiresAt: 2 })).toBe(true);
    expect(validSeenRecord({ firstSeen: 2, expiresAt: 1 })).toBe(false);
    expect(validSeenRecord({ firstSeen: "x", expiresAt: 2 })).toBe(false);
    expect(validSeenRecord(null)).toBe(false);
    expect(validSeenRecord(undefined)).toBe(false);
  });
});
