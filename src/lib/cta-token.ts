import { z } from "zod";
import { SUB_ID_COUNT, isRemovedSubIdKey } from "../../shared/inbound-parameters";

export const CTA_TOKEN_MAX_LENGTH = 8192;
export const CTA_TOKEN_MAX_TTL_SECONDS = 86400;
const CLOCK_SKEW_SECONDS = 300;
const DOMAINS = { 1: "track:cta:v1\n", 2: "track:cta:v2\n" } as const;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
const externalDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const externalKeySalt = "track:external-landing-cta:key:v2";
const externalKeyInfo = "track:external-landing-cta:aes-256-gcm:v2";
const externalAudienceDomain = "track:external-landing-cta:v2\n";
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
  ...Array.from({ length: SUB_ID_COUNT }, (_, i) => `sub_id_${i + 1}`),
] as [string, ...string[]];
const macroNameSet = new Set(macroNames);
// Check original own keys before Zod builds a new record; special prototype
// keys must be rejected, rather than silently discarded during normalization.
// Tokens issued before the 10-slot cap may still carry sub_id_11..30: accept and drop them.
const macroInput = z
  .custom<Partial<Record<string, string>>>(
    (value) =>
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).every((name) => macroNameSet.has(name) || isRemovedSubIdKey(name)),
  )
  .transform((value) => Object.fromEntries(Object.entries(value).filter(([name]) => !isRemovedSubIdKey(name))));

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

const payloadFields = {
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
};
const validLifetime = (p: { issuedAt: number; expiresAt: number }) =>
  p.expiresAt > p.issuedAt && p.expiresAt - p.issuedAt <= CTA_TOKEN_MAX_TTL_SECONDS;
const validSelection = (p: { stage: "before_click" | "after_click"; chosenOfferId?: string }) =>
  p.stage === "before_click" ? p.chosenOfferId !== undefined : p.chosenOfferId === undefined;
const payloadSchema = z
  .strictObject({ v: z.literal(1), ...payloadFields })
  .refine(validLifetime)
  .refine(validSelection);
const deliveryPayloadSchema = z
  .strictObject({ v: z.literal(2), mode: z.enum(["paired", "independent"]), ...payloadFields })
  .refine(validLifetime)
  .refine(validSelection);

/** The nonce identifies a Landing capability; it is not a replay ledger. */
export type CtaTokenPayload = z.infer<typeof payloadSchema>;
/** Delivery v2 binds the allocation mode as well as its immutable configuration. */
export type CtaDeliveryTokenPayload = z.infer<typeof deliveryPayloadSchema>;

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

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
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

function withoutRemovedSubIdMacros(raw: unknown): unknown {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const { macros } = raw as { macros?: unknown };
  if (macros === null || typeof macros !== "object" || Array.isArray(macros)) return raw;
  return {
    ...raw,
    macros: Object.fromEntries(Object.entries(macros).filter(([name]) => !isRemovedSubIdKey(name))),
  };
}

async function signPayload<T extends CtaTokenPayload | CtaDeliveryTokenPayload>(
  payload: T,
  secret: string,
  schema: z.ZodType<T>,
  version: 1 | 2,
): Promise<string> {
  const parsed = schema.safeParse(payload);
  if (!parsed.success || !validSecret(secret)) throw new Error("Invalid CTA");
  const body = toBase64(encoder.encode(canonical(parsed.data)));
  const signature = new Uint8Array(
    await crypto.subtle.sign("HMAC", await key(secret, "sign"), encoder.encode(DOMAINS[version] + body)),
  );
  const token = `cta${version}.${body}.${toBase64(signature)}`;
  if (token.length > CTA_TOKEN_MAX_LENGTH) throw new Error("Invalid CTA");
  return token;
}

/** 通用前置护栏：类型/长度、now 合法、源域名合法；通过返回秒级 now，否则 null。 */
function tokenPrelude(token: unknown, audience: string, nowOpt?: number): number | null {
  if (typeof token !== "string" || token.length > CTA_TOKEN_MAX_LENGTH) return null;
  const now = nowOpt ?? Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(now) || now < 0 || !validOrigin(audience)) return null;
  return now;
}

/** 双密钥 HMAC 轮换校验：任一密钥验签通过即真（不回退对比明文字节）。 */
async function hmacMatchesAny(
  current: string,
  previous: string,
  message: BufferSource,
  signature: BufferSource,
): Promise<boolean> {
  for (const secret of [current, previous]) {
    if (!validSecret(secret)) continue;
    // WebCrypto performs the MAC comparison; raw signature bytes are never compared in JS.
    if (await crypto.subtle.verify("HMAC", await key(secret, "verify"), signature, message)) return true;
  }
  return false;
}

/** 受众与时间窗校验：aud 精确匹配、未过期、issuedAt 不超时钟偏移。 */
function claimsValidInTime<T extends { aud: string; expiresAt: number; issuedAt: number }>(
  p: T,
  audience: string,
  now: number,
): boolean {
  return p.aud === audience && p.expiresAt > now && p.issuedAt <= now + CLOCK_SKEW_SECONDS;
}

/** 签名体 canonical 校验；唯一容忍差异是 10 槽上限前签发所携带的 sub_id_11..30 宏（TTL<=24h）。 */
function macroTolerantCanonical(payload: unknown, raw: unknown, json: string): boolean {
  return canonical(raw) === json && canonical(payload) === canonical(withoutRemovedSubIdMacros(raw));
}

/** 双密钥 AES-GCM 轮换解密；前一把密钥签发的在途能力也接受。 */
async function decryptAnySecret(
  current: string,
  previous: string,
  iv: BufferSource,
  ciphertext: BufferSource,
  audience: string,
): Promise<ArrayBuffer | undefined> {
  for (const secret of [current, previous]) {
    if (!validSecret(secret)) continue;
    try {
      return await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv,
          tagLength: 128,
          additionalData: encoder.encode(externalAudienceDomain + audience),
        },
        await externalKey(secret, "decrypt"),
        ciphertext,
      );
    } catch {
      // A valid in-flight capability may have been issued with the previous key.
    }
  }
  return undefined;
}

async function verifyPayload<T extends CtaTokenPayload | CtaDeliveryTokenPayload>(
  token: string,
  current: string,
  previous: string,
  options: { audience: string; now?: number },
  schema: z.ZodType<T>,
  version: 1 | 2,
): Promise<T | null> {
  const now = tokenPrelude(token, options.audience, options.now);
  if (now === null) return null;
  try {
    const parts = token.split(".");
    if (parts.length !== 3 || parts[0] !== `cta${version}`) return null;
    const body = fromBase64(parts[1]);
    const signature = fromBase64(parts[2]);
    if (signature.length !== 32) return null;
    if (!(await hmacMatchesAny(current, previous, encoder.encode(DOMAINS[version] + parts[1]), signature))) return null;
    const json = decoder.decode(body);
    const raw: unknown = JSON.parse(json);
    const parsed = schema.safeParse(raw);
    if (!parsed.success) return null;
    const payload = parsed.data;
    if (
      // Schema output must equal the signed body; the only tolerated difference is the removal
      // of sub_id_11..30 macros carried by tokens issued before the 10-slot cap (TTL <= 24h).
      !macroTolerantCanonical(payload, raw, json) ||
      !claimsValidInTime(payload, options.audience, now)
    )
      return null;
    return payload;
  } catch {
    return null;
  }
}

/** Sign validated v1 references with the original wire format and signing domain. */
export async function signCtaToken(payload: CtaTokenPayload, secret: string): Promise<string> {
  return signPayload(payload, secret, payloadSchema, 1);
}

/** All malformed, unauthenticated, wrong-audience and expired v1 tokens return null. */
export async function verifyCtaToken(
  token: string,
  current: string,
  previous: string,
  options: { audience: string; now?: number },
): Promise<CtaTokenPayload | null> {
  return verifyPayload(token, current, previous, options, payloadSchema, 1);
}

/** Sign delivery v2 references; this does not authorize an arbitrary destination URL. */
export async function signCtaDeliveryToken(payload: CtaDeliveryTokenPayload, secret: string): Promise<string> {
  return signPayload(payload, secret, deliveryPayloadSchema, 2);
}

/** Delivery capabilities never fall back to the v1 schema or signing domain. */
export async function verifyCtaDeliveryToken(
  token: string,
  current: string,
  previous: string,
  options: { audience: string; now?: number },
): Promise<CtaDeliveryTokenPayload | null> {
  return verifyPayload(token, current, previous, options, deliveryPayloadSchema, 2);
}

async function externalKey(secret: string, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode(externalKeySalt),
      info: encoder.encode(externalKeyInfo),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    [usage],
  );
}

/** Encrypt complete v2 context for an external Landing; its URL still carries a bearer capability. */
export async function encryptExternalCtaToken(payload: CtaDeliveryTokenPayload, secret: string): Promise<string> {
  const parsed = deliveryPayloadSchema.safeParse(payload);
  if (!parsed.success || !validSecret(secret)) throw new Error("Invalid CTA");
  const plaintext = encoder.encode(canonical(parsed.data));
  // cte2 + separators + 16 base64url IV characters; ciphertext includes the 16-byte GCM tag.
  if (22 + Math.ceil(((plaintext.length + 16) * 4) / 3) > CTA_TOKEN_MAX_LENGTH) throw new Error("Invalid CTA");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        tagLength: 128,
        additionalData: encoder.encode(externalAudienceDomain + parsed.data.aud),
      },
      await externalKey(secret, "encrypt"),
      plaintext,
    ),
  );
  return `cte2.${toBase64(iv)}.${toBase64(ciphertext)}`;
}

/** Decrypt external v2 only; authentication failures never fall back to a signed format. */
export async function decryptExternalCtaToken(
  token: string,
  current: string,
  previous: string,
  options: { audience: string; now?: number },
): Promise<CtaDeliveryTokenPayload | null> {
  const now = tokenPrelude(token, options.audience, options.now);
  if (now === null) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "cte2") return null;
  try {
    const iv = fromBase64(parts[1]);
    const ciphertext = fromBase64(parts[2]);
    if (iv.length !== 12 || ciphertext.length <= 16) return null;
    const plaintext = await decryptAnySecret(current, previous, iv, ciphertext, options.audience);
    if (!plaintext) return null;
    const json = externalDecoder.decode(plaintext);
    const parsed = deliveryPayloadSchema.safeParse(JSON.parse(json));
    if (!parsed.success) return null;
    const payload = parsed.data;
    // 密文必须按规范 canonical 序列化（防 JSON 顺序/空白/重复键绕过）。
    if (canonical(payload) !== json || !claimsValidInTime(payload, options.audience, now)) return null;
    return payload;
  } catch {
    return null;
  }
}
