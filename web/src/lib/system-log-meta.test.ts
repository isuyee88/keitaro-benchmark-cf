import { describe, expect, it } from "vitest";
import { deriveSystemLogView, parseSystemLogMeta } from "./system-log-meta";

describe("system log metadata view", () => {
  it("shows inbound request URL, outbound destinations and conversion identity", () => {
    const view = deriveSystemLogView({
      action: "inbound_ok",
      url: "https://p.isuyee.com/api/postback?tid=conv-1&subid=click-1&status=sale",
      status: 200,
      error: null,
      metadata: JSON.stringify({
        direction: "inbound",
        recorded: true,
        retryable: false,
        conversion_id: "conv-1",
        click_id: "click-1",
        destination_urls: ["https://partner.example/cb?tid=conv-1&payout=12.5"],
      }),
    });
    expect(view).toMatchObject({
      requestUrl: "https://p.isuyee.com/api/postback?tid=conv-1&subid=click-1&status=sale",
      destinationUrl: "https://partner.example/cb?tid=conv-1&payout=12.5",
      conversionId: "conv-1",
      clickId: "click-1",
      retryLabel: "Recorded",
      retryTone: "ok",
    });
  });

  it("distinguishes terminal outbound failure from scheduled retry and falls back to URL ids", () => {
    const terminal = deriveSystemLogView({
      action: "outbound_fetch",
      url: "https://partner.example/cb?tid=conv-2&token=***",
      status: 400,
      error: "HTTP 400",
      metadata: JSON.stringify({
        conversion_id: "conv-2",
        click_id: "click-2",
        queueState: "failed",
        retryable: false,
        terminal: true,
        failure_reason: "non_retryable_status",
      }),
    });
    expect(terminal).toMatchObject({
      requestUrl: "—",
      destinationUrl: "https://partner.example/cb?tid=conv-2&token=***",
      conversionId: "conv-2",
      clickId: "click-2",
      retryLabel: "Final failure — not retryable",
      retryTone: "error",
    });

    const deferred = deriveSystemLogView({
      action: "outbound_fetch",
      url: "https://partner.example/cb?tid=conv-3",
      status: 503,
      error: "HTTP 503",
      metadata: JSON.stringify({
        conversion_id: "conv-3",
        queueState: "deferred",
        retryable: true,
        terminal: false,
        next_attempt_at: "2026-12-15T08:00:00.000Z",
      }),
    });
    expect(deferred.retryLabel).toContain("Retry scheduled");
    expect(deferred.retryTone).toBe("warn");

    const legacy = deriveSystemLogView({
      action: "ignored",
      url: "/api/postback?tid=conv-legacy&subid=click-legacy",
      status: null,
      error: "missing_status",
      metadata: "not-json",
    });
    expect(legacy).toMatchObject({
      requestUrl: "/api/postback?tid=conv-legacy&subid=click-legacy",
      conversionId: "conv-legacy",
      clickId: "click-legacy",
      retryLabel: "Not recorded — ignored, no retry",
      retryTone: "error",
    });
  });

  it("ignores invalid metadata shapes instead of fabricating delivery state", () => {
    expect(parseSystemLogMeta("[]")).toMatchObject({
      conversionId: null,
      retryable: null,
      destinationUrls: [],
    });
    expect(
      deriveSystemLogView({
        action: "outbound_fetch",
        url: null,
        status: null,
        error: null,
        metadata: JSON.stringify({ destination_urls: ["x", 1, null], retryable: "yes", attempts: -1 }),
      }),
    ).toMatchObject({
      requestUrl: "—",
      destinationUrl: "—",
      conversionId: "—",
      clickId: "—",
      retryLabel: "—",
    });
  });
});
