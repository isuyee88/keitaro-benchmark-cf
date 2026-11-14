import { describe, expect, it, vi } from "vitest";
import {
  CTA_TOKEN_MAX_LENGTH,
  CTA_TOKEN_MAX_TTL_SECONDS,
  decryptExternalCtaToken,
  encryptExternalCtaToken,
  signCtaDeliveryToken,
  signCtaToken,
  verifyCtaDeliveryToken,
  verifyCtaToken,
  type CtaDeliveryTokenPayload,
  type CtaTokenPayload,
} from "./cta-token";

const secret = "test-only-external-current-0123456789abcdef";
const previous = "test-only-external-previous-0123456789abcdef";
const audience = "https://tracker.example";
const now = 1_794_300_000;
const base: CtaDeliveryTokenPayload = {
  v: 2,
  mode: "paired",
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
const bytes = (value: string) => new TextEncoder().encode(value);
const b64 = (value: Uint8Array) =>
  btoa(String.fromCharCode(...value))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const unb64 = (value: string) =>
  Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));

// Independent reference encryption authenticates hostile JSON and freezes the
// wire/key domains without relying on the implementation's encoder or schema.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object)
      .filter((name) => object[name] !== undefined)
      .sort()
      .map((name) => `${JSON.stringify(name)}:${canonical(object[name])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

async function referenceKey(key: string, salt?: string, info?: string) {
  const material = await crypto.subtle.importKey("raw", bytes(key), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: bytes(salt ?? "track:external-landing-cta:key:v2"),
      info: bytes(info ?? "track:external-landing-cta:aes-256-gcm:v2"),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function rawToken(
  payload: unknown,
  options: {
    key?: string;
    salt?: string;
    info?: string;
    aad?: string;
    rawJson?: string;
    plaintext?: Uint8Array;
    iv?: Uint8Array;
  } = {},
) {
  const iv = options.iv ?? Uint8Array.from({ length: 12 }, (_, i) => i + 1);
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      tagLength: 128,
      additionalData: bytes(options.aad ?? `track:external-landing-cta:v2\n${audience}`),
    },
    await referenceKey(options.key ?? secret, options.salt, options.info),
    options.plaintext ?? bytes(options.rawJson ?? canonical(payload)),
  );
  return `cte2.${b64(iv)}.${b64(new Uint8Array(ciphertext))}`;
}

function maxMacros() {
  const macros = { keyword: "中".repeat(512), sub_id_1: "文".repeat(512), sub_id_2: "a".repeat(512), sub_id_3: "" };
  return { ...macros, sub_id_3: "b".repeat(4096 - bytes(JSON.stringify(macros)).length) };
}

function payloadBytes(length: number): CtaDeliveryTokenPayload {
  const payload = {
    ...base,
    campaignId: "c".repeat(128),
    flowId: "f".repeat(128),
    schemaRevision: "r".repeat(128),
    landingId: "l".repeat(128),
    rootClickId: "x".repeat(128),
    chosenOfferId: "o".repeat(128),
    sourceId: "s".repeat(128),
    macros: maxMacros(),
    aud: "https://a.example",
  };
  return { ...payload, aud: `https://${"a".repeat(length - bytes(canonical(payload)).length + 1)}.example` };
}

describe("encrypted external Landing continuation capabilities", () => {
  it.each(["paired", "independent"] as const)("roundtrips %s Before with complete attribution", async (mode) => {
    const payload = { ...base, mode };
    const original = structuredClone(payload);
    const token = await encryptExternalCtaToken(payload, secret);
    expect(token).toMatch(/^cte2\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
    expect(await decryptExternalCtaToken(token, secret, "", { audience, now })).toEqual(payload);
    expect(payload).toEqual(original);
    const [, iv, ciphertext] = token.split(".");
    const plaintext = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: unb64(iv),
        tagLength: 128,
        additionalData: bytes(`track:external-landing-cta:v2\n${audience}`),
      },
      await referenceKey(secret),
      unb64(ciphertext),
    );
    expect(new TextDecoder().decode(plaintext)).toBe(canonical(payload));
    expect(unb64(ciphertext).length).toBe(bytes(canonical(payload)).length + 16);
  });

  it.each(["paired", "independent"] as const)("roundtrips %s After without preselection", async (mode) => {
    const { chosenOfferId: _, ...after } = base;
    const payload = { ...after, mode, stage: "after_click" as const, privacy: false, collectClicks: false };
    expect(
      await decryptExternalCtaToken(await encryptExternalCtaToken(payload, secret), secret, "", { audience, now }),
    ).toEqual(payload);
  });

  it("encrypts maximum allowed UTF8 macros without truncation or cleartext context", async () => {
    const payload = { ...base, macros: maxMacros() };
    expect(bytes(JSON.stringify(payload.macros)).length).toBe(4096);
    const token = await encryptExternalCtaToken(payload, secret);
    expect(token.length).toBeLessThanOrEqual(CTA_TOKEN_MAX_LENGTH);
    expect(await decryptExternalCtaToken(token, secret, "", { audience, now })).toEqual(payload);
    const ciphertext = new TextDecoder().decode(unb64(token.split(".")[2]));
    expect(ciphertext).not.toContain("keyword");
    expect(ciphertext).not.toContain("root-click-1");
    expect(ciphertext).not.toContain("中".repeat(8));
  });

  it("generates a new cryptographically random 96-bit IV on every issuance", async () => {
    const first = await encryptExternalCtaToken(base, secret);
    const second = await encryptExternalCtaToken(base, secret);
    expect(unb64(first.split(".")[1]).length).toBe(12);
    expect(first.split(".")[1]).not.toBe(second.split(".")[1]);
    expect(first).not.toBe(second);
    expect(await decryptExternalCtaToken(first, secret, "", { audience, now })).toEqual(base);
    expect(await decryptExternalCtaToken(second, secret, "", { audience, now })).toEqual(base);
  });

  it("accepts the exact 8192-character wire boundary and rejects one more before cryptography", async () => {
    const allowed = payloadBytes(6111);
    const oversized = payloadBytes(6112);
    expect(bytes(canonical(allowed)).length).toBe(6111);
    expect(bytes(canonical(oversized)).length).toBe(6112);
    const token = await encryptExternalCtaToken(allowed, secret);
    expect(token.length).toBe(8192);
    expect(await decryptExternalCtaToken(token, secret, "", { audience: allowed.aud, now })).toEqual(allowed);
    const derive = vi.spyOn(crypto.subtle, "deriveKey");
    const encrypt = vi.spyOn(crypto.subtle, "encrypt");
    const random = vi.spyOn(crypto, "getRandomValues");
    try {
      await expect(encryptExternalCtaToken(oversized, secret)).rejects.toThrow("Invalid CTA");
      expect(await decryptExternalCtaToken(`${token}A`, secret, "", { audience: allowed.aud, now })).toBeNull();
      expect(derive).not.toHaveBeenCalled();
      expect(encrypt).not.toHaveBeenCalled();
      expect(random).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("accepts independently encrypted canonical v2 and rotates current/previous keys", async () => {
    const token = await rawToken(base, { key: previous });
    expect(await decryptExternalCtaToken(token, secret, previous, { audience, now })).toEqual(base);
    expect(await decryptExternalCtaToken(token, "", previous, { audience, now })).toEqual(base);
    expect(await decryptExternalCtaToken(token, secret, "", { audience, now })).toBeNull();
    expect(await decryptExternalCtaToken(token, "", "", { audience, now })).toBeNull();
    expect(await decryptExternalCtaToken(token, secret, secret, { audience, now })).toBeNull();
  });

  it.each(["", " ", "short", "x".repeat(4097)])("rejects an invalid issuance secret %j", async (key) => {
    await expect(encryptExternalCtaToken(base, key)).rejects.toThrow("Invalid CTA");
    expect(await decryptExternalCtaToken(await rawToken(base, { key }), key, "", { audience, now })).toBeNull();
  });

  it("rejects changed IV, ciphertext and authentication tag", async () => {
    const token = await rawToken(base);
    const [, iv, ciphertext] = token.split(".");
    for (const [part, offset] of [
      ["iv", 0],
      ["ciphertext", 0],
      ["ciphertext", unb64(ciphertext).length - 1],
    ] as const) {
      const original = unb64(part === "iv" ? iv : ciphertext);
      const changed = original.map((byte, index) => (index === offset ? byte ^ 1 : byte));
      const tampered = part === "iv" ? `cte2.${b64(changed)}.${ciphertext}` : `cte2.${iv}.${b64(changed)}`;
      expect(await decryptExternalCtaToken(tampered, secret, "", { audience, now })).toBeNull();
    }
  });

  it.each([
    ["wrong AAD domain", { aad: `track:cta:v2\n${audience}` }],
    ["wrong AAD audience", { aad: "track:external-landing-cta:v2\nhttps://other.example" }],
    ["wrong HKDF salt", { salt: "track:other:key:v2" }],
    ["wrong HKDF info", { info: "track:other:aes-256-gcm:v2" }],
    ["wrong key", { key: "test-only-unconfigured-key-0123456789abcdef" }],
  ])("rejects an authenticated token from %s", async (_, options) => {
    expect(
      await decryptExternalCtaToken(await rawToken(base, options), secret, previous, { audience, now }),
    ).toBeNull();
  });

  it.each([
    ["wrong audience", { audience: "https://other.example", now }],
    ["noncanonical audience", { audience: `${audience}/`, now }],
    ["expired", { audience, now: base.expiresAt }],
    ["future issuance", { audience, now: now - 301 }],
    ["invalid now", { audience, now: Number.NaN }],
    ["negative now", { audience, now: -1 }],
    ["fractional now", { audience, now: now + 0.5 }],
  ])("rejects %s", async (_, options) => {
    expect(await decryptExternalCtaToken(await rawToken(base), secret, "", options)).toBeNull();
  });

  it("accepts maximum TTL, the skew boundary and canonical loopback audiences", async () => {
    for (const aud of [audience, "http://localhost:8810", "http://127.0.0.1:8810", "http://[::1]:8810"]) {
      const payload = { ...base, aud, expiresAt: now + CTA_TOKEN_MAX_TTL_SECONDS };
      const token = await encryptExternalCtaToken(payload, secret);
      expect(await decryptExternalCtaToken(token, secret, "", { audience: aud, now: now - 300 })).toEqual(payload);
      expect(await decryptExternalCtaToken(token, secret, "", { audience: aud, now: payload.expiresAt - 1 })).toEqual(
        payload,
      );
    }
  });

  it("checks the authenticated payload audience as well as the AAD audience", async () => {
    const token = await rawToken({ ...base, aud: "https://other.example" });
    expect(await decryptExternalCtaToken(token, secret, "", { audience, now })).toBeNull();
  });

  it("uses the current clock when verification time is omitted", async () => {
    const token = await rawToken(base);
    const clock = vi.spyOn(Date, "now").mockReturnValue(now * 1000);
    try {
      expect(await decryptExternalCtaToken(token, secret, "", { audience })).toEqual(base);
    } finally {
      clock.mockRestore();
    }
  });

  const invalid: [string, unknown][] = [
    ["v1", { ...base, v: 1 }],
    ["unknown version", { ...base, v: 3 }],
    ["missing mode", { ...base, mode: undefined }],
    ["unknown mode", { ...base, mode: "flattened" }],
    ["wrong purpose", { ...base, purpose: "click" }],
    ["missing Before selection", { ...base, chosenOfferId: undefined }],
    ["After preselection", { ...base, stage: "after_click" }],
    ["unknown stage", { ...base, stage: "entry" }],
    ["arbitrary URL", { ...base, url: "https://evil.example" }],
    ["raw IP", { ...base, ip: "203.0.113.4" }],
    ["empty identity", { ...base, campaignId: "" }],
    ["oversized identity", { ...base, flowId: "x".repeat(129) }],
    ["path identity", { ...base, landingId: "../3" }],
    ["bad version hash", { ...base, landingVersionId: "bad" }],
    ["invalid nonce", { ...base, nonce: "bad" }],
    ["unknown macro", { ...base, macros: { destination: "https://evil.example" } }],
    ["prototype macro", { ...base, macros: JSON.parse('{"__proto__":"x"}') }],
    ["oversized macro", { ...base, macros: { keyword: "x".repeat(513) } }],
    ["oversized UTF8 macros", { ...base, macros: { ...maxMacros(), sub_id_4: "多" } }],
    ["negative cost", { ...base, macros: { cost: "-0.1" } }],
    ["infinite cost", { ...base, macros: { cost: "1".repeat(400) } }],
    ["exponent cost", { ...base, macros: { cost: "1e2" } }],
    ["string privacy", { ...base, privacy: "false" }],
    ["string collection", { ...base, collectClicks: "false" }],
    ["zero TTL", { ...base, expiresAt: now }],
    ["excessive TTL", { ...base, expiresAt: now + CTA_TOKEN_MAX_TTL_SECONDS + 1 }],
    ["fractional timestamp", { ...base, issuedAt: now + 0.5 }],
    ["public HTTP audience", { ...base, aud: "http://tracker.example" }],
    ["audience credentials", { ...base, aud: "https://user:password@tracker.example" }],
    ["audience path", { ...base, aud: `${audience}/cta` }],
    ["null", null],
    ["array", []],
  ];
  it.each(invalid)("rejects authenticated invalid schema: %s", async (_, payload) => {
    expect(await decryptExternalCtaToken(await rawToken(payload), secret, "", { audience, now })).toBeNull();
    await expect(encryptExternalCtaToken(payload as CtaDeliveryTokenPayload, secret)).rejects.toThrow("Invalid CTA");
  });

  it.each([
    ["ordinary JSON order", bytes(JSON.stringify(base))],
    ["leading whitespace", bytes(` ${canonical(base)}`)],
    ["duplicate field", bytes(canonical(base).replace('"v":2', '"v":2,"v":2'))],
    ["malformed JSON", bytes("{")],
    ["UTF8 BOM", new Uint8Array([0xef, 0xbb, 0xbf, ...bytes(canonical(base))])],
    ["invalid UTF8", new Uint8Array([0xff])],
    ["double-encoded cta2", bytes("cta2.body.signature")],
  ] as const)("rejects authenticated noncanonical plaintext: %s", async (_, plaintext) => {
    expect(
      await decryptExternalCtaToken(await rawToken(base, { plaintext }), secret, "", { audience, now }),
    ).toBeNull();
  });

  it("keeps all three formats isolated without a downgrade path", async () => {
    const { mode: _, ...old } = base;
    const legacy: CtaTokenPayload = { ...old, v: 1 };
    const v1 = await signCtaToken(legacy, secret);
    const v2 = await signCtaDeliveryToken(base, secret);
    const encrypted = await encryptExternalCtaToken(base, secret);
    expect(await decryptExternalCtaToken(v1, secret, "", { audience, now })).toBeNull();
    expect(await decryptExternalCtaToken(v2, secret, "", { audience, now })).toBeNull();
    expect(await verifyCtaToken(encrypted, secret, "", { audience, now })).toBeNull();
    expect(await verifyCtaDeliveryToken(encrypted, secret, "", { audience, now })).toBeNull();
    expect(await decryptExternalCtaToken(v2.replace(/^cta2\./, "cte2."), secret, "", { audience, now })).toBeNull();
    expect(
      await verifyCtaDeliveryToken(encrypted.replace(/^cte2\./, "cta2."), secret, "", { audience, now }),
    ).toBeNull();
  });

  it("rejects malformed envelopes before importing or deriving keys", async () => {
    const token = await rawToken(base);
    const [, iv, ciphertext] = token.split(".");
    const malformed: unknown[] = [
      null,
      123,
      "",
      "cte2",
      `${token}.extra`,
      `${token}\n`,
      `cte3.${iv}.${ciphertext}`,
      `cte2..${ciphertext}`,
      `cte2.${iv}.`,
      `cte2.${iv}=.${ciphertext}`,
      `cte2.${iv}.${ciphertext}=`,
      `cte2.${b64(new Uint8Array(11))}.${ciphertext}`,
      `cte2.${b64(new Uint8Array(13))}.${ciphertext}`,
      `cte2.${iv}.${b64(new Uint8Array(15))}`,
      `cte2.${iv}.A`,
      `cte2.${iv}.${"A".repeat(22)}B`,
      `cte2.${iv}.${"A".repeat(8192)}`,
      `cte2.${iv}.${ciphertext.slice(0, -1)}!`,
    ];
    const imports = vi.spyOn(crypto.subtle, "importKey");
    const derive = vi.spyOn(crypto.subtle, "deriveKey");
    try {
      for (const value of malformed)
        expect(await decryptExternalCtaToken(value as string, secret, previous, { audience, now })).toBeNull();
      expect(imports).not.toHaveBeenCalled();
      expect(derive).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });
});
