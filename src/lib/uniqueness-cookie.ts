// uniqueness-cookie.ts —— HMAC-SHA256 签名的 Cookie-first 唯一性判重辅助：
// 回头客携带本域合法签名 `uc` Cookie 且未开启 Bind visitors 时，Worker 在边缘 0ms 判定 repeat，
// 免去 UNIQUE_DO / GLOBAL_UNIQUE_DO 的跨节点 RPC 往返与冷分片延迟；
// 无 Cookie / 新访客 / 隐私拦截场景继续由 UNIQUE_DO (ip+ua) 兜底判重并签发 `uc` Cookie。

export const UNIQUENESS_COOKIE_NAME = "uc";
const DOMAIN_SEP = "uniqueness-cookie:v1:";
const MAX_COOKIE_ENTRIES = 40;
const MAX_COOKIE_HEADER_LENGTH = 8192;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface UniquenessCookieState {
  c: Record<string, number>;
  f: Record<string, number>;
}

const emptyState = (): UniquenessCookieState => ({ c: {}, f: {} });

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

function pruneMap(map: unknown, nowSec: number): Record<string, number> {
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
    .slice(0, MAX_COOKIE_ENTRIES);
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

/** 验签并解析请求中的 `uc` Cookie；篡改、签名不匹配或无密钥时安全降级为空状态（回退 DO）。 */
export async function readUniquenessCookie(
  cookieHeader: string,
  currentSecret: string,
  previousSecret = "",
  nowMs = Date.now(),
): Promise<{ valid: boolean; state: UniquenessCookieState }> {
  const token = extractCookieValue(cookieHeader);
  if (!token || !currentSecret) return { valid: false, state: emptyState() };
  const match = /^v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(token);
  if (!match) return { valid: false, state: emptyState() };

  const [, payloadB64, sigB64] = match;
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
    const parsed = JSON.parse(decoder.decode(payloadBytes)) as { c?: unknown; f?: unknown };
    const nowSec = Math.floor(nowMs / 1000);
    return {
      valid: true,
      state: {
        c: pruneMap(parsed.c, nowSec),
        f: pruneMap(parsed.f, nowSec),
      },
    };
  } catch {
    return { valid: false, state: emptyState() };
  }
}

/** 判定当前 Campaign 与所有候选 active flows 是否全部在有效 `uc` Cookie 窗口内命中。 */
export function evaluateUniquenessCookie(
  state: UniquenessCookieState,
  campaignId: string,
  activeFlowIds: readonly string[],
  nowMs = Date.now(),
): { hitAll: boolean; campaignSeen: boolean; perFlow: Record<string, boolean> } {
  const nowSec = Math.floor(nowMs / 1000);
  const campaignSeen = (state.c[campaignId] ?? 0) > nowSec;
  const perFlow: Record<string, boolean> = {};
  let allFlowsSeen = true;
  for (const flowId of activeFlowIds) {
    const seen = (state.f[flowId] ?? 0) > nowSec;
    perFlow[flowId] = !seen; // true = unique (未见过), false = repeat (已见过)
    if (!seen) allFlowsSeen = false;
  }
  return {
    hitAll: campaignSeen && allFlowsSeen,
    campaignSeen,
    perFlow,
  };
}

/** 固定窗口合入：已存在未过期则保留原过期时间，不滑动续期；否则写入 nowSec + ttlSeconds。 */
export function mergeUniquenessState(
  prev: UniquenessCookieState,
  campaignId: string,
  flowId: string | undefined | null,
  ttlSeconds: number,
  nowMs = Date.now(),
): UniquenessCookieState {
  const nowSec = Math.floor(nowMs / 1000);
  const ttl = Math.max(1, Math.floor(ttlSeconds));
  const c = pruneMap(prev.c, nowSec);
  const f = pruneMap(prev.f, nowSec);
  if (campaignId && !(c[campaignId] > nowSec)) {
    c[campaignId] = nowSec + ttl;
  }
  if (flowId && !(f[flowId] > nowSec)) {
    f[flowId] = nowSec + ttl;
  }
  return { c: pruneMap(c, nowSec), f: pruneMap(f, nowSec) };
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
  const token = `v1.${payloadB64}.${b64urlEncode(sig)}`;
  return `${UNIQUENESS_COOKIE_NAME}=${token}; Max-Age=${Math.max(1, Math.floor(maxAgeSeconds))}; Path=/; HttpOnly; SameSite=Lax`;
}
