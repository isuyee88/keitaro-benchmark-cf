// log-reasons.test.ts —— #298：真实分支 → 稳定 reason code + 英文短文案的映射契约。
// 只测纯函数：不允许臆造分支，未知输入必须落到 unknown 兜底。
import { describe, expect, it } from "vitest";

import { LOG_REASONS, requestLogReason, s2sAttemptReason, s2sQueueReason } from "./log-reasons";

describe("request log reasons (#298)", () => {
  it("maps each click branch to a stable code and English text", () => {
    // /c/:token 的真实分支：200/302 已选路；404 无可用 campaign/flow/offer；422 token 验签失败；503 存储不可用。
    expect(requestLogReason("/c/:token", 302)).toEqual({ code: "click_routed", text: "Click routed to offer or flow" });
    expect(requestLogReason("/c/:token", 200)).toEqual({ code: "click_routed", text: "Click routed to offer or flow" });
    expect(requestLogReason("/c/:token", 404)).toEqual({
      code: "click_not_served",
      text: "Click not served: no active campaign, flow or offer matched",
    });
    expect(requestLogReason("/c/:token", 422)).toEqual({
      code: "click_invalid_token",
      text: "Click token missing or invalid",
    });
    expect(requestLogReason("/c/:token", 503)).toEqual({
      code: "click_storage_unavailable",
      text: "Click routing storage unavailable",
    });
  });

  it("maps each postback ingest branch to a stable code", () => {
    // src/routes/postback.ts 的真实分支（429/401/400/422/409/502/503/202/200）。
    expect(requestLogReason("/api/postback", 200).code).toBe("postback_accepted");
    // #1188：缺 status / 未训练 status → 202 忽略（Keitaro 语义），不冒充 accepted。
    expect(requestLogReason("/api/postback", 202)).toEqual({
      code: "postback_status_ignored",
      text: "Postback ignored: missing or untrained status",
    });
    expect(requestLogReason("/api/postback", 400).code).toBe("postback_invalid_request");
    expect(requestLogReason("/api/postback", 401).code).toBe("postback_auth_failed");
    expect(requestLogReason("/api/postback", 409).code).toBe("postback_attribution_conflict");
    expect(requestLogReason("/api/postback", 422).code).toBe("postback_invalid_click");
    expect(requestLogReason("/api/postback", 429).code).toBe("postback_rate_limited");
    expect(requestLogReason("/api/postback", 502).code).toBe("postback_write_unavailable");
    expect(requestLogReason("/api/postback", 503).code).toBe("postback_configuration_unavailable");
    expect(requestLogReason("/api/postback", 404)).toEqual({ code: "unknown", text: "Unknown outcome" });
  });

  it("maps generic and unmatched routes without inventing causes", () => {
    expect(requestLogReason("unmatched", 404)).toEqual({ code: "unmatched_route", text: "No route matched" });
    expect(requestLogReason("/api/admin/flows/:id", 401).code).toBe("auth_required");
    expect(requestLogReason("/api/admin/flows/:id", 404).code).toBe("resource_not_found");
    expect(requestLogReason("/api/admin/flows/:id", 500).code).toBe("handler_error");
    expect(requestLogReason("/api/health", 200).code).toBe("request_succeeded");
    // 未覆盖的失败状态码不臆造，统一 unknown。
    expect(requestLogReason("/api/health", 418)).toEqual({ code: "unknown", text: "Unknown outcome" });
  });
});

describe("S2S log reasons (#298)", () => {
  it("maps attempt failure codes written by the outbound fetch recorder", () => {
    expect(s2sAttemptReason("http_error", "failed")?.text).toBe("Destination responded with a non-2xx status");
    expect(s2sAttemptReason("timeout", "failed")?.text).toBe("Delivery attempt timed out");
    expect(s2sAttemptReason("network_error", "failed")?.text).toBe("Network error while contacting the destination");
    expect(s2sAttemptReason("delivery_error", "failed")?.text).toBe("Delivery failed with an unclassified error");
    expect(s2sAttemptReason("callback_reference_not_outbound", "failed")?.text).toBe(
      "Conversion is not linked to an outbound postback reference",
    );
    expect(s2sAttemptReason("invalid_outbound_url", "failed")?.text).toBe("Configured postback URL is invalid");
  });

  it("returns no reason for clean attempts and unknown for unmapped failures", () => {
    expect(s2sAttemptReason(null, "succeeded")).toBeNull();
    expect(s2sAttemptReason(null, "failed")).toEqual({ code: "unknown", text: "Unknown outcome" });
  });

  it("maps queue task states to actual pipeline stage texts", () => {
    expect(s2sQueueReason(null, "waiting")?.text).toBe("Waiting for the first delivery attempt");
    expect(s2sQueueReason(null, "in_flight")?.text).toBe("Delivery attempt in progress");
    expect(s2sQueueReason(null, "delivered")).toBeNull();
    expect(s2sQueueReason("callback_reference_not_outbound", "failed")?.text).toBe(
      "Conversion is not linked to an outbound postback reference",
    );
    expect(s2sQueueReason("timeout", "retry_pending")?.text).toBe("Delivery attempt timed out; a retry is scheduled");
    expect(s2sQueueReason(null, "retry_pending")?.text).toBe("Previous attempt failed; a retry is scheduled");
    expect(s2sQueueReason(null, "private-state")?.code).toBe("unknown");
  });

  it("keeps a complete code → text catalog with no empty texts", () => {
    for (const [code, text] of Object.entries(LOG_REASONS)) {
      expect(code).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(text.length).toBeGreaterThan(0);
    }
    expect(LOG_REASONS.unknown).toBe("Unknown outcome");
  });
});
