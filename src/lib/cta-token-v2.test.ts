import { describe, expect, it } from "vitest";
import {
  CTA_TOKEN_MAX_LENGTH,
  CTA_TOKEN_MAX_TTL_SECONDS,
  signCtaToken,
  verifyCtaToken,
  signCtaDeliveryToken,
  verifyCtaDeliveryToken,
  type CtaDeliveryTokenPayload,
  type CtaTokenPayload,
} from "./cta-token";

const secret = "test-only-delivery-current-0123456789abcdef";
const previous = "test-only-delivery-previous-0123456789abcdef";
const audience = "https://tracker.example";
const now = 1_794_300_000;
const legacy: CtaTokenPayload = {
  v: 1,
  purpose: "landing-cta",
  aud: audience,
  campaignId: "1",
  flowId: "2",
  schemaRevision: "revision-1",
  flowVersionId: "b".repeat(64),
  landingId: "3",
  landingVersionId: "a".repeat(64),
  rootClickId: "root-click-1",
  nonce: "3daf27bc-3d33-4238-aed7-a354ffdc6052",
  stage: "before_click",
  chosenOfferId: "4",
  sourceId: "source-1",
  macros: { keyword: "café & 中文", sub_id_1: "external-1", cost: "0.12", currency: "USD" },
  privacy: true,
  collectClicks: true,
  issuedAt: now,
  expiresAt: now + 600,
};
const base: CtaDeliveryTokenPayload = { ...legacy, v: 2, mode: "paired" };
const bytes = (value: string) => new TextEncoder().encode(value);
const b64 = (value: Uint8Array) =>
  btoa(String.fromCharCode(...value))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

// This independent encoder freezes the v1 wire contract and can authenticate
// hostile v2 JSON so validation tests do not merely test a bad signature.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object)
      .filter((key) => object[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

async function rawToken(
  payload: unknown,
  options: { prefix?: string; domain?: string; key?: string; rawJson?: string; bodyBytes?: Uint8Array } = {},
) {
  const body = b64(options.bodyBytes ?? bytes(options.rawJson ?? canonical(payload)));
  const key = await crypto.subtle.importKey(
    "raw",
    bytes(options.key ?? secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, bytes(`${options.domain ?? "track:cta:v2\n"}${body}`)),
  );
  return `${options.prefix ?? "cta2"}.${body}.${b64(signature)}`;
}

describe("versioned Landing delivery CTA capabilities", () => {
  it("preserves exact v1 bytes and legacy decode results", async () => {
    const expected = await rawToken(legacy, { prefix: "cta1", domain: "track:cta:v1\n" });
    expect(await signCtaToken(legacy, secret)).toBe(expected);
    expect(await verifyCtaToken(expected, secret, previous, { audience, now })).toEqual(legacy);
  });

  it.each(["paired", "independent"] as const)("roundtrips %s Before without losing attribution", async (mode) => {
    const payload = { ...base, mode };
    const original = structuredClone(payload);
    const token = await signCtaDeliveryToken(payload, secret);
    expect(token).toBe(await rawToken(payload));
    expect(token.startsWith("cta2.")).toBe(true);
    expect(token.length).toBeLessThanOrEqual(CTA_TOKEN_MAX_LENGTH);
    expect(await verifyCtaDeliveryToken(token, secret, "", { audience, now })).toEqual(payload);
    expect(payload).toEqual(original);
  });

  it.each(["paired", "independent"] as const)("roundtrips %s After without preselection", async (mode) => {
    const { chosenOfferId: _, ...withoutOffer } = base;
    const payload = { ...withoutOffer, mode, stage: "after_click" as const, privacy: false, collectClicks: false };
    expect(
      await verifyCtaDeliveryToken(await signCtaDeliveryToken(payload, secret), secret, "", { audience, now }),
    ).toEqual(payload);
  });

  it("separates v1 and v2 prefixes, signatures, and schemas", async () => {
    const v1 = await signCtaToken(legacy, secret);
    const v2 = await signCtaDeliveryToken(base, secret);
    expect(await verifyCtaToken(v2, secret, previous, { audience, now })).toBeNull();
    expect(await verifyCtaDeliveryToken(v1, secret, previous, { audience, now })).toBeNull();
    expect(await verifyCtaToken(v2.replace(/^cta2\./, "cta1."), secret, "", { audience, now })).toBeNull();
    expect(await verifyCtaDeliveryToken(v1.replace(/^cta1\./, "cta2."), secret, "", { audience, now })).toBeNull();
    for (const domain of ["track:cta:v1\n", "track:other:v2\n"]) {
      expect(await verifyCtaDeliveryToken(await rawToken(base, { domain }), secret, "", { audience, now })).toBeNull();
    }
    const wrongLegacy: unknown = base;
    const wrongDelivery: unknown = legacy;
    await expect(signCtaToken(wrongLegacy as CtaTokenPayload, secret)).rejects.toThrow("Invalid CTA");
    await expect(signCtaDeliveryToken(wrongDelivery as CtaDeliveryTokenPayload, secret)).rejects.toThrow("Invalid CTA");
  });

  it("supports secret rotation without accepting unconfigured keys", async () => {
    const old = await signCtaDeliveryToken(base, previous);
    expect(await verifyCtaDeliveryToken(old, secret, previous, { audience, now })).toEqual(base);
    expect(await verifyCtaDeliveryToken(old, "", previous, { audience, now })).toEqual(base);
    expect(await verifyCtaDeliveryToken(old, secret, "", { audience, now })).toBeNull();
    expect(await verifyCtaDeliveryToken(old, "", "", { audience, now })).toBeNull();
    for (const bad of ["", " ", "short", "x".repeat(4097)]) {
      await expect(signCtaDeliveryToken(base, bad)).rejects.toThrow("Invalid CTA");
    }
  });

  it.each([
    ["wrong audience", { audience: "https://other.example", now }],
    ["audience path", { audience: `${audience}/`, now }],
    ["expired", { audience, now: base.expiresAt }],
    ["future", { audience, now: now - 301 }],
    ["NaN time", { audience, now: Number.NaN }],
    ["negative time", { audience, now: -1 }],
    ["fractional time", { audience, now: now + 0.5 }],
  ])("rejects %s", async (_, options) => {
    expect(await verifyCtaDeliveryToken(await rawToken(base), secret, "", options)).toBeNull();
  });

  it("accepts maximum TTL, issuance-skew boundary and canonical local audiences", async () => {
    for (const aud of [audience, "http://localhost:8810", "http://127.0.0.1:8810", "http://[::1]:8810"]) {
      const payload = { ...base, aud, expiresAt: now + CTA_TOKEN_MAX_TTL_SECONDS };
      const token = await signCtaDeliveryToken(payload, secret);
      expect(await verifyCtaDeliveryToken(token, secret, "", { audience: aud, now: now - 300 })).toEqual(payload);
      expect(await verifyCtaDeliveryToken(token, secret, "", { audience: aud, now: payload.expiresAt - 1 })).toEqual(
        payload,
      );
    }
  });

  const invalid: [string, unknown][] = [
    ["v1", { ...base, v: 1 }],
    ["unknown version", { ...base, v: 3 }],
    ["missing mode", { ...base, mode: undefined }],
    ["unknown mode", { ...base, mode: "flattened" }],
    ["wrong purpose", { ...base, purpose: "click" }],
    ["missing Before Offer", { ...base, chosenOfferId: undefined }],
    ["After preselection", { ...base, stage: "after_click" }],
    ["unknown stage", { ...base, stage: "entry" }],
    ["arbitrary destination", { ...base, url: "https://evil.example" }],
    ["raw IP", { ...base, ip: "203.0.113.4" }],
    ["raw UA", { ...base, userAgent: "Browser" }],
    ["empty identity", { ...base, campaignId: "" }],
    ["oversized identity", { ...base, flowId: "x".repeat(129) }],
    ["path identity", { ...base, landingId: "../3" }],
    ["invalid flow hash", { ...base, flowVersionId: "bad" }],
    ["invalid landing hash", { ...base, landingVersionId: "A".repeat(64) }],
    ["invalid nonce", { ...base, nonce: "123" }],
    ["unknown macro", { ...base, macros: { destination: "https://evil.example" } }],
    ["prototype macro", { ...base, macros: JSON.parse('{"__proto__":"x"}') }],
    ["macro length", { ...base, macros: { keyword: "x".repeat(513) } }],
    [
      "macro UTF8 byte bound",
      {
        ...base,
        macros: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`sub_id_${i + 1}`, "汉".repeat(200)])),
      },
    ],
    ["negative cost", { ...base, macros: { cost: "-0.1" } }],
    ["infinite cost", { ...base, macros: { cost: "1".repeat(400) } }],
    ["exponent cost", { ...base, macros: { cost: "1e2" } }],
    ["string privacy", { ...base, privacy: "false" }],
    ["string collect", { ...base, collectClicks: "false" }],
    ["zero TTL", { ...base, expiresAt: now }],
    ["negative TTL", { ...base, expiresAt: now - 1 }],
    ["excessive TTL", { ...base, expiresAt: now + CTA_TOKEN_MAX_TTL_SECONDS + 1 }],
    ["fractional timestamp", { ...base, issuedAt: now + 0.5 }],
    ["public HTTP audience", { ...base, aud: "http://tracker.example" }],
    ["audience credentials", { ...base, aud: "https://user:password@tracker.example" }],
    ["audience path", { ...base, aud: `${audience}/cta` }],
    ["null", null],
    ["array", []],
  ];
  it.each(invalid)("rejects authenticated invalid schema: %s", async (_, payload) => {
    expect(await verifyCtaDeliveryToken(await rawToken(payload), secret, previous, { audience, now })).toBeNull();
    await expect(signCtaDeliveryToken(payload as CtaDeliveryTokenPayload, secret)).rejects.toThrow("Invalid CTA");
  });

  it("retains empty source/macros and bounded numeric cost", async () => {
    const payload = { ...base, sourceId: "", macros: { source: "", keyword: "", cost: ".5" } };
    expect(
      await verifyCtaDeliveryToken(await signCtaDeliveryToken(payload, secret), secret, "", { audience, now }),
    ).toEqual(payload);
  });

  it("rejects an oversized wire capability even when every individual field is bounded", async () => {
    const payload = {
      ...base,
      aud: `https://${"a".repeat(60)}.${"b".repeat(60)}.${"c.".repeat(850)}example`,
      campaignId: "c".repeat(128),
      flowId: "f".repeat(128),
      schemaRevision: "r".repeat(128),
      landingId: "l".repeat(128),
      rootClickId: "x".repeat(128),
      chosenOfferId: "o".repeat(128),
      sourceId: "s".repeat(128),
      macros: Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`sub_id_${i + 1}`, "x".repeat(512)])),
    };
    const token = await rawToken(payload);
    expect(payload.aud.length).toBeLessThanOrEqual(2048);
    expect(bytes(JSON.stringify(payload.macros)).length).toBeLessThanOrEqual(4096);
    expect(token.length).toBeGreaterThan(CTA_TOKEN_MAX_LENGTH);
    await expect(signCtaDeliveryToken(payload, secret)).rejects.toThrow("Invalid CTA");
    expect(await verifyCtaDeliveryToken(token, secret, "", { audience: payload.aud, now })).toBeNull();
  });

  it.each([
    ["empty", ""],
    ["prefix only", "cta2"],
    ["extra component", "cta2.a.b.c"],
    ["empty body", "cta2..abc"],
    ["invalid alphabet", "cta2.?.abc"],
    ["oversized", `cta2.${"a".repeat(CTA_TOKEN_MAX_LENGTH)}.abc`],
  ])("rejects malformed or oversized wire token: %s", async (_, token) => {
    expect(await verifyCtaDeliveryToken(token, secret, previous, { audience, now })).toBeNull();
  });

  it("rejects authenticated invalid UTF8/JSON and noncanonical JSON", async () => {
    for (const token of [
      await rawToken(base, { bodyBytes: new Uint8Array([0xff, 0xfe]) }),
      await rawToken(base, { rawJson: "{" }),
      await rawToken(base, { rawJson: JSON.stringify(base) }),
      await rawToken(base, { rawJson: ` ${canonical(base)}` }),
    ]) {
      expect(await verifyCtaDeliveryToken(token, secret, "", { audience, now })).toBeNull();
    }
  });

  it("rejects body/signature corruption, padding and truncated signatures", async () => {
    const [prefix, body, signature] = (await signCtaDeliveryToken(base, secret)).split(".");
    for (const token of [
      `${prefix}.${body.slice(0, -1)}A.${signature}`,
      `${prefix}.${body}=.${signature}`,
      `${prefix}.${body}.${signature}=`,
      `${prefix}.${body}.${signature.slice(0, -2)}`,
      `${prefix}.${body}.${signature.slice(0, -1)}!`,
    ]) {
      expect(await verifyCtaDeliveryToken(token, secret, "", { audience, now })).toBeNull();
    }
  });
});
