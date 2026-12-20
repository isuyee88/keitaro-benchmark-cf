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
const INTERNAL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const HASH_RE = /^[a-f0-9]{64}$/;
const UUID_RE =
  /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;
const COST_RE = /^(?:\d+(?:\.\d+)?|\.\d+)$/;
const macroNames = [
  "source",
  "keyword",
  "cost",
  "currency",
  "external_id",
  "creative_id",
  "ad_campaign_id",
  ...Array.from({ length: SUB_ID_COUNT }, (_, i) => `sub_id_${i + 1}`),
] as const;
const macroNameSet = new Set<string>(macroNames);

interface CtaPayloadBase {
  purpose: "landing-cta";
  aud: string;
  campaignId: string;
  flowId: string;
  schemaRevision: string;
  flowVersionId: string;
  landingId: string;
  landingVersionId: string;
  rootClickId: string;
  nonce: string;
  stage: "before_click" | "after_click";
  chosenOfferId?: string;
  sourceId: string;
  macros: Partial<Record<string, string>>;
  privacy: boolean;
  collectClicks: boolean;
  issuedAt: number;
  expiresAt: number;
}

/** The nonce identifies a Landing capability; it is not a replay ledger. */
export interface CtaTokenPayload extends CtaPayloadBase {
  v: 1;
}
/** Delivery v2 binds the allocation mode as well as its immutable configuration. */
export interface CtaDeliveryTokenPayload extends CtaPayloadBase {
  v: 2;
  mode: "paired" | "independent";
}

const BASE_KEYS = [
  "purpose",
  "aud",
  "campaignId",
  "flowId",
  "schemaRevision",
  "flowVersionId",
  "landingId",
  "landingVersionId",
  "rootClickId",
  "nonce",
  "stage",
  "chosenOfferId",
  "sourceId",
  "macros",
  "privacy",
  "collectClicks",
  "issuedAt",
  "expiresAt",
];
const V1_KEYS = new Set(["v", ...BASE_KEYS]);
const V2_KEYS = new Set(["v", "mode", ...BASE_KEYS]);

const isInternalId = (v: unknown): v is string =>
  typeof v === "string" && v.length >= 1 && v.length <= 128 && INTERNAL_ID_RE.test(v);
const isHash = (v: unknown): v is string => typeof v === "string" && HASH_RE.test(v);
const isTimestamp = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER;
const isValidAud = (v: unknown): v is string => typeof v === "string" && v.length <= 2048 && validOrigin(v);
const isValidSourceId = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 128 && (v === "" || isInternalId(v));
const isValidStage = (stage: unknown, offerId: unknown): stage is "before_click" | "after_click" =>
  (stage === "before_click" || stage === "after_click") &&
  (offerId === undefined || isInternalId(offerId)) &&
  (stage === "before_click") === (offerId !== undefined);
const isValidTiming = (issuedAt: unknown, expiresAt: unknown): boolean =>
  isTimestamp(issuedAt) &&
  isTimestamp(expiresAt) &&
  expiresAt > issuedAt &&
  expiresAt - issuedAt <= CTA_TOKEN_MAX_TTL_SECONDS;
const isValidCoreIds = (o: Record<string, unknown>): boolean =>
  [o.campaignId, o.flowId, o.schemaRevision, o.landingId, o.rootClickId].every(isInternalId) &&
  isHash(o.flowVersionId) &&
  isHash(o.landingVersionId) &&
  typeof o.nonce === "string" &&
  UUID_RE.test(o.nonce);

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

function parseMacros(raw: unknown): Partial<Record<string, string>> | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Partial<Record<string, string>> = {};
  for (const [name, val] of Object.entries(raw as Record<string, unknown>)) {
    if (isRemovedSubIdKey(name)) continue;
    if (!macroNameSet.has(name)) return null;
    if (val === undefined) continue;
    if (typeof val !== "string" || val.length > 512) return null;
    out[name] = val;
  }
  if (encoder.encode(JSON.stringify(out)).length > 4096) return null;
  const cost = out.cost;
  if (cost !== undefined && (!COST_RE.test(cost) || !Number.isFinite(Number(cost)) || Number(cost) < 0)) return null;
  return out;
}

function parsePayloadBase(obj: Record<string, unknown>): CtaPayloadBase | null {
  const { aud, stage, chosenOfferId, sourceId, issuedAt, expiresAt, privacy, collectClicks } = obj;
  if (obj.purpose !== "landing-cta" || !isValidAud(aud) || !isValidStage(stage, chosenOfferId)) return null;
  if (!isValidSourceId(sourceId) || typeof privacy !== "boolean" || typeof collectClicks !== "boolean") return null;
  if (!isValidTiming(issuedAt, expiresAt) || !isValidCoreIds(obj)) return null;
  const macros = parseMacros(obj.macros);
  if (!macros) return null;
  const base: CtaPayloadBase = {
    purpose: "landing-cta",
    aud,
    campaignId: obj.campaignId as string,
    flowId: obj.flowId as string,
    schemaRevision: obj.schemaRevision as string,
    flowVersionId: obj.flowVersionId as string,
    landingId: obj.landingId as string,
    landingVersionId: obj.landingVersionId as string,
    rootClickId: obj.rootClickId as string,
    nonce: obj.nonce as string,
    stage,
    sourceId,
    macros,
    privacy,
    collectClicks,
    issuedAt: issuedAt as number,
    expiresAt: expiresAt as number,
  };
  if (chosenOfferId !== undefined) base.chosenOfferId = chosenOfferId as string;
  return base;
}

function parseV1Payload(raw: unknown): CtaTokenPayload | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.v !== 1 || !Object.keys(obj).every((k) => V1_KEYS.has(k))) return null;
  const base = parsePayloadBase(obj);
  return base ? { v: 1, ...base } : null;
}

function parseV2Payload(raw: unknown): CtaDeliveryTokenPayload | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.v !== 2 || (obj.mode !== "paired" && obj.mode !== "independent")) return null;
  if (!Object.keys(obj).every((k) => V2_KEYS.has(k))) return null;
  const base = parsePayloadBase(obj);
  return base ? { v: 2, mode: obj.mode, ...base } : null;
}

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
  parse: (raw: unknown) => T | null,
  version: 1 | 2,
): Promise<string> {
  const parsed = parse(payload);
  if (!parsed || !validSecret(secret)) throw new Error("Invalid CTA");
  const body = toBase64(encoder.encode(canonical(parsed)));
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
  parse: (raw: unknown) => T | null,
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
    const payload = parse(raw);
    if (!payload) return null;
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
  return signPayload(payload, secret, parseV1Payload, 1);
}

/** All malformed, unauthenticated, wrong-audience and expired v1 tokens return null. */
export async function verifyCtaToken(
  token: string,
  current: string,
  previous: string,
  options: { audience: string; now?: number },
): Promise<CtaTokenPayload | null> {
  return verifyPayload(token, current, previous, options, parseV1Payload, 1);
}

/** Sign delivery v2 references; this does not authorize an arbitrary destination URL. */
export async function signCtaDeliveryToken(payload: CtaDeliveryTokenPayload, secret: string): Promise<string> {
  return signPayload(payload, secret, parseV2Payload, 2);
}

/** Delivery capabilities never fall back to the v1 schema or signing domain. */
export async function verifyCtaDeliveryToken(
  token: string,
  current: string,
  previous: string,
  options: { audience: string; now?: number },
): Promise<CtaDeliveryTokenPayload | null> {
  return verifyPayload(token, current, previous, options, parseV2Payload, 2);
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
  const parsed = parseV2Payload(payload);
  if (!parsed || !validSecret(secret)) throw new Error("Invalid CTA");
  const plaintext = encoder.encode(canonical(parsed));
  // cte2 + separators + 16 base64url IV characters; ciphertext includes the 16-byte GCM tag.
  if (22 + Math.ceil(((plaintext.length + 16) * 4) / 3) > CTA_TOKEN_MAX_LENGTH) throw new Error("Invalid CTA");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        tagLength: 128,
        additionalData: encoder.encode(externalAudienceDomain + parsed.aud),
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
    const payload = parseV2Payload(JSON.parse(json));
    if (!payload) return null;
    // 密文必须按规范 canonical 序列化（防 JSON 顺序/空白/重复键绕过）。
    if (canonical(payload) !== json || !claimsValidInTime(payload, options.audience, now)) return null;
    return payload;
  } catch {
    return null;
  }
}
