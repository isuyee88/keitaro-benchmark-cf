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
      // {subid:_} is an alternate transport representation of the same signed ct3 payload.
      // Restore only its fixed-width separator, then run the unchanged signature and TTL checks.
      if (!token.includes(".") && token[SIGNATURE_LENGTH] === "_") {
        token = `${token.slice(0, SIGNATURE_LENGTH)}.${token.slice(SIGNATURE_LENGTH + 1)}`;
      }
      const dot = token.indexOf(".");
      if (dot <= 0 || token.indexOf(".", dot + 1) !== -1) return null;
      const sigB64 = token.slice(0, dot);
      const payloadB64 = token.slice(dot + 1);
      if (!/^[A-Za-z0-9_-]+$/.test(sigB64) || !/^[A-Za-z0-9_-]+$/.test(payloadB64)) return null;
      let payloadJson: string;
      try {
        payloadJson = new TextDecoder().decode(bytesFromB64url(payloadB64));
      } catch {
        return null;
      }

      // 1) 恒定时间验签（当前钥优先，回退到上轮钥）
      let candidateSig: Uint8Array;
      try {
        candidateSig = bytesFromB64url(sigB64);
      } catch {
        return null;
      }
      if (candidateSig.length !== 16) return null;
      let sigOk = false;
      for (const secret of new Set(
        [currentSecret, previousSecret].filter((value) => typeof value === "string" && value.length > 0),
      )) {
        try {
          const expect = await hmacSha256(secret, payloadJson);
          if (constantTimeEqual(candidateSig, expect)) {
            sigOk = true;
            break;
          }
        } catch {
          return null;
        }
      }
      if (!sigOk) return null;

      // 2) 过期校验（签名通过才看时间，且过期也不回显原因，仍返回 null）
      let payload: Ct3TokenPayload;
      try {
        payload = JSON.parse(payloadJson) as Ct3TokenPayload;
      } catch {
        return null;
      }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
      if (
        typeof payload.clickId !== "string" ||
        typeof payload.campaignId !== "string" ||
        typeof payload.offerId !== "string" ||
        typeof payload.flowId !== "string" ||
        typeof payload.landingId !== "string" ||
        typeof payload.variant !== "string" ||
        typeof payload.issuedAt !== "string" ||
        (payload.sourceId !== undefined && typeof payload.sourceId !== "string")
      )
        return null;
      const issuedAt = Date.parse(payload.issuedAt);
      if (Number.isNaN(issuedAt)) return null;
      const maxAge =
        typeof maxAgeMs === "number" && Number.isFinite(maxAgeMs) && maxAgeMs > 0 ? maxAgeMs : TOKEN_TTL_MS;
      if (Date.now() - issuedAt > maxAge || issuedAt > Date.now() + 5 * 60 * 1000) return null;

      return payload;
    },
  };
}

function sortKeys<T extends object>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(obj).sort()) out[k] = (obj as Record<string, unknown>)[k];
  return out as T;
}
