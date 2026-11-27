import { describe, expect, it } from "vitest";

import {
  extractClickRequestContext,
  parseClickRequestContext,
  serializeClickRequestContext,
} from "./click-request-context";

function request(cf: Record<string, unknown>, headers: Record<string, string> = {}): Request {
  const value = new Request("https://p.example/c/token", {
    headers: {
      "cf-connecting-ip": "2001:db8::1234",
      "cf-ray": "ray-1-HKG",
      "x-requested-with": "XMLHttpRequest",
      "accept-language": "en-US,en;q=0.9",
      "sec-ch-ua-model": '"Pixel 9"',
      ...headers,
    },
  });
  Object.defineProperty(value, "cf", { value: cf });
  return value;
}

describe("click request context", () => {
  it("preserves bounded Sec-Fetch headers as optional display context", () => {
    const context = extractClickRequestContext(
      request(
        {},
        {
          "sec-fetch-mode": "navigate",
          "sec-fetch-dest": "document",
          "sec-fetch-site": "cross-site",
        },
      ),
    );
    expect(parseClickRequestContext(serializeClickRequestContext(context))).toMatchObject({
      secFetchMode: "navigate",
      secFetchDest: "document",
      secFetchSite: "cross-site",
    });
    expect(extractClickRequestContext(request({})).secFetchMode).toBeUndefined();
  });
  it("collects allowlisted Cloudflare properties and the requested client headers", () => {
    const context = extractClickRequestContext(
      request({
        asn: 48266,
        asOrganization: "IPXO",
        colo: "HKG",
        country: "HK",
        city: "Hong Kong",
        continent: "AS",
        timezone: "Asia/Hong_Kong",
        region: "Hong Kong",
        regionCode: "HK",
        isEUCountry: false,
        httpProtocol: "HTTP/2",
        clientAcceptEncoding: "gzip, deflate, br",
        requestPriority: "weight=220;exclusive=1",
        tlsVersion: "TLSv1.3",
        clientTcpRtt: 2,
        clientQuicRtt: 0,
        edgeRequestKeepAliveStatus: 1,
        edgeL4: { deliveryRate: 31478260 },
        tlsClientRandom: "must-not-be-collected",
        tlsClientAuth: { certSubjectDN: "must-not-be-collected" },
        latitude: "22.27",
        longitude: "114.17",
      }),
    );

    expect(context).toMatchObject({
      ip: "2001:db8::1234",
      asn: "48266",
      asOrganization: "IPXO",
      colo: "HKG",
      country: "HK",
      city: "Hong Kong",
      continent: "AS",
      timezone: "Asia/Hong_Kong",
      region: "Hong Kong",
      regionCode: "HK",
      isEuCountry: false,
      httpProtocol: "HTTP/2",
      clientAcceptEncoding: "gzip, deflate, br",
      requestPriority: "weight=220;exclusive=1",
      tlsVersion: "TLSv1.3",
      clientTcpRtt: 2,
      clientQuicRtt: 0,
      edgeRequestKeepAliveStatus: 1,
      edgeDeliveryRate: 31478260,
      xRequestedWith: "XMLHttpRequest",
      acceptLanguage: "en-US,en;q=0.9",
      deviceModel: "Pixel 9",
      cfRay: "ray-1-HKG",
    });
    expect(JSON.stringify(context)).not.toContain("must-not-be-collected");
    expect(context).not.toHaveProperty("latitude");
    expect(context).not.toHaveProperty("longitude");
    expect(context).not.toHaveProperty("tlsClientRandom");
  });

  it("does not trust X-Forwarded-For when Cloudflare's client IP header is absent", () => {
    const context = extractClickRequestContext(
      request({}, { "cf-connecting-ip": "", "x-forwarded-for": "198.51.100.8" }),
    );
    expect(context.ip).toBeUndefined();
  });

  it("round-trips compact JSON and ignores malformed or oversized stored values", () => {
    const original = { ip: "2001:db8::1", asn: "64512", xRequestedWith: "fetch" };
    expect(parseClickRequestContext(serializeClickRequestContext(original))).toEqual(original);
    expect(parseClickRequestContext("not-json")).toEqual({});
    expect(parseClickRequestContext("x".repeat(3000))).toEqual({});
  });

  it("#304 round-trips the bot shadow evidence (bot_reason[] + bot_score) through serialize/parse", () => {
    const original = {
      ip: "2001:db8::1",
      bot_reason: ["verified_bot", "datacenter_asn:16509"],
      bot_score: 100,
    };
    const round = parseClickRequestContext(serializeClickRequestContext(original));
    expect(round.bot_reason).toEqual(["verified_bot", "datacenter_asn:16509"]);
    expect(round.bot_score).toBe(100);
  });

  it("#304 projects clientTrustScore and keeps a bounded bot_reason array", () => {
    const context = extractClickRequestContext(
      request({ clientTrustScore: 12, verifiedBotCategory: "Likely automated" }),
    );
    expect(context.clientTrustScore).toBe(12);
    expect(context.verifiedBotCategory).toBe("Likely automated");
    // 恶意/超限 bot_reason 数组不被当作标量误读，也不破坏其余字段
    const oversized = parseClickRequestContext(
      JSON.stringify({ ip: "2001:db8::1", bot_reason: Array.from({ length: 40 }, () => "x".repeat(80)) }),
    );
    expect(oversized.bot_reason).toBeUndefined();
    expect(oversized.ip).toBe("2001:db8::1");
  });
});

it("marks oversized and unserializable optional values without losing the IP", () => {
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  const serialized = serializeClickRequestContext({ ip: "2001:db8::1", bad: circular } as any);
  expect(JSON.parse(serialized)).toMatchObject({ ip: "2001:db8::1", projectionTruncated: true, omittedCount: 1 });
});
