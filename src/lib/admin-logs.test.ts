import { describe, expect, it } from "vitest";
import { postbackResultsToLogs } from "./admin-logs";
import type { PostbackResult } from "./postback-outbound";

describe("postbackResultsToLogs", () => {
  it("uses the entity that owns each queued delivery", () => {
    const results = [
      {
        url: "https://source.example/pb",
        method: "GET",
        status: 200,
        latency: 4,
        attempts: 1,
        entityType: "source_id" as const,
        entityId: "source-7",
      },
    ] as Array<PostbackResult & { entityType: "source_id"; entityId: string }>;

    expect(postbackResultsToLogs(results)).toMatchObject([{ entityType: "source_id", entityId: "source-7" }]);
  });

  it("keeps full destination URL (secrets masked) and conversion/retry identity for diagnostics", () => {
    const logs = postbackResultsToLogs([
      {
        url: "https://partner.example/cb/conv-1?tid=conv-1&payout=12.5&token=click-tok-1&key=api-secret",
        method: "GET",
        status: 400,
        error: "HTTP 400",
        latency: 25,
        attempts: 1,
        entityType: "source_id",
        entityId: "source-7",
        queueState: "failed",
        conversionId: "conv-1",
        clickId: "click-1",
        conversionStatus: "approved",
        revenue: 12.5,
        payout: 12.5,
        currency: "USD",
        targetIndex: 0,
        retryable: false,
        terminal: true,
        failureReason: "non_retryable_status",
      },
    ]);

    expect(logs[0].url).toBe("https://partner.example/cb/conv-1?tid=conv-1&payout=12.5&token=click-tok-1&key=***");
    const metadata = JSON.parse(logs[0].metadata ?? "{}") as Record<string, unknown>;
    expect(metadata).toMatchObject({
      attempts: 1,
      queueState: "failed",
      conversion_id: "conv-1",
      click_id: "click-1",
      conversion_status: "approved",
      revenue: 12.5,
      payout: 12.5,
      currency: "USD",
      target_index: 0,
      retryable: false,
      terminal: true,
      failure_reason: "non_retryable_status",
    });
    expect(logs[0].metadata).not.toContain("api-secret");
  });
});
