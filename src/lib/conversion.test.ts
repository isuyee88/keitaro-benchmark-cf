// conversion.test.ts —— F5 转化类型归一（计量桶 + 规范类型 + 原始值审计）。
import { describe, it, expect } from "vitest";

import { normalizeStatus } from "./conversion";

describe("normalizeStatus", () => {
  it.each([
    ["", "approved", "sale"],
    [undefined, "approved", "sale"],
    ["sale", "approved", "sale"],
    ["Sale", "approved", "sale"],
    ["purchase", "approved", "sale"],
    ["lead", "approved", "lead"],
    ["registration", "approved", "registration"],
    ["signup", "approved", "registration"],
    ["deposit", "approved", "deposit"],
    // #1189 P0-2：rebill（续费）是独立转化类型与指标，绝不能落 custom（custom 不在报表默认口径里）。
    ["rebill", "approved", "rebill"],
    ["Rebill", "approved", "rebill"],
    ["recurring", "approved", "rebill"],
    ["renewal", "approved", "rebill"],
    ["subscription_rebill", "approved", "rebill"],
    ["rejected", "rejected", "rejected"],
    ["refund", "rejected", "rejected"],
    ["chargeback sale", "rejected", "rejected"],
    ["trash", "rejected", "trash"],
    ["spam", "rejected", "trash"],
    ["custom thing", "approved", "custom"],
    ["mystery", "approved", "custom"],
  ])("%s → bucket=%s type=%s", (raw, status, type) => {
    const r = normalizeStatus(raw as string | undefined);
    expect(r.status).toBe(status);
    expect(r.conversion_type).toBe(type);
    expect(r.status_raw).toBe(raw ?? "");
  });

  it("refund 优先于 sale 关键词（顺序规则）", () => {
    expect(normalizeStatus("refund sale").conversion_type).toBe("rejected");
  });

  // #1189：rebill 规则必须排在 sale 之前、rejected 之后，避免「refund rebill」被误判成续费收入。
  it("rejected 先于 rebill（refund rebill → rejected），rebill 先于 sale", () => {
    expect(normalizeStatus("refund rebill").conversion_type).toBe("rejected");
    expect(normalizeStatus("rebill sale").conversion_type).toBe("rebill");
  });

  it("原始值保留（trim 后）供审计", () => {
    expect(normalizeStatus("  Sale  ").status_raw).toBe("Sale");
  });
});
