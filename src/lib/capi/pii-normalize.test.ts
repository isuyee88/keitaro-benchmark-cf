import { describe, expect, it } from "vitest";
import { computeCapiEmqCoverage, normalizeEmail, normalizePhoneE164Digits, sha256PiiHex } from "./pii-normalize";
import { facebookEventPayload, googleEventPayload, redditEventPayload, tiktokEventPayload } from "./payloads";
import type { CapiConversionEventInput } from "./types";

describe("capi PII normalization & EMQ coverage (#1955 Phase 4)", () => {
  it("normalizes emails and E.164 phone numbers and avoids double-hashing 64-hex digests", async () => {
    expect(normalizeEmail("  User@Example.COM ")).toBe("user@example.com");
    expect(normalizeEmail("not-an-email")).toBeNull();
    expect(normalizePhoneE164Digits("(415) 555-2671")).toBe("14155552671");
    expect(normalizePhoneE164Digits("+44 20 7946 0958")).toBe("442079460958");
    expect(normalizePhoneE164Digits("123")).toBeNull();

    const hash = await sha256PiiHex("user@example.com");
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(await sha256PiiHex(hash.toUpperCase())).toBe(hash);
  });

  it("embeds hashed PII and Google gclid/wbraid/gbraid across all 4 CAPI platforms (keeping Reddit v3)", async () => {
    const evt: CapiConversionEventInput = {
      conversionId: "conv-1",
      clickId: "clk-1",
      createdAt: "2027-01-02T00:00:00Z",
      revenue: 42.5,
      currency: "eur",
      email: "Lead@Example.com",
      phone: "+1 (415) 555-2671",
      fbclid: "fb.click.1",
      ttclid: "tt.click.1",
      gclid: "g.click.1",
      wbraid: "wb.click.1",
      gbraid: "gb.click.1",
      rdtCid: "rdt.click.1",
      clientIp: "203.0.113.5",
      clientUserAgent: "Mozilla/5.0",
      externalId: "ext-1",
    };

    const [fb, tt, gg, rd] = await Promise.all([
      facebookEventPayload([evt], "Purchase", "USD"),
      tiktokEventPayload([evt], "CompletePayment", "USD"),
      googleEventPayload([evt], "purchase", "USD"),
      redditEventPayload([evt], "Purchase", "USD"),
    ]);

    const fbUser = (fb.raw as { data: Array<{ user_data: Record<string, unknown> }> }).data[0].user_data;
    expect(fbUser.em).toEqual([await sha256PiiHex("lead@example.com")]);
    expect(fbUser.ph).toEqual([await sha256PiiHex("14155552671")]);

    const ttUser = (tt.raw as { data: Array<{ user: Record<string, unknown> }> }).data[0].user;
    expect(ttUser.email).toBe(await sha256PiiHex("lead@example.com"));
    expect(ttUser.phone_number).toBe(await sha256PiiHex("14155552671"));

    const ggParams = (gg.raw as { events: Array<{ params: Record<string, unknown> }> }).events[0].params;
    expect(ggParams.gclid).toBe("g.click.1");
    expect(ggParams.wbraid).toBe("wb.click.1");
    expect(ggParams.gbraid).toBe("gb.click.1");
    expect(ggParams.sha256_email_address).toBe(await sha256PiiHex("lead@example.com"));
    expect(ggParams.sha256_phone_number).toBe(await sha256PiiHex("14155552671"));

    const rdEvt = (
      rd.raw as { data: { events: Array<{ user: Record<string, unknown>; metadata: { currency: string } }> } }
    ).data.events[0];
    expect(rdEvt.user.email).toBe(await sha256PiiHex("lead@example.com"));
    expect(rdEvt.user.phone_number).toBe(await sha256PiiHex("14155552671"));
    expect(rdEvt.metadata.currency).toBe("EUR");

    const emq = computeCapiEmqCoverage([evt]);
    expect(emq).toEqual({
      total: 1,
      withClickId: 1,
      withEmail: 1,
      withPhone: 1,
      withIpUa: 1,
      withExternalId: 1,
      emqScore: 10,
    });
    expect(computeCapiEmqCoverage([])).toEqual({
      total: 0,
      withClickId: 0,
      withEmail: 0,
      withPhone: 0,
      withIpUa: 0,
      withExternalId: 0,
      emqScore: 0,
    });
    expect(
      computeCapiEmqCoverage([
        { conversionId: "c-bad", clickId: "k-bad", createdAt: "2027-01-02T00:00:00Z", email: "bad", phone: "12" },
      ]).emqScore,
    ).toBe(0);
  });
});
