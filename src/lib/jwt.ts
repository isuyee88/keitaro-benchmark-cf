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
  /** #70：账号角色与对象权限；缺省视为旧单管理员（向后兼容）。 */
  role?: "member" | "administrator";
  permissions?: Record<string, string[]>;
  /** #666 A3：会话吊销版本。登录时取自 users.token_version；requireAdmin 比对 DB 当前值，不等即 401。 */
  token_version?: number;
}

export const JWT_TTL_SECONDS = 12 * 3600;

export async function signJwt(
  sub: string,
  secret: string,
  nowMs = Date.now(),
  extra?: {
    role?: AdminClaims["role"];
    permissions?: Record<string, string[]>;
    tokenVersion?: number;
  },
): Promise<{ token: string; expiresIn: number }> {
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + JWT_TTL_SECONDS;
  const head = b64urlJson({ alg: "HS256", typ: "JWT" });
  const body = b64urlJson({
    sub,
    iat,
    exp,
    ...(extra?.role ? { role: extra.role } : {}),
    ...(extra?.permissions ? { permissions: extra.permissions } : {}),
    ...(extra?.tokenVersion !== undefined ? { token_version: extra.tokenVersion } : {}),
  });
  const data = `${head}.${body}`;
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret), enc.encode(data)));
  return { token: `${data}.${b64url(sig)}`, expiresIn: JWT_TTL_SECONDS };
}

/** 解码 JSON 段（无效结构 → null）。 */
function decodeJsonPart<T>(part: string): T | null {
  try {
    return JSON.parse(new TextDecoder().decode(b64urlDecode(part))) as T;
  } catch {
    return null;
  }
}

function hmacHeaderOk(header: { alg?: string } | null): boolean {
  return header?.alg === "HS256";
}

/** 常量时间验签（异常视为失败）。 */
async function verifySignature(secret: string, head: string, body: string, sig: string): Promise<boolean> {
  try {
    return await crypto.subtle.verify("HMAC", await key(secret), b64urlDecode(sig), enc.encode(`${head}.${body}`));
  } catch {
    return false;
  }
}

function claimsShapeOk(claims: unknown): claims is AdminClaims {
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) return false;
  const c = claims as Partial<AdminClaims>;
  return (
    typeof c.sub === "string" &&
    typeof c.exp === "number" &&
    Number.isFinite(c.exp) &&
    typeof c.iat === "number" &&
    Number.isFinite(c.iat)
  );
}

/** #70/#666 可选字段合法性；缺省 = 旧单管理员/无吊销要求（向后兼容）。 */
function claimsOptionalFieldsOk(claims: AdminClaims): boolean {
  if (claims.role !== undefined && claims.role !== "member" && claims.role !== "administrator") return false;
  if (
    claims.permissions !== undefined &&
    (!claims.permissions || typeof claims.permissions !== "object" || Array.isArray(claims.permissions))
  )
    return false;
  if (
    claims.token_version !== undefined &&
    (typeof claims.token_version !== "number" || !Number.isInteger(claims.token_version) || claims.token_version < 0)
  )
    return false;
  return true;
}

/** 验签 + 过期校验；任何异常/结构不符 → null（调用方统一 401）。 */
export async function verifyJwt(token: string, secret: string, nowMs = Date.now()): Promise<AdminClaims | null> {
  if (typeof token !== "string" || !secret) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) return null;
  const [head, body, sig] = parts;
  const header = decodeJsonPart<{ alg?: string } | null>(head);
  if (!hmacHeaderOk(header)) return null;
  if (!(await verifySignature(secret, head, body, sig))) return null;

  const claims = decodeJsonPart<AdminClaims | null>(body);
  if (!claimsShapeOk(claims)) return null;
  if (claims.exp * 1000 <= nowMs) return null;
  if (!claimsOptionalFieldsOk(claims)) return null;
  return claims;
}
