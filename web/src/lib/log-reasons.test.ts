// log-reasons.test.ts —— #298：Maintenance Logs 页各 tab 的「真实分支 → 可读文本」映射（web 侧纯函数）。
// 只使用行内真实字段（status/statusRaw/conversionType、isBot/offerId），不虚构步骤。
import { describe, expect, it } from "vitest";

import { receivedPostbackReason, trafficClickReason } from "./log-reasons";

describe("received postback reasons (#298)", () => {
  it("explains rejected conversions from the actual declared status", () => {
    expect(receivedPostbackReason({ status: "rejected", conversionType: "rejected", statusRaw: "refund" })).toBe(
      'Network declared status "refund" (mapped to rejected)',
    );
    expect(receivedPostbackReason({ status: "rejected", conversionType: "trash", statusRaw: "trash" })).toBe(
      'Network declared status "trash" (mapped to rejected)',
    );
    // statusRaw 缺失（历史行）不臆造具体状态。
    expect(receivedPostbackReason({ status: "rejected", conversionType: "rejected", statusRaw: "" })).toBe(
      "Network declared rejection",
    );
  });

  it("returns no reason for approved conversions", () => {
    expect(receivedPostbackReason({ status: "approved", conversionType: "sale", statusRaw: "sale" })).toBeNull();
  });
});

describe("traffic log click reasons (#298)", () => {
  it("explains bot clicks from the actual bot detection result", () => {
    expect(trafficClickReason({ isBot: true, offerId: "offer-1" })).toBe("Bot traffic");
  });

  it("explains clicks recorded without an offer redirect", () => {
    // click.ts 唯一父观察行 offerId 为空字符串：点击被记录但未发生 offer 跳转。
    expect(trafficClickReason({ isBot: false, offerId: "" })).toBe("Recorded without an offer redirect");
    expect(trafficClickReason({ isBot: false, offerId: null })).toBe("Recorded without an offer redirect");
    expect(trafficClickReason({ isBot: false, offerId: undefined })).toBe("Recorded without an offer redirect");
  });

  it("returns no reason for normally routed clicks", () => {
    expect(trafficClickReason({ isBot: false, offerId: "offer-1" })).toBeNull();
  });
});
