// click-context-bot-evidence.test.ts —— #304 影子证据包进 ClickContextShard 的 values() 白名单。
import { describe, expect, it } from "vitest";
import { buildClickContext } from "./click-context-store";

const base = {
  clickId: "00000000-0000-4000-8000-000000000002",
  campaignIds: ["1"],
  capturedAt: "2026-11-11T00:00:00.000Z",
  client: { userAgent: "test", clickContextStatus: "not_enabled" },
  subIds: Array.from({ length: 10 }, () => ""),
  dimensions: { country: "US", device: "desktop", os: "Windows", browser: "Chrome", referrer: "" },
  rawCf: null,
};

describe("#304 click-context values() bot_reason 白名单", () => {
  it("bot_reason 字符串数组与 bot_score 均被保存（往返存活）", async () => {
    const ctx = await buildClickContext({
      ...base,
      network: { ip: "2001:db8::1", bot_reason: ["verified_bot", "datacenter_asn:16509"], bot_score: 100 },
    });
    expect(ctx.network.bot_reason).toEqual(["verified_bot", "datacenter_asn:16509"]);
    expect(ctx.network.bot_score).toBe(100);
  });

  it("未知 key 传数组仍被拒绝（保持收紧语义）", async () => {
    const ctx = await buildClickContext({
      ...base,
      network: { ip: "2001:db8::1", injected: ["a", "b"], numbers: [1, 2] },
    });
    expect(ctx.network.injected).toBeUndefined();
    expect(ctx.network.numbers).toBeUndefined();
  });

  it("超限/重复边界：空数组与超长 bot_reason 被拒绝，标量不受影响", async () => {
    const empty = await buildClickContext({
      ...base,
      network: { ip: "2001:db8::1", bot_reason: [], bot_score: 0 },
    });
    expect(empty.network.bot_reason).toBeUndefined();
    expect(empty.network.bot_score).toBe(0);

    const huge = await buildClickContext({
      ...base,
      network: { ip: "2001:db8::1", bot_reason: ["x".repeat(80)], keep: "scalar" },
    });
    expect(huge.network.bot_reason).toBeUndefined();
    expect(huge.network.keep).toBe("scalar");
  });
});
