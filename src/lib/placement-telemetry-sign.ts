/**
 * placement-telemetry-sign.ts —— 纯 WebCrypto HMAC-SHA256 遥测签名与校验（零 zod / 零 D1 依赖）。
 *
 * 供 Worker A 点击热路径（landing-telemetry-hook）与 /t/e 写入路径（placement-telemetry）共用唯一实现，
 * 避免点击热路径打包拉入 zod 或 D1 依赖。
 */

async function computeHmacHex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** 对 clickId + campaignId + siteId（可选 exp 过期时间戳）生成 HMAC-SHA256 签名。 */
export async function signTelemetryClickId(
  secret: string,
  clickId: string,
  campaignId: string,
  siteId: string,
  exp?: number,
): Promise<string> {
  const payload =
    exp !== undefined ? `${clickId}:${campaignId}:${siteId}:${exp}` : `${clickId}:${campaignId}:${siteId}`;
  return computeHmacHex(secret, payload);
}

/** 常量时间校验遥测事件签名与可选 exp 防重放有效期。 */
export async function verifyTelemetryClickId(
  secret: string,
  clickId: string,
  campaignId: string,
  siteId: string,
  signature: string,
  exp?: number,
  nowMs = Date.now(),
): Promise<boolean> {
  if (!secret || !signature) return false;
  if (exp !== undefined && exp < nowMs) return false;
  const expected = await signTelemetryClickId(secret, clickId, campaignId, siteId, exp);
  return timingSafeEqual(expected, signature.toLowerCase());
}
