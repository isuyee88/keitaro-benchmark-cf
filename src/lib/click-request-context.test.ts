import { describe, expect, it } from "vitest";

import {
  extractClickRequestContext,
  parseClickRequestContext,
  serializeClickRequestContext,
  type ClickRequestContext,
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

const CLICK_URL = new URL("https://p.example/c/t?gclid=abc&utm_source=x&s1=y");

describe("click request context", () => {
  it("collects allowlisted Cloudflare properties, v3 derived fields and requested client headers", () => {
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
        edgeL4: { deliveryRate: 31478260 },
        requestHeaderNames: ["Host", "sec-ch-ua", "sec-fetch-site", "priority", "accept"],
        botManagement: {
          score: 11,
          verifiedBot: false,
          staticResource: false,
          corpProxy: "Google apps",
          detectionIds: [100, 200],
          ja3Hash: "00000000000000000000000000000000",
          ja4: "t13d1516h2_8daaf6152771_",
        },
        tlsClientRandom: "must-not-be-collected",
        tlsClientAuth: { certSubjectDN: "must-not-be-collected" },
        latitude: "22.27",
        longitude: "114.17",
      }),
      CLICK_URL,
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
      edgeDeliveryRate: 31478260,
      xRequestedWith: "XMLHttpRequest",
      acceptLanguage: "en-US,en;q=0.9",
      deviceModel: "Pixel 9",
      cfRay: "ray-1-HKG",
      proj_version: "v3",
      header_count: 5,
      has_sec_fetch: true,
      has_priority_header: true,
      has_ad_click_id: true,
      has_utm: true,
      param_count: 3,
      score: 11,
      verifiedBot: false,
      staticResource: false,
      corpProxy: "Google apps",
      ja3Hash: "00000000000000000000000000000000",
      ja4: "t13d1516h2_8daaf6152771_",
    });
    expect(context.header_order_hash).toMatch(/^[0-9a-z]{8}$/);
    expect(context.detectionIds).toEqual([100, 200]);
    expect(JSON.stringify(context)).not.toContain("must-not-be-collected");
    // 原始头名数组不落盘（只保留数量/标志/哈希）。
    expect(JSON.stringify(context)).not.toContain("sec-fetch-site");
    expect(context).not.toHaveProperty("latitude");
    expect(context).not.toHaveProperty("longitude");
    expect(context).not.toHaveProperty("tlsClientRandom");
    // 本任务移除的字段不再出现。
    expect(context).not.toHaveProperty("postalCode");
    expect(context).not.toHaveProperty("clientTrustScore");
    expect(context).not.toHaveProperty("edgeRequestKeepAliveStatus");
    expect(context).not.toHaveProperty("tlsClientExtensionsSha1Le");
    expect(context).not.toHaveProperty("projection");
    expect(context).not.toHaveProperty("rawCfArchived");
    expect(context).not.toHaveProperty("rawCfStatus");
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

  it("#304 Task 5 round-trips the bounded bot_evidence array (alias of bot_reason) through serialize/parse", () => {
    const original = {
      ip: "2001:db8::1",
      bot_evidence: ["ua:script", "tls_stack:node"],
      bot_reason: ["ua:script", "tls_stack:node"],
      bot_score: 100,
    };
    const round = parseClickRequestContext(serializeClickRequestContext(original));
    expect(round.bot_evidence).toEqual(["ua:script", "tls_stack:node"]);
    expect(round.bot_reason).toEqual(["ua:script", "tls_stack:node"]);
    expect(round.bot_score).toBe(100);

    const oversized = parseClickRequestContext(
      JSON.stringify({ ip: "2001:db8::1", bot_evidence: Array.from({ length: 40 }, () => "x".repeat(80)) }),
    );
    expect(oversized.bot_evidence).toBeUndefined();
    expect(oversized.ip).toBe("2001:db8::1");
  });

  it("drops legacy bot fields from the projection while keeping a bounded bot_reason array", () => {
    const context = extractClickRequestContext(
      request({ clientTrustScore: 12, edgeRequestKeepAliveStatus: 1, verifiedBotCategory: "Likely automated" }),
    );
    expect(context.clientTrustScore).toBeUndefined();
    expect(context.edgeRequestKeepAliveStatus).toBeUndefined();
    expect(context.verifiedBotCategory).toBe("Likely automated");
    // 恶意/超限 bot_reason 数组不被当作标量误读，也不破坏其余字段
    const oversized = parseClickRequestContext(
      JSON.stringify({ ip: "2001:db8::1", bot_reason: Array.from({ length: 40 }, () => "x".repeat(80)) }),
    );
    expect(oversized.bot_reason).toBeUndefined();
    expect(oversized.ip).toBe("2001:db8::1");
  });

  it("parses bounded detectionIds numbers and rejects oversize/malformed arrays without dropping ip", () => {
    const ok = parseClickRequestContext(JSON.stringify({ ip: "2001:db8::1", detectionIds: [1, 2, 3] }));
    expect(ok.detectionIds).toEqual([1, 2, 3]);
    expect(ok.ip).toBe("2001:db8::1");

    const tooMany = parseClickRequestContext(
      JSON.stringify({ ip: "2001:db8::1", detectionIds: Array.from({ length: 33 }, (_, i) => i) }),
    );
    expect(tooMany.detectionIds).toBeUndefined();
    expect(tooMany.ip).toBe("2001:db8::1");

    const malformed = parseClickRequestContext(JSON.stringify({ ip: "2001:db8::1", detectionIds: [1, "2", 3] }));
    expect(malformed.detectionIds).toBeUndefined();
    expect(malformed.ip).toBe("2001:db8::1");
  });

  it("reorders v3 bot-critical fields first and drops trailing geo under ~6 KiB pressure", () => {
    // geo/filler mass 写在 bot 字段之前，验证序列化器把它们重排到末尾、预算紧张时先丢 geo。
    const context: ClickRequestContext = {
      filler: "x".repeat(5910),
      city: "Hong Kong",
      continent: "AS",
      bot_verdict: "automated",
      bot_score: 92,
      proj_version: "v3",
      tlsVersion: "TLSv1.3",
    };
    const parsed = JSON.parse(serializeClickRequestContext(context));
    expect(parsed.bot_verdict).toBe("automated");
    expect(parsed.bot_score).toBe(92);
    expect(parsed.proj_version).toBe("v3");
    expect(parsed.tlsVersion).toBe("TLSv1.3");
    expect(parsed).not.toHaveProperty("city");
    expect(parsed).not.toHaveProperty("continent");
    expect(parsed.projectionOmissions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "city" }),
        expect.objectContaining({ field: "continent" }),
      ]),
    );
  });
});

it("marks oversized and unserializable optional values without losing the IP", () => {
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  const serialized = serializeClickRequestContext({ ip: "2001:db8::1", bad: circular } as any);
  expect(JSON.parse(serialized)).toMatchObject({ ip: "2001:db8::1", projectionTruncated: true, omittedCount: 1 });
});
