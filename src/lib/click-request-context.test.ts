import { describe, expect, it, vi } from "vitest";

import {
  applyIpModeToClickRequestContext,
  DEFAULT_IP_HASH_DOMAIN_KEY,
  extractClickRequestContext,
  extractClickRequestContextWithPrivacy,
  hashIpAddress,
  parseClickRequestContext,
  resolveIpHashSecret,
  serializeClickRequestContext,
  truncateIpAddress,
} from "./click-request-context";
import { buildClickContext } from "./click-context-store";
import { privacySettingsSchema } from "./settings";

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

describe("P0-6 IP anonymization & round-trip contract", () => {
  it("defaults privacy.ipMode to full for backward compatibility and validates enum values", () => {
    expect(privacySettingsSchema.parse({})).toEqual({
      allowCollectingData: true,
      ipMode: "full",
      consentMode: "off",
      honorGpc: false,
    });
    for (const ipMode of ["full", "truncate", "hash", "none"] as const) {
      expect(privacySettingsSchema.parse({ allowCollectingData: true, ipMode }).ipMode).toBe(ipMode);
    }
    expect(() => privacySettingsSchema.parse({ ipMode: "invalid" })).toThrow();
  });

  it("truncates IPv4 to /24 and IPv6 to /48", () => {
    expect(truncateIpAddress("203.0.113.42")).toBe("203.0.113.0");
    expect(truncateIpAddress("2001:0db8:85a3:0000:0000:8a2e:0370:7334")).toBe("2001:db8:85a3::");
    expect(truncateIpAddress("::ffff:198.51.100.77")).toBe("198.51.100.0");
    expect(truncateIpAddress("not-an-ip")).toBeNull();
  });

  it("hashes IP with HMAC-SHA256 (or SHA-256 fallback) truncated to 128-bit", async () => {
    const withSecret = await hashIpAddress("203.0.113.42", "pepper-secret-0123456789");
    expect(withSecret).toMatch(/^h1:[0-9a-f]{32}$/);
    expect(await hashIpAddress("203.0.113.42", "other-secret-0123456789")).not.toBe(withSecret);

    const noSecret = await hashIpAddress("2001:0db8::1");
    const noSecretNormalized = await hashIpAddress("2001:db8:0:0:0:0:0:1");
    expect(noSecret).toMatch(/^h1:[0-9a-f]{32}$/);
    expect(noSecret).toBe(noSecretNormalized);
  });

  it("resolves IP hash secret from IP_HASH_PEPPER -> CLICK_TOKEN_SECRET -> domain-isolated default (never ADMIN_JWT_SECRET)", () => {
    expect(
      resolveIpHashSecret({
        IP_HASH_PEPPER: "pepper-1",
        CLICK_TOKEN_SECRET: "click-1",
      }),
    ).toBe("pepper-1");
    expect(
      resolveIpHashSecret({
        CLICK_TOKEN_SECRET: "click-1",
      }),
    ).toBe("click-1");

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const envWithOnlyJwt = { ADMIN_JWT_SECRET: "admin-jwt-secret-should-never-be-used" } as {
        IP_HASH_PEPPER?: string;
        CLICK_TOKEN_SECRET?: string;
      };
      expect(resolveIpHashSecret(envWithOnlyJwt)).toBe(DEFAULT_IP_HASH_DOMAIN_KEY);
      expect(resolveIpHashSecret({})).toBe(DEFAULT_IP_HASH_DOMAIN_KEY);
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it.each([
    {
      ipMode: "full" as const,
      expectedIp: "203.0.113.42",
    },
    {
      ipMode: "truncate" as const,
      expectedIp: "203.0.113.0",
    },
    {
      ipMode: "hash" as const,
      expectedIpPattern: /^h1:[0-9a-f]{32}$/,
    },
    {
      ipMode: "none" as const,
      expectedIp: undefined,
    },
  ])(
    "round-trips ipMode=$ipMode through serializeClickRequestContext/parseClickRequestContext and buildClickContext",
    async ({ ipMode, expectedIp, expectedIpPattern }) => {
      const req = request({ country: "US", colo: "LAX", asn: 15169 }, { "cf-connecting-ip": "203.0.113.42" });
      const extracted = await extractClickRequestContextWithPrivacy(req, {
        ipMode,
        ipHashSecret: "unit-test-pepper",
        ipSource: "cloudflare_header",
      });
      // 保留 country/colo/asn 与风控派生字段
      const withRisk = await applyIpModeToClickRequestContext(
        {
          ...extracted,
          ip_class: "hosting",
          ip_score: 80,
          ip_reason: ["dc:asn"],
          bot_reason: ["datacenter_asn:15169"],
        },
        { ipMode, ipHashSecret: "unit-test-pepper" },
      );

      // AE blob19 往返契约：serialize -> parse
      const parsedAe = parseClickRequestContext(serializeClickRequestContext(withRisk));
      // DO network / D1 conversion_click_context.network_json 共用同一出口
      const clickCtx = await buildClickContext({
        clickId: "019a3f2c-7d1e-7abc-8def-0123456789ab",
        campaignIds: ["camp-1"],
        capturedAt: "2026-12-10T00:00:00.000Z",
        network: withRisk,
        client: {},
        dimensions: { country: "US" },
        subIds: [],
      });

      for (const target of [parsedAe, clickCtx.network]) {
        expect(target.country).toBe("US");
        expect(target.colo).toBe("LAX");
        expect(target.asn).toBe("15169");
        expect(target.ip_class).toBe("hosting");
        expect(target.ip_score).toBe(80);
        expect(target.ip_reason).toEqual(["dc:asn"]);
        expect(target.bot_reason).toEqual(["datacenter_asn:15169"]);
        if (expectedIpPattern) {
          expect(target.ip).toMatch(expectedIpPattern);
        } else {
          expect(target.ip).toBe(expectedIp);
        }
      }
    },
  );
});
