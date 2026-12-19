import { describe, expect, it } from "vitest";
import { createKvAlarmCooldown } from "./alarm-cooldown";
import { alarmTargetFor, type AlarmTarget } from "./alarm-rules";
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

const ACCOUNT = alarmTargetFor("account", "account");
const CAMPAIGN_1 = alarmTargetFor("campaign", "1");
const CAMPAIGN_2 = alarmTargetFor("campaign", "2");
const OFFER_7 = alarmTargetFor("offer", "7");

describe("KV alarm cooldown（#953/#954 + #1185 按目标隔离）", () => {
  it("save 后 read 回文", async () => {
    const map = new Map<string, string>();
    const c = createKvAlarmCooldown(mockKv(map));
    expect(await c.read("r1", ACCOUNT)).toBe(0);
    await c.save("r1", ACCOUNT, 1_700_000_000_000);
    expect(await c.read("r1", ACCOUNT)).toBe(1_700_000_000_000);
  });

  it("非法/缺失值视为从未触发（0）", async () => {
    const map = new Map<string, string>([
      ["alarm:cooldown:bad:account:account", "NaN"],
      ["alarm:cooldown:neg:account:account", "-5"],
    ]);
    const c = createKvAlarmCooldown(mockKv(map));
    expect(await c.read("bad", ACCOUNT)).toBe(0);
    expect(await c.read("neg", ACCOUNT)).toBe(0);
    expect(await c.read("missing", ACCOUNT)).toBe(0);
  });

  it("kv 为空（未绑定/离线）→ read 0、save 为空操作", async () => {
    const c = createKvAlarmCooldown(null);
    expect(await c.read("r1", ACCOUNT)).toBe(0);
    await c.save("r1", ACCOUNT, 9_999);
    expect(await c.read("r1", ACCOUNT)).toBe(0);
  });

  it("不同规则隔离", async () => {
    const map = new Map<string, string>();
    const c = createKvAlarmCooldown(mockKv(map));
    await c.save("r1", ACCOUNT, 111);
    await c.save("r2", ACCOUNT, 222);
    expect(await c.read("r1", ACCOUNT)).toBe(111);
    expect(await c.read("r2", ACCOUNT)).toBe(222);
  });

  it("同一规则的不同目标（campaign/offer）冷却隔离：键为 ruleId:scopeType:scopeId", async () => {
    const map = new Map<string, string>();
    const c = createKvAlarmCooldown(mockKv(map));
    await c.save("wild-roi", CAMPAIGN_1, 111);
    expect(map.has("alarm:cooldown:wild-roi:campaign:1")).toBe(true);
    expect(map.has("alarm:cooldown:wild-roi")).toBe(false);
    expect(await c.read("wild-roi", CAMPAIGN_1)).toBe(111);
    expect(await c.read("wild-roi", CAMPAIGN_2)).toBe(0);
    await c.save("wild-roi", OFFER_7, 333);
    expect(map.has("alarm:cooldown:wild-roi:offer:7")).toBe(true);
    expect(await c.read("wild-roi", OFFER_7)).toBe(333);
    expect(await c.read("wild-roi", CAMPAIGN_1)).toBe(111);
  });

  it("旧的无目标键（alarm:cooldown:<ruleId>）不再命中，避免跨目标串冷却", async () => {
    const map = new Map<string, string>([["alarm:cooldown:r1", "999"]]);
    const c = createKvAlarmCooldown(mockKv(map));
    expect(await c.read("r1", CAMPAIGN_1)).toBe(0);
    expect(await c.read("r1", ACCOUNT as AlarmTarget)).toBe(0);
  });
});
