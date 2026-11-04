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

  it("原始值保留（trim 后）供审计", () => {
    expect(normalizeStatus("  Sale  ").status_raw).toBe("Sale");
  });
});
