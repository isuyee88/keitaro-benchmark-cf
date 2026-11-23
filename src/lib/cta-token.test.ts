import { describe, expect, it } from "vitest";
import { createCt3 } from "./ct3";
import {
  CTA_TOKEN_MAX_LENGTH,
  CTA_TOKEN_MAX_TTL_SECONDS,
  signCtaToken,
  verifyCtaToken,
  type CtaTokenPayload,
} from "./cta-token";

const secret = "test-only-cta-current-0123456789abcdef";
const previous = "test-only-cta-previous-0123456789abcdef";
const now = 1_794_300_000;
const audience = "https://tracker.example";
const base: CtaTokenPayload = {
  v: 1,
  purpose: "landing-cta",
  aud: audience,
  campaignId: "1",
  flowId: "2",
  schemaRevision: "rev-1",
  flowVersionId: "b".repeat(64),
  landingId: "3",
  landingVersionId: "a".repeat(64),
  rootClickId: "root-click-1",
  nonce: "3daf27bc-3d33-4238-aed7-a354ffdc6052",
  stage: "before_click",
  chosenOfferId: "4",
  sourceId: "source-1",
  macros: { keyword: "café & test", sub_id_1: "external-1", cost: "0.12" },
  privacy: true,
  collectClicks: true,
  issuedAt: now,
  expiresAt: now + 600,
};

const bytes = (value: string) => new TextEncoder().encode(value);
const b64 = (value: Uint8Array) =>
  btoa(String.fromCharCode(...value))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

// Independently produce correctly signed hostile payloads: verifier must validate
// schema and time as well as the MAC. The prefix is part of the signing domain.
async function rawToken(payload: unknown, key = secret, domain = "track:cta:v1\n") {
  const body = b64(bytes(typeof payload === "string" ? payload : JSON.stringify(payload)));
  const cryptoKey = await crypto.subtle.importKey("raw", bytes(key), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, bytes(`${domain}${body}`)));
  return `cta1.${body}.${b64(signature)}`;
}

describe("purpose-separated Landing CTA capabilities", () => {
  it("drops removed sub_id_11..30 macros from tokens issued before the 10-slot cap", async () => {
    const sorted = (value: unknown): unknown =>
      value !== null && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, sorted((value as Record<string, unknown>)[key])]),
          )
        : value;
    const legacy = await rawToken(sorted({ ...base, macros: { ...base.macros, sub_id_30: "old" } }));
    expect(await verifyCtaToken(legacy, secret, "", { audience, now })).toEqual(base);
    const unknownMacro = await rawToken(sorted({ ...base, macros: { ...base.macros, sub_id_31: "x" } }));
    expect(await verifyCtaToken(unknownMacro, secret, "", { audience, now })).toBeNull();
    const unknownField = await rawToken(sorted({ ...base, extra: "x" }));
    expect(await verifyCtaToken(unknownField, secret, "", { audience, now })).toBeNull();
    const fresh = await signCtaToken({ ...base, macros: { ...base.macros, sub_id_12: "old" } }, secret);
    expect(await verifyCtaToken(fresh, secret, "", { audience, now })).toEqual(base);
  });

  it("roundtrips bounded references without mutating its input", async () => {
    const payload = structuredClone(base);
    const token = await signCtaToken(payload, secret);
    expect(token.length).toBeLessThanOrEqual(CTA_TOKEN_MAX_LENGTH);
    expect(await verifyCtaToken(token, secret, "", { audience, now })).toEqual(payload);
    expect(payload).toEqual(base);
    expect(token.startsWith("cta1.")).toBe(true);
  });

  it("supports after-click without preselecting an Offer and honors privacy/collection flags", async () => {
    const { chosenOfferId: _, ...withoutOffer } = base;
    const payload = {
      ...withoutOffer,
      stage: "after_click" as const,
      privacy: false,
      collectClicks: false,
      macros: {},
    };
    const token = await signCtaToken(payload, secret);
    expect(await verifyCtaToken(token, secret, "", { audience, now })).toEqual(payload);
  });

  it("allows a missing configured Source and preserves explicitly empty bounded macros", async () => {
    const payload = { ...base, sourceId: "", macros: { source: "", keyword: "" } };
    expect(await verifyCtaToken(await signCtaToken(payload, secret), secret, "", { audience, now })).toEqual(payload);
    const longSource = { ...payload, macros: { source: "s".repeat(513) } };
    await expect(signCtaToken(longSource, secret)).rejects.toThrow("Invalid CTA");
  });

  it("accepts only a configured current or previous secret, never an empty secret", async () => {
    const old = await signCtaToken(base, previous);
    expect(await verifyCtaToken(old, secret, previous, { audience, now })).toEqual(base);
    expect(await verifyCtaToken(old, secret, "", { audience, now })).toBeNull();
    expect(await verifyCtaToken(old, "", previous, { audience, now })).toEqual(base);
    const emptyKey = await rawToken(base, "not-empty");
    expect(await verifyCtaToken(emptyKey, "", "", { audience, now })).toBeNull();
    await expect(signCtaToken(base, "")).rejects.toThrow("Invalid CTA");
    await expect(signCtaToken(base, " ")).rejects.toThrow("Invalid CTA");
  });

  it("does not exchange CTA and ct3 tokens even when both services share key material", async () => {
    const ct3 = createCt3();
    const ct3Token = await ct3.sign(
      {
        clickId: "root",
        campaignId: "1",
        flowId: "2",
        landingId: "3",
        offerId: "4",
        variant: "a",
        issuedAt: new Date(now * 1000).toISOString(),
      },
      secret,
    );
    expect(await verifyCtaToken(ct3Token, secret, "", { audience, now })).toBeNull();
    expect(
      await verifyCtaToken(await rawToken(base, secret, "track:other:v1\n"), secret, "", { audience, now }),
    ).toBeNull();
    expect(await ct3.verify(await signCtaToken(base, secret), secret, "")).toBeNull();
  });

  it.each([
    ["other origin", { audience: "https://other.example", now }],
    ["trailing slash", { audience: `${audience}/`, now }],
    ["expired boundary", { audience, now: base.expiresAt }],
    ["too far in future", { audience, now: now - 301 }],
    ["invalid time", { audience, now: Number.NaN }],
  ])("rejects %s", async (_, options) => {
    expect(await verifyCtaToken(await signCtaToken(base, secret), secret, "", options)).toBeNull();
  });

  it("accepts the maximum controlled TTL and the five-minute issuance skew boundary", async () => {
    const payload = { ...base, expiresAt: now + CTA_TOKEN_MAX_TTL_SECONDS };
    const token = await signCtaToken(payload, secret);
    expect(await verifyCtaToken(token, secret, "", { audience, now: now - 300 })).toEqual(payload);
    expect(await verifyCtaToken(token, secret, "", { audience, now: payload.expiresAt - 1 })).toEqual(payload);
  });

  it("permits canonical HTTP loopback origins for local development", async () => {
    for (const aud of ["http://127.0.0.1:5173", "http://localhost:5173", "http://[::1]:5173"]) {
      const payload = { ...base, aud };
      expect(await verifyCtaToken(await signCtaToken(payload, secret), secret, "", { audience: aud, now })).toEqual(
        payload,
      );
    }
  });

  const invalid: [string, unknown][] = [
    ["unknown version", { ...base, v: 2 }],
    ["other purpose", { ...base, purpose: "click" }],
    ["missing before Offer", { ...base, chosenOfferId: undefined }],
    ["after preselection", { ...base, stage: "after_click" }],
    ["unknown stage", { ...base, stage: "landing" }],
    ["unknown field", { ...base, url: "https://evil.example" }],
    ["raw IP", { ...base, ip: "203.0.113.4" }],
    ["raw User-Agent", { ...base, userAgent: "Browser" }],
    ["empty ID", { ...base, flowId: "" }],
    ["oversized ID", { ...base, flowId: "f".repeat(129) }],
    ["path ID", { ...base, flowId: "../../offer" }],
    ["invalid hash", { ...base, landingVersionId: "not-a-hash" }],
    ["missing Flow version", { ...base, flowVersionId: undefined }],
    ["invalid Flow version", { ...base, flowVersionId: "not-a-hash" }],
    ["missing nonce", { ...base, nonce: "" }],
    ["unknown macro", { ...base, macros: { destination: "https://evil.example" } }],
    ["raw URL macro", { ...base, macros: { url: "https://evil.example" } }],
    ["prototype macro", { ...base, macros: JSON.parse('{"__proto__":"x"}') }],
    ["oversized value", { ...base, macros: { keyword: "x".repeat(513) } }],
    [
      "oversized macro map",
      {
        ...base,
        macros: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`sub_id_${i + 1}`, "汉".repeat(200)])),
      },
    ],
    ["negative cost", { ...base, macros: { cost: "-1" } }],
    ["infinite cost", { ...base, macros: { cost: "Infinity" } }],
    ["ambiguous cost", { ...base, macros: { cost: " " } }],
    ["invalid boolean", { ...base, privacy: "true" }],
    ["zero TTL", { ...base, expiresAt: now }],
    ["reversed TTL", { ...base, expiresAt: now - 1 }],
    ["excessive TTL", { ...base, expiresAt: now + CTA_TOKEN_MAX_TTL_SECONDS + 1 }],
    ["fractional issuance", { ...base, issuedAt: now + 0.5 }],
    ["insecure public origin", { ...base, aud: "http://tracker.example" }],
    ["origin with path", { ...base, aud: `${audience}/cta` }],
    ["origin credentials", { ...base, aud: "https://user:pass@tracker.example" }],
    ["malformed origin", { ...base, aud: "not a URL" }],
    ["null", null],
    ["array", []],
  ];
  it.each(invalid)("rejects signed invalid schema: %s", async (_, payload) => {
    expect(await verifyCtaToken(await rawToken(payload), secret, previous, { audience, now })).toBeNull();
    await expect(signCtaToken(payload as CtaTokenPayload, secret)).rejects.toThrow("Invalid CTA");
  });

  it.each([
    "",
    "cta1",
    "cta2.a.b",
    "cta1.a.b.c",
    "cta1..abc",
    "cta1.?.abc",
    `cta1.${"a".repeat(CTA_TOKEN_MAX_LENGTH)}.abc`,
  ])("rejects malformed or oversized input without throwing", async (token) => {
    expect(await verifyCtaToken(token, secret, previous, { audience, now })).toBeNull();
  });

  it("rejects malformed UTF8/JSON, signature truncation, and noncanonical base64", async () => {
    const token = await signCtaToken(base, secret);
    const [prefix, body, signature] = token.split(".");
    for (const changed of [
      `${prefix}.${body}.${signature.slice(0, -1)}`,
      `${prefix}.${body}=.${signature}`,
      `${prefix}.${body}.${signature}=`,
      `${prefix}.${body}.${signature.slice(0, -1)}!`,
    ]) {
      expect(await verifyCtaToken(changed, secret, "", { audience, now })).toBeNull();
    }
    expect(await verifyCtaToken(await rawToken("{"), secret, "", { audience, now })).toBeNull();
    expect(await verifyCtaToken(await rawToken('"text"'), secret, "", { audience, now })).toBeNull();
  });
});
