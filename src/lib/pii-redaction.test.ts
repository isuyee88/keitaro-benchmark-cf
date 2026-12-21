import { describe, expect, it } from "vitest";
import { redactClicksPageForClaims, redactRequestContext, type ClicksPageResult } from "./pii-redaction";

describe("pii-redaction (#1198 F5)", () => {
  it("truncates IPv4/IPv6 and masks high-entropy fingerprint fields while preserving analytics dimensions", () => {
    const redactedV4 = redactRequestContext({
      ip: "203.0.113.42",
      ja3: "771,4865-4866",
      user_agent: "Mozilla/5.0",
      country: "US",
      colo: "LAX",
      bot_score: 95,
    });
    expect(redactedV4).toEqual({
      ip: "203.0.113.0",
      ja3: "[redacted]",
      user_agent: "[redacted]",
      country: "US",
      colo: "LAX",
      bot_score: 95,
    });

    const redactedV6 = redactRequestContext({
      ip: "2001:db8:85a3:1234:5678:8a2e:370:7334",
      ua: "Chrome/120",
    });
    expect(redactedV6.ip).toBe("2001:db8:85a3::");
    expect(redactedV6.ua).toBe("[redacted]");
  });

  it("redacts clicks page for member/non-admin claims and preserves raw PII only for explicit administrator", () => {
    const page: ClicksPageResult = {
      ok: true,
      rows: [
        {
          clickId: "c1",
          ts: "2026-12-21T00:00:00Z",
          campaignId: "1",
          offerId: "2",
          flowId: "3",
          landingId: "",
          country: "US",
          device: "Desktop",
          os: "Windows",
          browser: "Chrome",
          subId1: "s1",
          subId2: "",
          subId3: "",
          subId4: "",
          subId5: "",
          isBot: false,
          isUnique: true,
          cost: 0.1,
          requestContext: { ip: "198.51.100.77", ja3: "abc", country: "US" },
        },
      ],
      since: "2026-12-21T00:00:00Z",
      limit: 50,
      has_more: false,
      next_before: null,
      next_before_id: null,
    } as unknown as ClicksPageResult;

    const memberRes = redactClicksPageForClaims(page, { sub: "m1", role: "member", iat: 0, exp: 0 });
    expect(memberRes.piiRedacted).toBe(true);
    expect(memberRes.rows[0].requestContext).toEqual({ ip: "198.51.100.0", ja3: "[redacted]", country: "US" });

    const adminRes = redactClicksPageForClaims(page, { sub: "a1", role: "administrator", iat: 0, exp: 0 });
    expect(adminRes.piiRedacted).toBe(false);
    expect(adminRes.rows[0].requestContext).toEqual({ ip: "198.51.100.77", ja3: "abc", country: "US" });
  });
});
