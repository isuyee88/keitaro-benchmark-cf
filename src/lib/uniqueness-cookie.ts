// uniqueness-cookie.ts —— HMAC-SHA256 签名的 Cookie-first 唯一性判重 + 最近访问历史（v2）。
//
// v2（2026-12-09，用户方案落地）：
// - 判重捷径：回头客携带本域合法签名 `uc` Cookie 且命中当前 Campaign(+Offer)/flows 时，
//   边缘 0ms 判定 repeat，免去 UNIQUE_DO / GLOBAL_UNIQUE_DO 的跨节点 RPC；无 Cookie/新访客兜底 DO(ip+ua)。
// - 最近访问历史：`c`(campaign)、`o`(offer) 各保留最近 N(=3) 个槽，边进边出（按过期时间顶掉最旧），
//   每槽 { t: 最近访问秒, x: 过期秒 }。t 每次访问滑动更新（供“最近访问过 campaign/offer”过滤规则），
//   x 保持固定窗口不续期（判重语义与 v1 一致）。`f`(flow) 保留 v1 过期时间表。
//
// 编码：`uc=v2.<base64url(json).><base64url(hmac)>`；仍兼容读取 v1（`v1.`），行文体积 ≤8192B。

export const UNIQUENESS_COOKIE_NAME = "uc";
const DOMAIN_SEP = "uniqueness-cookie:v1:";
const MAX_COOKIE_HEADER_LENGTH = 8192;
/** campaign / offer 各保留的最近访问槽数（用户方案：最近 3 个，边进边出）。 */
export const TOP_SLOTS = 3;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface VisitSlot {
  /** 最近访问时刻（unix 秒），写时滑动更新；供“最近访问过”过滤规则。 */
  t: number;
  /** 过期时刻（unix 秒），固定窗口不续期；判重与淘汰依据。 */
  x: number;
}

export interface UniquenessCookieState {
  c: Record<string, VisitSlot>;
  o: Record<string, VisitSlot>;
  f: Record<string, number>;
}

const emptyState = (): UniquenessCookieState => ({ c: {}, o: {}, f: {} });

function b64urlEncode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function b64urlDecode(raw: string): Uint8Array | null {
  try {
    const padded = raw.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (raw.length % 4)) % 4);
    return Uint8Array.from(atob(padded), (ch) => ch.charCodeAt(0));
  } catch {
    return null;
  }
}

const MAX_CACHED_KEYS = 4;
const hmacKeyCache = new Map<string, Promise<CryptoKey>>();

function importHmacKey(secret: string): Promise<CryptoKey> {
  const cached = hmacKeyCache.get(secret);
  if (cached) return cached;
  const pending = crypto.subtle
    .importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"])
    .catch((err) => {
      hmacKeyCache.delete(secret);
      throw err;
    });
  if (hmacKeyCache.size >= MAX_CACHED_KEYS) {
    const oldest = hmacKeyCache.keys().next().value;
    if (oldest !== undefined) hmacKeyCache.delete(oldest);
  }
  hmacKeyCache.set(secret, pending);
  return pending;
}

/** 保持每个 map ≤cap 个有效槽：清过期后按 x 降序保留前 cap（新进顶掉最旧）。 */
function pruneVisits(map: unknown, nowSec: number, cap: number): Record<string, VisitSlot> {
  if (!map || typeof map !== "object" || Array.isArray(map)) return {};
  const valid = Object.entries(map as Record<string, unknown>)
    .filter(
      ([k, v]) =>
        typeof k === "string" &&
        k.length > 0 &&
        k.length <= 64 &&
        v != null &&
        typeof v === "object" &&
        !Array.isArray(v) &&
        typeof (v as VisitSlot).x === "number" &&
        Number.isFinite((v as VisitSlot).x) &&
        (v as VisitSlot).x > nowSec,
    )
    .map(([k, v]) => [k, v as VisitSlot] as const)
    .sort((a, b) => b[1].x - a[1].x)
    .slice(0, cap);
  return Object.fromEntries(valid) as Record<string, VisitSlot>;
}

/** v1 层的 flow 表：value=过期秒，仅按过期淘汰。 */
function pruneFlowMap(map: unknown, nowSec: number): Record<string, number> {
  if (!map || typeof map !== "object" || Array.isArray(map)) return {};
  const valid = Object.entries(map as Record<string, unknown>)
    .filter(
      ([k, v]) =>
        typeof k === "string" &&
        k.length > 0 &&
        k.length <= 64 &&
        typeof v === "number" &&
        Number.isFinite(v) &&
        v > nowSec,
    )
    .sort((a, b) => (b[1] as number) - (a[1] as number))
    .slice(0, 40);
  return Object.fromEntries(valid) as Record<string, number>;
}

function extractCookieValue(cookieHeader: string): string | null {
  if (!cookieHeader || cookieHeader.length > MAX_COOKIE_HEADER_LENGTH) return null;
  const parts = cookieHeader
    .split(";")
    .map((p) => p.trim())
    .filter((p) => p.startsWith(`${UNIQUENESS_COOKIE_NAME}=`));
  if (parts.length !== 1) return null;
  return parts[0].slice(UNIQUENESS_COOKIE_NAME.length + 1);
}

function normalizeState(raw: { c?: unknown; o?: unknown; f?: unknown }, nowSec: number): UniquenessCookieState {
  const cIn = (raw.c ?? {}) as Record<string, unknown>;
  const fIn = (raw.f ?? {}) as Record<string, unknown>;
  // v1 兼容：c/f 的 value 是 number（过期秒）→ 升为 {t:x, x}；v2：已是 {t,x} 对象。
  const c: Record<string, VisitSlot> = {};
  for (const [k, v] of Object.entries(cIn)) {
    if (v && typeof v === "object" && !Array.isArray(v) && typeof (v as VisitSlot).x === "number") {
      c[k] = v as VisitSlot;
    } else if (typeof v === "number" && Number.isFinite(v) && v > nowSec) {
      c[k] = { t: v, x: v };
    }
  }
  return {
    c: pruneVisits(c, nowSec, TOP_SLOTS),
    o: pruneVisits(raw.o, nowSec, TOP_SLOTS),
    f: pruneFlowMap(fIn, nowSec),
  };
}

/** 验签并解析请求中的 `uc` Cookie（支持 v1/v2）；篡改、签名不匹配或无密钥时安全降级为空状态（回退 DO）。 */
export async function readUniquenessCookie(
  cookieHeader: string,
  currentSecret: string,
  previousSecret = "",
  nowMs = Date.now(),
): Promise<{ valid: boolean; state: UniquenessCookieState }> {
  const token = extractCookieValue(cookieHeader);
  if (!token || !currentSecret) return { valid: false, state: emptyState() };
  const match = /^v([12])\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(token);
  if (!match) return { valid: false, state: emptyState() };

  const [, _version, payloadB64, sigB64] = match;
  const sig = b64urlDecode(sigB64);
  const payloadBytes = b64urlDecode(payloadB64);
  if (!sig || !payloadBytes) return { valid: false, state: emptyState() };

  let verified = false;
  for (const secret of [currentSecret, previousSecret]) {
    if (!secret) continue;
    try {
      if (
        await crypto.subtle.verify(
          "HMAC",
          await importHmacKey(secret),
          sig,
          encoder.encode(`${DOMAIN_SEP}${payloadB64}`),
        )
      ) {
        verified = true;
        break;
      }
    } catch {
      /* ignore key errors */
    }
  }
  if (!verified) return { valid: false, state: emptyState() };

  try {
    const parsed = JSON.parse(decoder.decode(payloadBytes)) as { c?: unknown; o?: unknown; f?: unknown };
    const nowSec = Math.floor(nowMs / 1000);
    return { valid: true, state: normalizeState(parsed, nowSec) };
  } catch {
    return { valid: false, state: emptyState() };
  }
}

/** 判定当前 Campaign（与可选 Offer）及所有候选 active flows 是否均在有效 `uc` Cookie 窗口内命中。 */
export function evaluateUniquenessCookie(
  state: UniquenessCookieState,
  campaignId: string,
  activeFlowIds: readonly string[],
  offerId?: string,
  nowMs = Date.now(),
): { hitAll: boolean; campaignSeen: boolean; offerSeen: boolean | undefined; perFlow: Record<string, boolean> } {
  const nowSec = Math.floor(nowMs / 1000);
  const cSlot = state.c[campaignId];
  const campaignSeen = cSlot != null && cSlot.x > nowSec;
  const offerSeen = offerId
    ? (() => {
        const o = state.o[offerId];
        return o != null && o.x > nowSec;
      })()
    : undefined;
  const perFlow: Record<string, boolean> = {};
  let allFlowsSeen = true;
  for (const flowId of activeFlowIds) {
    const seen = (state.f[flowId] ?? 0) > nowSec;
    perFlow[flowId] = !seen; // true = unique (未见过), false = repeat (已见过)
    if (!seen) allFlowsSeen = false;
  }
  return {
    hitAll: campaignSeen && offerSeen !== false && allFlowsSeen,
    campaignSeen,
    offerSeen,
    perFlow,
  };
}

/** 记录最近访问：槽内 t 滑动更新到本次访问，x 保持固定窗口不续期（v1 判重语义不变）；新槽写入 nowSec+ttl。 */
export function mergeUniquenessState(
  prev: UniquenessCookieState,
  campaignId: string,
  flowId: string | undefined | null,
  ttlSeconds: number,
  nowMs = Date.now(),
  offerId?: string,
): UniquenessCookieState {
  const nowSec = Math.floor(nowMs / 1000);
  const ttl = Math.max(1, Math.floor(ttlSeconds));
  const c = pruneVisits(prev.c, nowSec, TOP_SLOTS);
  const o = pruneVisits(prev.o, nowSec, TOP_SLOTS);
  const f = pruneFlowMap(prev.f, nowSec);
  const existing = c[campaignId];
  c[campaignId] = existing ? { t: nowSec, x: existing.x } : { t: nowSec, x: nowSec + ttl };
  if (offerId) {
    const existingOffer = o[offerId];
    o[offerId] = existingOffer ? { t: nowSec, x: existingOffer.x } : { t: nowSec, x: nowSec + ttl };
  }
  if (flowId && !(f[flowId] > nowSec)) {
    f[flowId] = nowSec + ttl;
  }
  return { c: pruneVisits(c, nowSec, TOP_SLOTS), o: pruneVisits(o, nowSec, TOP_SLOTS), f };
}

export async function signUniquenessCookieHeader(
  state: UniquenessCookieState,
  secret: string,
  maxAgeSeconds = 31_536_000,
): Promise<string | null> {
  if (!secret) return null;
  const payloadB64 = b64urlEncode(encoder.encode(JSON.stringify(state)));
  const sig = new Uint8Array(
    await crypto.subtle.sign("HMAC", await importHmacKey(secret), encoder.encode(`${DOMAIN_SEP}${payloadB64}`)),
  );
  const token = `v2.${payloadB64}.${b64urlEncode(sig)}`;
  return `${UNIQUENESS_COOKIE_NAME}=${token}; Max-Age=${Math.max(1, Math.floor(maxAgeSeconds))}; Path=/; HttpOnly; SameSite=Lax`;
}
