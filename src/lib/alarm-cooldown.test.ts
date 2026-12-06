import { describe, expect, it } from "vitest";
import { createKvAlarmCooldown } from "./alarm-cooldown";
import type { KvLike } from "../infra/cache";

function mockKv(map: Map<string, string>): KvLike {
  return {
    get: async (k) => map.get(k) ?? null,
    put: async (k, v) => {
      map.set(k, String(v));
    },
    delete: async (k) => {
      map.delete(k);
    },
  };
}

describe("KV alarm cooldown（#953/#954 冷却持久化）", () => {
  it("save 后 read 回文", async () => {
    const map = new Map<string, string>();
    const c = createKvAlarmCooldown(mockKv(map));
    expect(await c.read("r1")).toBe(0);
    await c.save("r1", 1_700_000_000_000);
    expect(await c.read("r1")).toBe(1_700_000_000_000);
  });

  it("非法/缺失值视为从未触发（0）", async () => {
    const map = new Map<string, string>([
      ["alarm:cooldown:bad", "NaN"],
      ["alarm:cooldown:neg", "-5"],
    ]);
    const c = createKvAlarmCooldown(mockKv(map));
    expect(await c.read("bad")).toBe(0);
    expect(await c.read("neg")).toBe(0);
    expect(await c.read("missing")).toBe(0);
  });

  it("kv 为空（未绑定/离线）→ read 0、save 为空操作", async () => {
    const c = createKvAlarmCooldown(null);
    expect(await c.read("r1")).toBe(0);
    await c.save("r1", 9_999);
    expect(await c.read("r1")).toBe(0);
  });

  it("不同规则隔离", async () => {
    const map = new Map<string, string>();
    const c = createKvAlarmCooldown(mockKv(map));
    await c.save("r1", 111);
    await c.save("r2", 222);
    expect(await c.read("r1")).toBe(111);
    expect(await c.read("r2")).toBe(222);
  });
});
