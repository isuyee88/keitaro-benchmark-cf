// ct3 签名服务：HMAC-SHA256 → 128-bit trunc → base64url。
// token 只是「引用」（携 offerId/clickId 等），绝不携带目标 URL → 防开放重定向。
// 纯函数、无绑定依赖、可单测。
import type { Ct3TokenPayload } from "../types";

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 天
const SIGNATURE_LENGTH = 22; // 128-bit truncated HMAC encoded as unpadded base64url.

/** Only the separator changes; underscores inside either base64url component remain untouched. */
export function underscoreCt3Token(token: string): string {
  return token[SIGNATURE_LENGTH] === "."
    ? `${token.slice(0, SIGNATURE_LENGTH)}_${token.slice(SIGNATURE_LENGTH + 1)}`
    : token;
}

function b64urlFromBytes(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function bytesFromB64url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// 恒定时间比较：先使得两串等长再逐字节比较，全算完才给结果（防时序侧信道）。
// 禁止对签名字节用 `===`。
function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    // 不等长也仍要消耗与最长者相当的访问，避免提前返回泄露长度差志（签名场景长度已知，此处防御性处理）
    let acc = 0;
    const longer = a.length > b.length ? a : b;
    for (let i = 0; i < longer.length; i++) acc |= (a[i % a.length] ?? 0) ^ (b[i % b.length] ?? 0);
    return acc === 0;
  }
  let acc = 0;
  for (let i = 0; i < a.length; i++) acc |= a[i] ^ b[i];
  return acc === 0;
}

const enc = new TextEncoder();
const encUtf8 = (s: string) => enc.encode(s);

async function hmacSha256(key: string, payload: string): Promise<Uint8Array> {
  const keyData = await crypto.subtle.importKey("raw", encUtf8(key), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("HMAC", keyData, encUtf8(payload));
  return new Uint8Array(sig.slice(0, 16)); // 128-bit trunc
}

// {subid:_} 是同一签名 ct3 载荷的替代传输表示；只恢复其定宽分隔符，不做任何验签/TTL 修改。
function normalizeCt3Separator(token: string): string {
  if (!token.includes(".") && token[SIGNATURE_LENGTH] === "_") {
    return `${token.slice(0, SIGNATURE_LENGTH)}.${token.slice(SIGNATURE_LENGTH + 1)}`;
  }
  return token;
}

function splitCt3Token(token: string): { sigB64: string; payloadJson: string } | null {
  const dot = token.indexOf(".");
  if (dot <= 0 || token.indexOf(".", dot + 1) !== -1) return null;
  const sigB64 = token.slice(0, dot);
  const payloadB64 = token.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(sigB64) || !/^[A-Za-z0-9_-]+$/.test(payloadB64)) return null;
  try {
    return { sigB64, payloadJson: new TextDecoder().decode(bytesFromB64url(payloadB64)) };
  } catch {
    return null;
  }
}

async function matchesSecrets(
  candidateSig: Uint8Array,
  payloadJson: string,
  secrets: readonly string[],
): Promise<boolean> {
  for (const secret of secrets) {
    try {
      const expect = await hmacSha256(secret, payloadJson);
      if (constantTimeEqual(candidateSig, expect)) return true;
    } catch {
      return false;
    }
  }
  return false;
}

// 载荷形状校验：与历史未命中/格式错语义一致（全部返回 null，不回显原因）。
function isValidCt3PayloadShape(payload: Ct3TokenPayload): boolean {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  return (
    typeof payload.clickId === "string" &&
    typeof payload.campaignId === "string" &&
    typeof payload.offerId === "string" &&
    typeof payload.flowId === "string" &&
    typeof payload.landingId === "string" &&
    typeof payload.variant === "string" &&
    typeof payload.issuedAt === "string" &&
    (payload.sourceId === undefined || typeof payload.sourceId === "string")
  );
}

function decodeCt3Payload(json: string, maxAgeMs?: number): Ct3TokenPayload | null {
  let payload: Ct3TokenPayload;
  try {
    payload = JSON.parse(json) as Ct3TokenPayload;
  } catch {
    return null;
  }
  if (!isValidCt3PayloadShape(payload)) return null;
  const issuedAt = Date.parse(payload.issuedAt);
  if (Number.isNaN(issuedAt)) return null;
  const maxAge = typeof maxAgeMs === "number" && Number.isFinite(maxAgeMs) && maxAgeMs > 0 ? maxAgeMs : TOKEN_TTL_MS;
  if (Date.now() - issuedAt > maxAge || issuedAt > Date.now() + 5 * 60 * 1000) return null;
  return payload;
}

export interface Ct3Service {
  sign(payload: Ct3TokenPayload, secret: string): Promise<string>;
  /**
   * 验证 token。成功返回解码负载；失败返回 null（签名错/过期/格式错一律 null，
   * 不回显原因，避免 oracle，调用侧统一 422）。
   */
  verify(
    token: string,
    currentSecret: string,
    previousSecret: string,
    /** #444：可配置归因窗口（毫秒）。缺省沿用 7 天 TOKEN_TTL_MS。 */
    maxAgeMs?: number,
  ): Promise<Ct3TokenPayload | null>;
}

export function createCt3(): Ct3Service {
  return {
    async sign(payload, secret) {
      const canonical = JSON.stringify(sortKeys(payload));
      const sig = await hmacSha256(secret, canonical);
      return `${b64urlFromBytes(sig)}.${b64urlFromBytes(encUtf8(canonical))}`;
    },

    async verify(token, currentSecret, previousSecret, maxAgeMs) {
      if (typeof token !== "string") return null;
      const normalized = normalizeCt3Separator(token);
      const parts = splitCt3Token(normalized);
      if (!parts) return null;
      let candidateSig: Uint8Array;
      try {
        candidateSig = bytesFromB64url(parts.sigB64);
      } catch {
        return null;
      }
      if (candidateSig.length !== 16) return null;
      const secrets = [
        ...new Set([currentSecret, previousSecret].filter((v) => typeof v === "string" && v.length > 0)),
      ];
      if (secrets.length === 0) return null;
      if (!(await matchesSecrets(candidateSig, parts.payloadJson, secrets))) return null;
      return decodeCt3Payload(parts.payloadJson, maxAgeMs);
    },
  };
}

function sortKeys<T extends object>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(obj).sort()) out[k] = (obj as Record<string, unknown>)[k];
  return out as T;
}
