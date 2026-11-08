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
});
