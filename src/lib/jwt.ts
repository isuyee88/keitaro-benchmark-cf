// jwt.ts —— HS256 JWT（WebCrypto，无第三方依赖）。
// 只签管理侧会话令牌：claims = sub/iat/exp；不承载权限矩阵（单管理员）。
// 安全约束：算法固定 HS256（不接受 alg=none/其它）；签名校验走 crypto.subtle.verify（常量时间）。

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function b64urlJson(value: unknown): string {
  return b64url(enc.encode(JSON.stringify(value)));
}

function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replaceAll("-", "+").replaceAll("_", "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function key(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

export interface AdminClaims {
  sub: string;
  iat: number;
  exp: number;
}

export const JWT_TTL_SECONDS = 12 * 3600;

export async function signJwt(
  sub: string,
  secret: string,
  nowMs = Date.now(),
): Promise<{ token: string; expiresIn: number }> {
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + JWT_TTL_SECONDS;
  const head = b64urlJson({ alg: "HS256", typ: "JWT" });
  const body = b64urlJson({ sub, iat, exp });
  const data = `${head}.${body}`;
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret), enc.encode(data)));
  return { token: `${data}.${b64url(sig)}`, expiresIn: JWT_TTL_SECONDS };
}

/** 验签 + 过期校验；任何异常/结构不符 → null（调用方统一 401）。 */
export async function verifyJwt(token: string, secret: string, nowMs = Date.now()): Promise<AdminClaims | null> {
  if (typeof token !== "string" || !secret) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [head, body, sig] = parts;
  if (parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) return null;
  try {
    const header = JSON.parse(new TextDecoder().decode(b64urlDecode(head))) as { alg?: string; typ?: string } | null;
    if (header?.alg !== "HS256") return null;
    const ok = await crypto.subtle.verify("HMAC", await key(secret), b64urlDecode(sig), enc.encode(`${head}.${body}`));
    if (!ok) return null;

    const claims = JSON.parse(new TextDecoder().decode(b64urlDecode(body))) as AdminClaims | null;
    if (!claims || typeof claims.sub !== "string" || typeof claims.exp !== "number" || typeof claims.iat !== "number")
      return null;
    if (Array.isArray(claims) || !Number.isFinite(claims.exp) || !Number.isFinite(claims.iat)) return null;
    if (claims.exp * 1000 <= nowMs) return null;
    return claims;
  } catch {
    return null;
  }
}
