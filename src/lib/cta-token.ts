import { z } from "zod";

export const CTA_TOKEN_MAX_LENGTH = 8192;
export const CTA_TOKEN_MAX_TTL_SECONDS = 86400;
const CLOCK_SKEW_SECONDS = 300;
const DOMAIN = "track:cta:v1\n";
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
const internalId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const sourceId = z
  .string()
  .max(128)
  .refine((value) => value === "" || internalId.safeParse(value).success);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const timestamp = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const macroNames = [
  "source",
  "keyword",
  "cost",
  "currency",
  "external_id",
  "creative_id",
  "ad_campaign_id",
  ...Array.from({ length: 30 }, (_, i) => `sub_id_${i + 1}`),
] as [string, ...string[]];
const macroNameSet = new Set(macroNames);
// Check original own keys before Zod builds a new record; special prototype
// keys must be rejected, rather than silently discarded during normalization.
const macroInput = z.custom<Partial<Record<string, string>>>(
  (value) =>
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).every((name) => macroNameSet.has(name)),
);

function validOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.origin === value &&
      !url.username &&
      !url.password &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
    );
  } catch {
    return false;
  }
}

const payloadSchema = z
  .strictObject({
    v: z.literal(1),
    purpose: z.literal("landing-cta"),
    aud: z.string().max(2048).refine(validOrigin),
    campaignId: internalId,
    flowId: internalId,
    schemaRevision: internalId,
    flowVersionId: hash,
    landingId: internalId,
    landingVersionId: hash,
    rootClickId: internalId,
    nonce: z.uuid(),
    stage: z.enum(["before_click", "after_click"]),
    chosenOfferId: internalId.optional(),
    sourceId,
    macros: macroInput.pipe(z.partialRecord(z.enum(macroNames), z.string().max(512))).refine((values) => {
      if (encoder.encode(JSON.stringify(values)).length > 4096) return false;
      const cost = values.cost;
      return (
        cost === undefined ||
        (/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(cost) && Number.isFinite(Number(cost)) && Number(cost) >= 0)
      );
    }),
    privacy: z.boolean(),
    collectClicks: z.boolean(),
    issuedAt: timestamp,
    expiresAt: timestamp,
  })
  .refine((p) => p.expiresAt > p.issuedAt && p.expiresAt - p.issuedAt <= CTA_TOKEN_MAX_TTL_SECONDS)
  .refine((p) => (p.stage === "before_click" ? p.chosenOfferId !== undefined : p.chosenOfferId === undefined));

/** The nonce identifies a Landing capability; it is not a replay ledger. */
export type CtaTokenPayload = z.infer<typeof payloadSchema>;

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

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) throw new Error("Invalid CTA");
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  if (toBase64(bytes) !== value) throw new Error("Invalid CTA");
  return bytes;
}

function validSecret(secret: string): boolean {
  return typeof secret === "string" && secret.trim().length >= 32 && secret.length <= 4096;
}

async function key(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

/** Sign validated references, never destination URLs, request IPs or User-Agents. */
export async function signCtaToken(payload: CtaTokenPayload, secret: string): Promise<string> {
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success || !validSecret(secret)) throw new Error("Invalid CTA");
  const body = toBase64(encoder.encode(canonical(parsed.data)));
  const signature = new Uint8Array(
    await crypto.subtle.sign("HMAC", await key(secret, "sign"), encoder.encode(DOMAIN + body)),
  );
  const token = `cta1.${body}.${toBase64(signature)}`;
  if (token.length > CTA_TOKEN_MAX_LENGTH) throw new Error("Invalid CTA");
  return token;
}

/** All malformed, unauthenticated, wrong-audience and expired tokens return null. */
export async function verifyCtaToken(
  token: string,
  current: string,
  previous: string,
  options: { audience: string; now?: number },
): Promise<CtaTokenPayload | null> {
  if (typeof token !== "string" || token.length > CTA_TOKEN_MAX_LENGTH) return null;
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(now) || now < 0 || !validOrigin(options.audience)) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "cta1") return null;
  try {
    const body = fromBase64(parts[1]);
    const signature = fromBase64(parts[2]);
    if (signature.length !== 32) return null;
    let authenticated = false;
    for (const secret of [current, previous]) {
      if (!validSecret(secret)) continue;
      // WebCrypto performs the MAC comparison; raw signature bytes are never compared in JS.
      if (
        await crypto.subtle.verify("HMAC", await key(secret, "verify"), signature, encoder.encode(DOMAIN + parts[1]))
      ) {
        authenticated = true;
        break;
      }
    }
    if (!authenticated) return null;
    const json = decoder.decode(body);
    const parsed = payloadSchema.safeParse(JSON.parse(json));
    if (!parsed.success) return null;
    const payload = parsed.data;
    if (
      canonical(payload) !== json ||
      payload.aud !== options.audience ||
      payload.expiresAt <= now ||
      payload.issuedAt > now + CLOCK_SKEW_SECONDS
    )
      return null;
    return payload;
  } catch {
    return null;
  }
}
