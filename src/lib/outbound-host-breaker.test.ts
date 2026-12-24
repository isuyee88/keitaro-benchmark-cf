import { afterEach, describe, expect, it } from "vitest";
import {
  HOST_BREAKER_FAILURE_THRESHOLD,
  HOST_BREAKER_OPEN_MS,
  checkOutboundHostBreaker,
  hostOfUrl,
  recordOutboundHostFailure,
  recordOutboundHostSuccess,
  resetOutboundHostBreaker,
} from "./outbound-host-breaker";

afterEach(() => {
  resetOutboundHostBreaker();
});

describe("outbound-host-breaker (#1746 C2-10)", () => {
  it("extracts normalized hostnames and opens circuit after consecutive 5xx/network failures", () => {
    expect(hostOfUrl("https://Partner.Example.com/pb?x=1")).toBe("partner.example.com");
    expect(hostOfUrl("not-a-url")).toBeNull();

    const now = 1_700_000_000_000;
    const url = "https://flaky.partner.example/postback";
    for (let i = 1; i < HOST_BREAKER_FAILURE_THRESHOLD; i++) {
      const res = recordOutboundHostFailure(url, now);
      expect(res.opened).toBe(false);
      expect(checkOutboundHostBreaker(url, now).open).toBe(false);
    }

    const tripped = recordOutboundHostFailure(url, now);
    expect(tripped.opened).toBe(true);
    expect(tripped.openUntilMs).toBe(now + HOST_BREAKER_OPEN_MS);
    expect(checkOutboundHostBreaker(url, now + 10_000)).toEqual({
      open: true,
      openUntilMs: now + HOST_BREAKER_OPEN_MS,
    });
    // Independent healthy host is never blocked
    expect(checkOutboundHostBreaker("https://healthy.example/pb", now + 10_000).open).toBe(false);
    // Automatically closes once open window expires
    expect(checkOutboundHostBreaker(url, now + HOST_BREAKER_OPEN_MS + 1).open).toBe(false);

    // Success clears failure streak
    recordOutboundHostSuccess(url);
    expect(recordOutboundHostFailure(url, now).consecutiveFailures).toBe(1);
  });
});
