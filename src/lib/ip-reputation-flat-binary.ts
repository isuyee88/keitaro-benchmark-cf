// ip-reputation-flat-binary.ts —— 扁平 IP 信誉快照的紧凑二进制格式（v4 ArrayBuffer）。
//
// 设计目标（#1899 Stage 1）：
//   - 消除冷 isolate 每次解码 376 KB JSON + 5,536 次正则校验的 15–25ms CPU 消耗；
//   - 定长 Little-Endian 布局：32B Header + 极小 Meta JSON（~800B）+ 8 字节对齐的 Uint32Array 视图；
//   - 解码阶段 O(1) 切片建视图（< 0.1ms），二分匹配全程整数比较（0 正则、0 BigInt、0 临时数组分配）；
//   - 完整保留 52 位属性位图（拆分为 maskLo / maskHi 两个 uint32，彻底规避 JS 32 位移位截断）。
import { IP_REPUTATION_CLASSES, type IpReputationClass, type IpReputationHit } from "../../shared/ip-reputation";
import { normalizeIp } from "./ip-reputation-index";
import type { FlatIpSnapshot } from "./ip-reputation-flat";

export const IPDB_FLAT_BINARY_VERSION = 4 as const;
export const IPDB_FLAT_BINARY_KEY = "ipdb:flat:v4";
export const IPDB_FLAT_BINARY_VERSION_PREFIX = "ipdb:flat:v4:";
/** ASCII "IPF4" in Little-Endian uint32. */
export const IPDB_FLAT_BINARY_MAGIC = 0x34465049;

const HEADER_BYTES = 32;
const V4_STRIDE = 4; // [start, end, maskLo, maskHi] = 16 bytes
const V6_STRIDE = 10; // [s0..s3, e0..e3, maskLo, maskHi] = 40 bytes
const V4_ENTRY_BYTES = V4_STRIDE * 4;
const V6_ENTRY_BYTES = V6_STRIDE * 4;
const MAX_FLAT_ATTRS = 52;
const MAX_META_BYTES = 1_048_576;
const MAX_RANGE_COUNT = 2_000_000;
const TWO_POW_32 = 0x100000000;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export interface FlatIpBinarySnapshot {
  v: typeof IPDB_FLAT_BINARY_VERSION;
  generation: string;
  builtAt: string;
  attrs: string[];
  asn: { hosting: number[]; vpn: number[] };
  v4Count: number;
  v6Count: number;
  v4: Uint32Array;
  v6: Uint32Array;
  stats?: FlatIpSnapshot["stats"];
}

export type AnyFlatIpSnapshot = FlatIpSnapshot | FlatIpBinarySnapshot;

interface BinaryMetaPayload {
  generation: string;
  builtAt: string;
  attrs: string[];
  asn: { hosting: number[]; vpn: number[] };
  stats?: FlatIpSnapshot["stats"];
}

interface ParsedHeader {
  metaByteLen: number;
  v4Count: number;
  v6Count: number;
  v4Offset: number;
  v6Offset: number;
  totalBytes: number;
}

function align8(offset: number): number {
  return (offset + 7) & ~7;
}

function toAlignedBuffer(input: ArrayBuffer | Uint8Array | null | undefined): ArrayBuffer | null {
  if (!input) return null;
  if (input instanceof ArrayBuffer) return input;
  if (input instanceof Uint8Array) {
    if (input.byteOffset === 0 && input.byteLength === input.buffer.byteLength && input.buffer instanceof ArrayBuffer) {
      return input.buffer;
    }
    const copy = new Uint8Array(input.byteLength);
    copy.set(input);
    return copy.buffer;
  }
  return null;
}

function readBinaryHeader(buf: ArrayBuffer): ParsedHeader | null {
  if (buf.byteLength < HEADER_BYTES) return null;
  const view = new DataView(buf);
  if (view.getUint32(0, true) !== IPDB_FLAT_BINARY_MAGIC) return null;
  if (view.getUint32(4, true) !== IPDB_FLAT_BINARY_VERSION) return null;
  const metaByteLen = view.getUint32(8, true);
  const v4Count = view.getUint32(12, true);
  const v6Count = view.getUint32(16, true);
  const declaredTotal = view.getUint32(20, true);
  if (metaByteLen < 2 || metaByteLen > MAX_META_BYTES) return null;
  if (v4Count > MAX_RANGE_COUNT || v6Count > MAX_RANGE_COUNT) return null;
  const v4Offset = align8(HEADER_BYTES + metaByteLen);
  const v6Offset = v4Offset + v4Count * V4_ENTRY_BYTES;
  const totalBytes = v6Offset + v6Count * V6_ENTRY_BYTES;
  if (declaredTotal !== totalBytes || buf.byteLength !== totalBytes) return null;
  return { metaByteLen, v4Count, v6Count, v4Offset, v6Offset, totalBytes };
}

/** O(1) 服务端头部校验（供 IpdbSnapshot entrypoint 使用，避免双次全量解码）。 */
export function isValidFlatBinaryHeader(input: ArrayBuffer | Uint8Array | null | undefined): boolean {
  const buf = toAlignedBuffer(input);
  return buf !== null && readBinaryHeader(buf) !== null;
}

/** O(1) 旧版 v3 JSON 头部快检（供 IpdbSnapshot `/__ipdb/flat` 使用，消除服务端重复 JSON.parse）。 */
export function isPlausibleFlatJsonHeader(raw: string | null | undefined): boolean {
  if (typeof raw !== "string" || raw.length < 32) return false;
  return raw.startsWith('{"v":3,') && raw.endsWith("}") && raw.includes('"generation":"');
}

function parseHex32ToWords(hex: string): [number, number, number, number] {
  return [
    parseInt(hex.slice(0, 8), 16) >>> 0,
    parseInt(hex.slice(8, 16), 16) >>> 0,
    parseInt(hex.slice(16, 24), 16) >>> 0,
    parseInt(hex.slice(24, 32), 16) >>> 0,
  ];
}

function parseV4Int(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    value = value * 256 + n;
  }
  return value >>> 0;
}

function splitMaskWords(mask: number): [number, number] {
  // 兼容 JS 有符号 32 位位运算（1 << 31 === -2147483648）：负数先转 uint32，避免 Math.floor(-2^31 / 2^32) === -1 污染 maskHi。
  const uMask = mask < 0 ? mask >>> 0 : mask;
  return [uMask >>> 0, Math.floor(uMask / TWO_POW_32) >>> 0];
}

/** 将 FlatIpSnapshot 编码为紧凑 v4 二进制 ArrayBuffer（8 字节对齐，52 位安全位图）。 */
export function encodeFlatSnapshotBinary(snapshot: FlatIpSnapshot): ArrayBuffer {
  if (snapshot.attrs.length > MAX_FLAT_ATTRS) {
    throw new RangeError(`flat binary attrs overflow: ${snapshot.attrs.length} > ${MAX_FLAT_ATTRS}`);
  }
  const v4Count = snapshot.v4.length;
  const v6Count = snapshot.v6.length;
  if (v4Count > MAX_RANGE_COUNT || v6Count > MAX_RANGE_COUNT) {
    throw new RangeError(`flat binary range count overflow: v4=${v4Count}, v6=${v6Count} > ${MAX_RANGE_COUNT}`);
  }
  const meta: BinaryMetaPayload = {
    generation: snapshot.generation,
    builtAt: snapshot.builtAt,
    attrs: snapshot.attrs,
    asn: snapshot.asn,
    ...(snapshot.stats ? { stats: snapshot.stats } : {}),
  };
  const metaBytes = textEncoder.encode(JSON.stringify(meta));
  if (metaBytes.byteLength === 0 || metaBytes.byteLength > MAX_META_BYTES) {
    throw new RangeError(`flat binary meta bytes overflow: ${metaBytes.byteLength} > ${MAX_META_BYTES}`);
  }
  const v4Offset = align8(HEADER_BYTES + metaBytes.byteLength);
  const v6Offset = v4Offset + v4Count * V4_ENTRY_BYTES;
  const totalBytes = v6Offset + v6Count * V6_ENTRY_BYTES;

  const buffer = new ArrayBuffer(totalBytes);
  const view = new DataView(buffer);
  view.setUint32(0, IPDB_FLAT_BINARY_MAGIC, true);
  view.setUint32(4, IPDB_FLAT_BINARY_VERSION, true);
  view.setUint32(8, metaBytes.byteLength, true);
  view.setUint32(12, v4Count, true);
  view.setUint32(16, v6Count, true);
  view.setUint32(20, totalBytes, true);
  new Uint8Array(buffer, HEADER_BYTES, metaBytes.byteLength).set(metaBytes);

  const v4View = new Uint32Array(buffer, v4Offset, v4Count * V4_STRIDE);
  for (let i = 0; i < v4Count; i += 1) {
    const [start, end, mask] = snapshot.v4[i];
    const [maskLo, maskHi] = splitMaskWords(mask);
    const base = i * V4_STRIDE;
    v4View[base] = start >>> 0;
    v4View[base + 1] = end >>> 0;
    v4View[base + 2] = maskLo;
    v4View[base + 3] = maskHi;
  }

  const v6View = new Uint32Array(buffer, v6Offset, v6Count * V6_STRIDE);
  for (let i = 0; i < v6Count; i += 1) {
    const [startHex, endHex, mask] = snapshot.v6[i];
    const [s0, s1, s2, s3] = parseHex32ToWords(startHex);
    const [e0, e1, e2, e3] = parseHex32ToWords(endHex);
    const [maskLo, maskHi] = splitMaskWords(mask);
    const base = i * V6_STRIDE;
    v6View[base] = s0;
    v6View[base + 1] = s1;
    v6View[base + 2] = s2;
    v6View[base + 3] = s3;
    v6View[base + 4] = e0;
    v6View[base + 5] = e1;
    v6View[base + 6] = e2;
    v6View[base + 7] = e3;
    v6View[base + 8] = maskLo;
    v6View[base + 9] = maskHi;
  }
  return buffer;
}

function isAsnArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((n) => typeof n === "number" && Number.isSafeInteger(n) && n > 0);
}

function parseMetaAttrs(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_FLAT_ATTRS) return null;
  return value.every((a) => typeof a === "string" && a.includes("|")) ? (value as string[]) : null;
}

function parseMetaAsn(value: unknown): { hosting: number[]; vpn: number[] } | null {
  if (!value || typeof value !== "object") return null;
  const asnObj = value as { hosting?: unknown; vpn?: unknown };
  if (!isAsnArray(asnObj.hosting) || !isAsnArray(asnObj.vpn)) return null;
  return { hosting: asnObj.hosting, vpn: asnObj.vpn };
}

function parseMetaPayload(raw: string): BinaryMetaPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.generation !== "string" || !obj.generation || typeof obj.builtAt !== "string") return null;
  const attrs = parseMetaAttrs(obj.attrs);
  const asn = parseMetaAsn(obj.asn);
  if (!attrs || !asn) return null;
  return {
    generation: obj.generation,
    builtAt: obj.builtAt,
    attrs,
    asn,
    ...(obj.stats && typeof obj.stats === "object" ? { stats: obj.stats as FlatIpSnapshot["stats"] } : {}),
  };
}

/** O(1) 零拷贝解码 v4 二进制快照；任何头/长度/元信息异常均 fail-closed 返回 null。 */
export function decodeFlatSnapshotBinary(
  input: ArrayBuffer | Uint8Array | null | undefined,
): FlatIpBinarySnapshot | null {
  const buf = toAlignedBuffer(input);
  if (!buf) return null;
  const header = readBinaryHeader(buf);
  if (!header) return null;
  const metaText = textDecoder.decode(new Uint8Array(buf, HEADER_BYTES, header.metaByteLen));
  const meta = parseMetaPayload(metaText);
  if (!meta) return null;
  return {
    v: IPDB_FLAT_BINARY_VERSION,
    generation: meta.generation,
    builtAt: meta.builtAt,
    attrs: meta.attrs,
    asn: meta.asn,
    v4Count: header.v4Count,
    v6Count: header.v6Count,
    v4: new Uint32Array(buf, header.v4Offset, header.v4Count * V4_STRIDE),
    v6: new Uint32Array(buf, header.v6Offset, header.v6Count * V6_STRIDE),
    ...(meta.stats ? { stats: meta.stats } : {}),
  };
}

function maskWordsToHits(attrs: readonly string[], maskLo: number, maskHi: number): IpReputationHit[] {
  if (maskLo === 0 && maskHi === 0) return [];
  const hits: IpReputationHit[] = [];
  const limit = Math.min(attrs.length, MAX_FLAT_ATTRS);
  for (let i = 0; i < limit; i += 1) {
    const bitSet = i < 32 ? (maskLo & (1 << i)) !== 0 : (maskHi & (1 << (i - 32))) !== 0;
    if (!bitSet) continue;
    const parts = attrs[i].split("|");
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) continue;
    if (!(IP_REPUTATION_CLASSES as readonly string[]).includes(parts[0])) continue;
    hits.push({ class: parts[0] as IpReputationClass, reason: parts[1], source: parts[2] });
  }
  return hits;
}

function compareV6Words(target: [number, number, number, number], view: Uint32Array, offset: number): number {
  for (let i = 0; i < 4; i += 1) {
    const a = target[i];
    const b = view[offset + i];
    if (a < b) return -1;
    if (a > b) return 1;
  }
  return 0;
}

/** 在 v4 二进制快照上做纯整数二分匹配（0 正则、0 BigInt、0 临时数组分配）。 */
export function matchFlatBinarySnapshot(snapshot: FlatIpBinarySnapshot, ip: string): IpReputationHit[] {
  const normalized = normalizeIp(ip);
  if (!normalized) return [];
  if (!normalized.v6) {
    const target = parseV4Int(normalized.v4);
    if (target === null) return [];
    let lo = 0;
    let hi = snapshot.v4Count - 1;
    const v4 = snapshot.v4;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const base = mid * V4_STRIDE;
      if (target < v4[base]) hi = mid - 1;
      else if (target > v4[base + 1]) lo = mid + 1;
      else return maskWordsToHits(snapshot.attrs, v4[base + 2], v4[base + 3]);
    }
    return [];
  }
  const target = parseHex32ToWords(normalized.hex);
  let lo = 0;
  let hi = snapshot.v6Count - 1;
  const v6 = snapshot.v6;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const base = mid * V6_STRIDE;
    if (compareV6Words(target, v6, base) < 0) hi = mid - 1;
    else if (compareV6Words(target, v6, base + 4) > 0) lo = mid + 1;
    else return maskWordsToHits(snapshot.attrs, v6[base + 8], v6[base + 9]);
  }
  return [];
}
