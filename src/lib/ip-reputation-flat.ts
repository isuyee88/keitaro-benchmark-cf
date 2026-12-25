// ip-reputation-flat.ts —— 把 IP 信誉索引编译成「扁平合并 CIDR 区间表」，供 isolate 内存二分匹配。
//
// 背景（2026-12-15 方案 C）：现有分桶索引为 491 个 KV 键（v4 196 桶 + v6 291 桶 + ASN + meta），
// 每击要 gen→meta→bucket+ASN 多跳 KV；低流量 colo 每击都在付冷读。把全部 CIDR 条目合并成
// 若干个「不相交区间 + 属性位图」（同一 IP 命中多个来源时保留全部 class/reason/source），
// 连同 ASN 小名单（hosting/vpn）打成一份快照：
//   - 体积：当前 31,836 条 → 合并后约 3.4 万 disjoint 区间；紧凑 JSON 约 1–1.5MB（远小于 KV 25MiB 上限）；
//   - 匹配：v4 数字区间 / v6 定长十六进制区间上二分，O(log n)，不再逐桶线性扫；
//   - 语义：与分桶路径共用 summarizeIpReputation 的聚合规则（tor>vpn>abuse>hosting、多来源加分、proxy 任意命中），
//     因此分类结果与旧路径逐字段等价（reasons/sources 顺序可能因 attrs 顺序略有差异，集合等价）。
//
// 注意：本模块只做纯数据编译/匹配（无 I/O），快照读取/分层缓存见 ipdb-flat-cache.ts。
import {
  emptyIpReputation,
  summarizeIpReputation,
  IP_REPUTATION_CLASSES,
  type IpReputation,
  type IpReputationClass,
  type IpReputationHit,
  type IpReputationSettings,
} from "../../shared/ip-reputation";
import { normalizeIp, type BuiltIpIndex, type IpIndexEntry } from "./ip-reputation-index";
import {
  matchFlatBinarySnapshot,
  type AnyFlatIpSnapshot,
  type FlatIpBinarySnapshot,
} from "./ip-reputation-flat-binary";

export type { AnyFlatIpSnapshot, FlatIpBinarySnapshot };

export const IPDB_FLAT_SCHEMA_VERSION = 3 as const;
/** 固定当前快照键：快照自带 generation/builtAt；周更 + 分层缓存/SWR 以该键为 origin。 */
export const IPDB_FLAT_KEY = "ipdb:flat:v3";
/** 版本化快照键前缀（回滚/审计/回填用）。 */
export const IPDB_FLAT_VERSION_PREFIX = "ipdb:flat:v3:";
/** 小 meta 键：供周更重建闸门/管理端读取，不读整份快照。 */
export const IPDB_FLAT_META_KEY = "ipdb:flat:v3:meta";

/** 每个区间用位图表示命中的属性（class|reason|source）；最多 52 个属性（JS 安全整数）。 */
const MAX_FLAT_ATTRS = 52;

export type FlatV4Range = [start: number, end: number, attrMask: number];
export type FlatV6Range = [startHex: string, endHex: string, attrMask: number];

export interface FlatIpSnapshot {
  v: typeof IPDB_FLAT_SCHEMA_VERSION;
  generation: string;
  builtAt: string;
  /** 属性字典：`class|reason|source`，下标即位图位。 */
  attrs: string[];
  /** 不相交 IPv4 区间（数值升序；start/end 为 uint32，attrMask 位图）。 */
  v4: FlatV4Range[];
  /** 不相交 IPv6 区间（32 位小写十六进制升序；字符串定长，字典序即数值序）。 */
  v6: FlatV6Range[];
  /** ASN 小名单（与 CIDR 分开承载，随快照携带避免冷 colo 额外 KV 读；Flagship 可覆盖）。 */
  asn: { hosting: number[]; vpn: number[] };
  stats?: {
    entries: number;
    v4Ranges: number;
    v6Ranges: number;
    attrs: number;
    omittedShortV6: number;
  };
}

export interface FlatSnapshotMeta {
  v: typeof IPDB_FLAT_SCHEMA_VERSION;
  generation: string;
  builtAt: string;
  entries: number;
  v4Ranges: number;
  v6Ranges: number;
  attrs: number;
  asn: { hosting: number; vpn: number };
}

export class FlatAttrOverflowError extends Error {
  constructor(count: number) {
    super(`flat ip snapshot supports at most ${MAX_FLAT_ATTRS} distinct attributes, got ${count}`);
    this.name = "FlatAttrOverflowError";
  }
}

function v4Int(value: string): number | null {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    n = n * 256 + octet;
  }
  return n >>> 0;
}

function hexPad(value: bigint): string {
  return value.toString(16).padStart(32, "0");
}

interface RawRange {
  start: bigint;
  end: bigint;
  /** 属性字典下标（同属性区间可重叠/嵌套，用计数而非位集合维护 active）。 */
  attr: number;
}

function entryToRange(entry: IpIndexEntry, attr: number): RawRange | null {
  // 注意：IpIndexEntry.n 的 v4 是点分十进制，v6 是 32 位无冒号十六进制（见 ip-reputation-index.ts）。
  if (!entry.n.includes(".")) {
    if (entry.b < 0 || entry.b > 128 || entry.n.length !== 32) return null;
    let start: bigint;
    try {
      start = BigInt(`0x${entry.n}`);
    } catch {
      return null;
    }
    const span = 1n << BigInt(128 - entry.b);
    return { start, end: start + span - 1n, attr };
  }
  const start = v4Int(entry.n);
  if (start === null || entry.b < 0 || entry.b > 32) return null;
  const span = 2 ** (32 - entry.b);
  return { start: BigInt(start), end: BigInt(start + span - 1), attr };
}

interface SweepEvent {
  pos: bigint;
  attr: number;
  delta: 1 | -1;
}

interface SweepRange {
  start: bigint;
  end: bigint;
  mask: number;
}

function buildSweepEvents(items: readonly RawRange[]): SweepEvent[] {
  const events: SweepEvent[] = [];
  for (const item of items) {
    events.push({ pos: item.start, attr: item.attr, delta: 1 });
    events.push({ pos: item.end + 1n, attr: item.attr, delta: -1 });
  }
  return events.sort((a, b) => (a.pos < b.pos ? -1 : a.pos > b.pos ? 1 : 0));
}

function groupEnd(events: readonly SweepEvent[], start: number): number {
  let end = start;
  while (end < events.length && events[end].pos === events[start].pos) end += 1;
  return end;
}

function closeSweepRange(out: SweepRange[], curStart: bigint, pos: bigint, mask: number): void {
  const last = out[out.length - 1];
  if (last && last.mask === mask && last.end + 1n === curStart) last.end = pos - 1n;
  else out.push({ start: curStart, end: pos - 1n, mask });
}

function applySweepGroup(
  events: readonly SweepEvent[],
  from: number,
  to: number,
  attrCount: Map<number, number>,
  mask: number,
): number {
  // 同一位置的结束+开始先求和（同属性首尾相接净变化 0，避免把嵌套/相邻区间误清零）。
  const changes = new Map<number, number>();
  for (let k = from; k < to; k += 1) {
    changes.set(events[k].attr, (changes.get(events[k].attr) ?? 0) + events[k].delta);
  }
  let nextMask = mask;
  for (const [idx, delta] of changes) {
    const prev = attrCount.get(idx) ?? 0;
    const next = prev + delta;
    if (next <= 0) attrCount.delete(idx);
    else attrCount.set(idx, next);
    if (prev === 0 && next > 0) nextMask |= 1 << idx;
    if (prev > 0 && next === 0) nextMask &= ~(1 << idx);
  }
  return nextMask;
}

/**
 * 把区间集合合并成「不相交区间 + 属性位图」：
 * 1) 排序事件：start 处 +attr，end+1 处 -attr（end+1 用 BigInt，无溢出）；
 * 2) 扫过事件：进入新位置前用旧位图收尾 [curStart, pos-1]；应用该位置全部变化后开新段；
 * 3) 相同位图相邻段合并；返回升序区间。
 */
function sweepIntervals(items: readonly RawRange[]): SweepRange[] {
  const events = buildSweepEvents(items);
  const out: SweepRange[] = [];
  const attrCount = new Map<number, number>();
  let mask = 0;
  let curStart: bigint | null = null;
  for (let i = 0; i < events.length;) {
    const pos = events[i].pos;
    if (curStart !== null && mask !== 0 && pos > curStart) closeSweepRange(out, curStart, pos, mask);
    const end = groupEnd(events, i);
    mask = applySweepGroup(events, i, end, attrCount, mask);
    curStart = mask !== 0 ? pos : null;
    i = end;
  }
  return out;
}

/**
 * 把 buildIpIndex 产出的分桶索引编译成扁平快照。
 * 纯函数；同一输入稳定输出（attrs 按首次出现顺序，区间升序）。
 */
export function buildFlatSnapshot(index: BuiltIpIndex, meta: { generation: string; builtAt: string }): FlatIpSnapshot {
  const attrMap = new Map<string, number>();
  const attrs: string[] = [];
  const attrIndex = (entry: IpIndexEntry): number => {
    const key = `${entry.c}|${entry.r}|${entry.s}`;
    let idx = attrMap.get(key);
    if (idx === undefined) {
      idx = attrs.length;
      if (idx >= MAX_FLAT_ATTRS) throw new FlatAttrOverflowError(attrs.length + 1);
      attrMap.set(key, idx);
      attrs.push(key);
    }
    return idx;
  };
  const v4Ranges: RawRange[] = [];
  const v6Ranges: RawRange[] = [];
  let entries = 0;
  for (const bucketEntries of index.v4.values()) {
    for (const entry of bucketEntries) {
      const range = entryToRange(entry, attrIndex(entry));
      if (range) v4Ranges.push(range);
      entries += 1;
    }
  }
  for (const bucketEntries of index.v6.values()) {
    for (const entry of bucketEntries) {
      const range = entryToRange(entry, attrIndex(entry));
      if (range) v6Ranges.push(range);
      entries += 1;
    }
  }
  const v4 = sweepIntervals(v4Ranges).map((r): FlatV4Range => [Number(r.start), Number(r.end), r.mask]);
  const v6 = sweepIntervals(v6Ranges).map((r): FlatV6Range => [hexPad(r.start), hexPad(r.end), r.mask]);
  const asn = {
    hosting: [...new Set(index.asn.hosting)].sort((a, b) => a - b),
    vpn: [...new Set(index.asn.vpn)].sort((a, b) => a - b),
  };
  return {
    v: IPDB_FLAT_SCHEMA_VERSION,
    generation: meta.generation,
    builtAt: meta.builtAt,
    attrs,
    v4,
    v6,
    asn,
    stats: {
      entries,
      v4Ranges: v4.length,
      v6Ranges: v6.length,
      attrs: attrs.length,
      omittedShortV6: index.omittedShortV6,
    },
  };
}

export function flatSnapshotMeta(snapshot: FlatIpSnapshot): FlatSnapshotMeta {
  return {
    v: snapshot.v,
    generation: snapshot.generation,
    builtAt: snapshot.builtAt,
    entries: snapshot.stats?.entries ?? 0,
    v4Ranges: snapshot.v4.length,
    v6Ranges: snapshot.v6.length,
    attrs: snapshot.attrs.length,
    asn: { hosting: snapshot.asn.hosting.length, vpn: snapshot.asn.vpn.length },
  };
}

export function serializeFlatSnapshot(snapshot: FlatIpSnapshot): string {
  return JSON.stringify(snapshot);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** 严格解码快照；任何结构异常返回 null（调用方回退分桶/KV，绝不把坏快照当 clean）。 */
function parseV4Ranges(value: unknown): FlatV4Range[] | null {
  if (!Array.isArray(value)) return null;
  const v4: FlatV4Range[] = [];
  let prevEnd = -1;
  for (const item of value as unknown[]) {
    if (!Array.isArray(item) || item.length !== 3) return null;
    const [start, end, mask] = item as unknown[];
    if (!isFiniteNumber(start) || !isFiniteNumber(end) || !isFiniteNumber(mask)) return null;
    if (start < 0 || end > 0xffffffff || start > end || start <= prevEnd) return null;
    prevEnd = end;
    v4.push([start, end, mask]);
  }
  return v4;
}

function parseV6Ranges(value: unknown): FlatV6Range[] | null {
  if (!Array.isArray(value)) return null;
  const v6: FlatV6Range[] = [];
  let prevEnd = "";
  for (const item of value as unknown[]) {
    if (!Array.isArray(item) || item.length !== 3) return null;
    const [start, end, mask] = item as unknown[];
    if (typeof start !== "string" || typeof end !== "string" || !isFiniteNumber(mask)) return null;
    if (!/^[0-9a-f]{32}$/.test(start) || !/^[0-9a-f]{32}$/.test(end) || start > end || start <= prevEnd) return null;
    prevEnd = end;
    v6.push([start, end, mask]);
  }
  return v6;
}

function parseFlatAsn(value: unknown): { hosting: number[]; vpn: number[] } | null {
  if (!value || typeof value !== "object") return null;
  const asnObj = value as { hosting?: unknown; vpn?: unknown };
  const isAsnList = (value: unknown): value is number[] =>
    Array.isArray(value) && value.every((n) => typeof n === "number" && Number.isSafeInteger(n) && n > 0);
  if (!isAsnList(asnObj.hosting) || !isAsnList(asnObj.vpn)) return null;
  return { hosting: asnObj.hosting, vpn: asnObj.vpn };
}

export function decodeFlatSnapshot(raw: string | null | undefined): FlatIpSnapshot | null {
  if (typeof raw !== "string" || raw.length < 2) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  const header = parseFlatHeader(obj);
  if (!header) return null;
  const attrs = parseFlatAttrs(obj.attrs);
  if (!attrs) return null;
  const v4 = parseV4Ranges(obj.v4);
  if (!v4) return null;
  const v6 = parseV6Ranges(obj.v6);
  if (!v6) return null;
  const asn = parseFlatAsn(obj.asn);
  if (!asn) return null;
  return {
    v: IPDB_FLAT_SCHEMA_VERSION,
    generation: header.generation,
    builtAt: header.builtAt,
    attrs,
    v4,
    v6,
    asn,
    ...(obj.stats && typeof obj.stats === "object" ? { stats: obj.stats as FlatIpSnapshot["stats"] } : {}),
  };
}

function parseFlatHeader(obj: Record<string, unknown>): { generation: string; builtAt: string } | null {
  if (obj.v !== IPDB_FLAT_SCHEMA_VERSION) return null;
  if (typeof obj.generation !== "string" || !obj.generation) return null;
  if (typeof obj.builtAt !== "string") return null;
  return { generation: obj.generation, builtAt: obj.builtAt };
}

function parseFlatAttrs(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_FLAT_ATTRS) return null;
  if (!value.every((a) => typeof a === "string" && a.includes("|"))) return null;
  return value as string[];
}

function maskToHits(snapshot: FlatIpSnapshot, mask: number): IpReputationHit[] {
  if (!mask) return [];
  const hits: IpReputationHit[] = [];
  const limit = Math.min(snapshot.attrs.length, MAX_FLAT_ATTRS);
  for (let i = 0; i < limit; i += 1) {
    if ((mask & (1 << i)) === 0) continue;
    const parts = snapshot.attrs[i].split("|");
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) continue;
    if (!(IP_REPUTATION_CLASSES as readonly string[]).includes(parts[0])) continue;
    hits.push({ class: parts[0] as IpReputationClass, reason: parts[1], source: parts[2] });
  }
  return hits;
}

/** 在快照里二分匹配一个 IP 的全部 CIDR 命中（不读 ASN；透明兼容 v3 JSON 与 v4 二进制）。 */
export function matchFlatSnapshot(snapshot: AnyFlatIpSnapshot, ip: string): IpReputationHit[] {
  if (snapshot.v === 4) return matchFlatBinarySnapshot(snapshot, ip);
  const normalized = normalizeIp(ip);
  if (!normalized) return [];
  if (!normalized.v6) {
    const target = v4Int(normalized.v4);
    if (target === null) return [];
    let lo = 0;
    let hi = snapshot.v4.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const range = snapshot.v4[mid];
      if (target < range[0]) hi = mid - 1;
      else if (target > range[1]) lo = mid + 1;
      else return maskToHits(snapshot, range[2]);
    }
    return [];
  }
  const target = normalized.hex;
  let lo = 0;
  let hi = snapshot.v6.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const range = snapshot.v6[mid];
    if (target < range[0]) hi = mid - 1;
    else if (target > range[1]) lo = mid + 1;
    else return maskToHits(snapshot, range[2]);
  }
  return [];
}

function asnNumber(value: number | string | null | undefined): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? value : null;
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/^AS/i, "");
  if (!/^\d{1,10}$/.test(text)) return null;
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export interface ClassifyFlatIpInput {
  snapshot: AnyFlatIpSnapshot;
  ip: string;
  asn?: number | string | null;
  settings: IpReputationSettings;
  trustedIp?: boolean;
  trustedAsn?: boolean;
  /** 可选 ASN 名单覆盖（Flagship 最新名单）；未传/代际不匹配用快照内 ASN。 */
  asnLists?: { generation: string; hosting: number[]; vpn: number[] } | null;
}

/**
 * 用扁平快照完成一次 IP 信誉分类。
 * 语义与 ip-reputation.ts 的 classifyIp 对齐：trust 优先；CIDR 命中 + ASN 命中合并；最严重 class 胜出。
 */
export function classifyFlatIp(input: ClassifyFlatIpInput): IpReputation {
  const { snapshot, settings } = input;
  if (settings.useTrustedLists && (input.trustedIp || input.trustedAsn)) {
    return summarizeIpReputation([], settings, true);
  }
  const hasIp = Boolean(normalizeIp(input.ip));
  if (!hasIp) return emptyIpReputation();
  const hits = matchFlatSnapshot(snapshot, input.ip);
  const asn = asnNumber(input.asn);
  if (asn !== null) {
    const lists = input.asnLists && input.asnLists.generation === snapshot.generation ? input.asnLists : snapshot.asn;
    if (lists.vpn.includes(asn)) hits.push({ class: "vpn", reason: "vpn:asn", source: "iplogs-vpn-asns" });
    if (lists.hosting.includes(asn))
      hits.push({ class: "hosting", reason: "dc:asn", source: "iplogs-datacenter-asns" });
  }
  return summarizeIpReputation(hits, settings);
}
