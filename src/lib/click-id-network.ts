// click-id-network.ts —— 与 subid 一致的 ≤32 字符可读点击 ID（click uuid 改造）。
//
// 需求（用户 2026-12）：点击 uuid 切换为「与 subid 一致的小于等于 32 字符串」：
//   前部用 md5 组合 request.cf 中不容易变换的网络信息，用点号连接后半部分
//   `campaignId + 时间序列 + 随机码`。
//
// 格式（固定段宽，可解析、可回填，绝不超 32 字符）：
//   clickId = `<front8>.<campaignId><ts36 定长8><rand36 定长5>`
//     front8  = md5(网络依据) 的 32 位十六进制，取定长前 8 位（4 字节，≈2^32 稳定网络标记）
//     campaignId = campaign id 原样（≤10 字符；本项目为小数字 id，充足）
//     ts36       = 毫秒时间戳转 36 进制，前置补 0 到 8 位（36^8 ≈ 2.8e12 毫秒 ≈ 距今数百年）
//     rand36     = 随机数（默认 24 位）转 36 进制，前置补 0 到 5 位
//     总长 = 8 + 1 + (10 + 8 + 5) = 32，明确按位 ≤32；campaignId 越界直接抛错，绝不静默截断。
//
// 唯一性来源是后半部分（时间序列 + 随机码）；front 只是稳定网络段，不需要全局唯一。
// 网络依据取 request.cf 中「不易变换」的网络字段：cf-connecting-ip / asn / colo /
// httpProtocol / tlsVersion（缺失字段按空串参与 md5，同一访客同一网络下稳定）。
//
// Workers crypto.subtle 不提供 MD5（仅 SHA-1/SHA-2），故此处内置标准 MD5 的紧凑实现
// （RFC 1321 纯 JS，无依赖）。front 只是稳定网络标记非秘密，安全性不依赖它。
import type { ClickRequestContext } from "./click-request-context";

export interface NetworkClickBasis {
  ip?: string;
  asn?: string | number;
  colo?: string;
  httpProtocol?: string;
  tlsVersion?: string;
}

export interface NetworkClickIdParts {
  front: string;
  campaignId: string;
  ts: number;
  rand: number;
}

const FRONT_HEX = 8;
const TS_36_LEN = 8;
const RAND_36_LEN = 5;
const CAMPAIGN_MAX = 10;
export const NETWORK_CLICK_ID_LENGTH = FRONT_HEX + 1 + CAMPAIGN_MAX + TS_36_LEN + RAND_36_LEN; // 32

const CLICK_ID_RE = new RegExp(
  `^([0-9a-f]{${FRONT_HEX}})\\.([0-9a-zA-Z]{1,${CAMPAIGN_MAX}})([0-9a-z]{${TS_36_LEN}})([0-9a-z]{${RAND_36_LEN}})$`,
);

/** md5 网络依据的稳定串；字段缺失/非字符串按 '' 处理（确定性）。 */
export function networkBasis(basis: NetworkClickBasis): string {
  const value = (v: unknown) =>
    typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : "";
  return [
    "nck2",
    value(basis.ip),
    value(basis.asn),
    value(basis.colo),
    value(basis.httpProtocol),
    value(basis.tlsVersion),
  ].join("|");
}

/** 从已投影的点击请求上下文取网络字段（缺省字段自动缺席 → 稳定段保持一致）。 */
export function networkBasisFromContext(context: ClickRequestContext): NetworkClickBasis {
  const str = (k: string) => (typeof context[k] === "string" ? (context[k] as string) : undefined);
  return {
    ip: str("ip"),
    asn: str("asn"),
    colo: str("colo"),
    httpProtocol: str("httpProtocol"),
    tlsVersion: str("tlsVersion"),
  };
}

/** 生成与 subid 一致的 ≤32 字符点击 ID。random 可注入以便测试。 */
export function generateNetworkClickId(
  basis: NetworkClickBasis,
  campaignId: string,
  nowMs = Date.now(),
  random: () => number = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32,
): string {
  if (!/^[0-9a-zA-Z]{1,10}$/.test(campaignId)) throw new Error("invalid campaign id");
  const md5Hex = md5HexOf(networkBasis(basis));
  const front = md5Hex.slice(0, FRONT_HEX);
  const ts = Math.floor(nowMs);
  if (!Number.isSafeInteger(ts) || ts < 0) throw new Error("invalid network click id clock");
  const rand = Math.floor(random() * 2 ** 24) >>> 0;
  const ts36 = ts.toString(36).padStart(TS_36_LEN, "0").slice(-TS_36_LEN);
  const rand36 = rand.toString(36).padStart(RAND_36_LEN, "0").slice(-RAND_36_LEN);
  return `${front}.${campaignId}${ts36}${rand36}`;
}

/** 解析 ≤32 点击 ID；非法返回 null。 */
export function parseNetworkClickId(clickId: string): NetworkClickIdParts | null {
  const match = CLICK_ID_RE.exec(clickId);
  if (!match) return null;
  const ts = parseInt(match[3]!, 36);
  const rand = parseInt(match[4]!, 36);
  if (!Number.isFinite(ts) || !Number.isFinite(rand) || rand >= 2 ** 24) return null;
  return { front: match[1]!, campaignId: match[2]!, ts, rand };
}

// ---- 标准 MD5（RFC 1321）纯 JS 实现，无依赖 ----
const MD5_S: readonly number[] = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4,
  11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const MD5_K: readonly number[] = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32));

/** 纯 JS MD5（RFC 1321）→ 32 位小写十六进制。导出仅供测试向量校验。 */
export function md5HexOf(value: string): string {
  const data = new TextEncoder().encode(value);
  const bitLen = data.length * 8;
  const padded = new Uint8Array(Math.ceil((data.length + 9) / 64) * 64);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, bitLen >>> 0, true);
  view.setUint32(padded.length - 4, Math.floor(bitLen / 2 ** 32), true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const words = new Array<number>(16);
  for (let block = 0; block < padded.length; block += 64) {
    const dw = new DataView(padded.buffer, block, 64);
    for (let i = 0; i < 16; i++) words[i] = dw.getUint32(i * 4, true);
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      f = (f + a + MD5_K[i]! + words[g]!) | 0;
      a = d;
      d = c;
      c = b;
      b = (b + ((f << MD5_S[i]!) | (f >>> (32 - MD5_S[i]!)))) | 0;
    }
    a0 = (a0 + a) | 0;
    b0 = (b0 + b) | 0;
    c0 = (c0 + c) | 0;
    d0 = (d0 + d) | 0;
  }
  const out = new Uint8Array(16);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, a0, true);
  ov.setUint32(4, b0, true);
  ov.setUint32(8, c0, true);
  ov.setUint32(12, d0, true);
  return [...out].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
