// click-id.test.ts —— 统一点击 ID 编解码与格式注册表。
import { describe, it, expect } from "vitest";
import {
  formatUnifiedClickId,
  isClickIdIdentity,
  isUnifiedClickId,
  newUnifiedClickId,
  parseUnifiedClickId,
  resolveClickIdLookupKey,
  UNIFIED_CLICK_ID,
  type UnifiedClickIdParts,
} from "./click-id";

function parts(p: Partial<UnifiedClickIdParts> = {}): UnifiedClickIdParts {
  return { stable: p.stable ?? "a1b2c3d4e5", time: p.time ?? 1_700_000_000_000, random: p.random ?? 123456789 };
}

describe("formatUnifiedClickId / parseUnifiedClickId", () => {
  it("round-trips and is exactly 30 chars (≤32)", () => {
    const id = formatUnifiedClickId(parts());
    expect(id).toMatch(/^[0-9a-f]{10}\.[0-9a-z]{19}$/);
    expect(id.length).toBeLessThanOrEqual(32);
    expect(id.length).toBe(UNIFIED_CLICK_ID.total);
    expect(parseUnifiedClickId(id)).toEqual(parts());
  });

  it("parses case-insensitively (alliance databases may fold case)", () => {
    const id = formatUnifiedClickId(parts());
    expect(parseUnifiedClickId(id.toUpperCase())).toEqual(parts());
    expect(isUnifiedClickId(id.toUpperCase())).toBe(true);
  });

  it("rejects malformed ids", () => {
    const valid = formatUnifiedClickId(parts());
    const bad = [
      valid.replace(".", ""), // 无点
      `${valid}.`, // 尾点多一段
      valid.slice(0, -1), // 截断
      "abcdefghijk.0000000000000000000", // 稳定段 11 位
      "a1b2c3d.0000000000000000000", // 稳定段 7 位
      "zzzzzzzzzz.0000000000000000000", // 稳定段非 hex
      "a1b2c3d4e5.000000000000000000-", // 可变段含非 [0-9a-z]
      "a1b2c3d4e5.000000000", // 可变段太短
      `A1B2C3D4E5.0000000000000000000`, // 稳定段大写（正常解析应通过；此条仅防误报）
    ];
    for (const value of bad.slice(0, 8)) {
      expect(parseUnifiedClickId(value), value).toBeNull();
    }
    expect(parseUnifiedClickId(bad[8]!)).not.toBeNull(); // 大小写归一后合法
  });

  it("accepts maximum-length segment values (all z's)", () => {
    // time=36^9-1, random=36^10-1 —— 定长段的合法上界。
    expect(parseUnifiedClickId("a1b2c3d4e5.zzzzzzzzzzzzzzzzzzz")).toMatchObject({
      stable: "a1b2c3d4e5",
      time: 36 ** 9 - 1,
      random: 36 ** 10 - 1,
    });
  });

  it("format rejects invalid segment inputs", () => {
    expect(() => formatUnifiedClickId(parts({ stable: "ABC" }))).toThrow();
    expect(() => formatUnifiedClickId(parts({ time: -1 }))).toThrow();
    expect(() => formatUnifiedClickId(parts({ random: 36 ** 10 }))).toThrow();
  });
});

describe("isClickIdIdentity / resolveClickIdLookupKey", () => {
  const unified = formatUnifiedClickId(parts());
  const uuid32 = "09753e5e73f9d182709c7d26c23c5692";
  const uuid36 = "09753e5e-73f9-d182-709c-7d26c23c5692";

  it("accepts unified ids and UUID forms, rejects others", () => {
    expect(isClickIdIdentity(unified)).toBe(true);
    expect(isClickIdIdentity(uuid32)).toBe(true);
    expect(isClickIdIdentity(uuid36)).toBe(true);
    expect(isClickIdIdentity("click-123")).toBe(false);
    expect(isClickIdIdentity("")).toBe(false);
  });

  it("resolves lookup keys: unified passthrough, uuid32 canonicalized", () => {
    expect(resolveClickIdLookupKey(unified)).toBe(unified);
    expect(resolveClickIdLookupKey(uuid32)).toBe(uuid36);
    expect(resolveClickIdLookupKey(uuid36)).toBe(uuid36);
    expect(resolveClickIdLookupKey("not-a-key")).toBeNull();
    expect(resolveClickIdLookupKey("")).toBeNull();
  });
});

describe("newUnifiedClickId / stableSegmentOf", () => {
  it("is deterministic for identical signals and injected time/random", async () => {
    const signals = "asn=16509|country=US|timezone=America/New_York";
    const first = await newUnifiedClickId(signals, { now: 1_700_000_000_000, random: () => 0.5 });
    const second = await newUnifiedClickId(signals, { now: 1_700_000_000_000, random: () => 0.5 });
    expect(first).toBe(second);
    expect(first.length).toBe(UNIFIED_CLICK_ID.total);
  });

  it("keeps the stable prefix identical across time/random changes but not across signal changes", async () => {
    const signals = "asn=16509|country=US";
    const a1 = await newUnifiedClickId(signals, { now: 1, random: () => 0 });
    const a2 = await newUnifiedClickId(signals, { now: 2, random: () => 1 });
    expect(a1.slice(0, 10)).toBe(a2.slice(0, 10));
    const b = await newUnifiedClickId("asn=7922|country=US", { now: 1, random: () => 0 });
    expect(b.slice(0, 10)).not.toBe(a1.slice(0, 10));
  });

  it("produces unique ids for the same millisecond", async () => {
    const ids = new Set<string>();
    for (let i = 0; i < 1000; i += 1) {
      ids.add(await newUnifiedClickId("asn=1", { now: 1_700_000_000_000, random: () => i / 1000 }));
    }
    expect(ids.size).toBe(1000);
  });
});
