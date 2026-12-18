// ip-reputation-index.ts —— 把原始 IP/CIDR/ASN 数据编译成 KV 分桶索引（纯函数，便于单测）。
// 桶：IPv4 按首字节（256 桶）；IPv6 按前 32 位（实测 AWS 242 桶）。ASN 两个小集合单独存。
// 目录里 tor-relays / vpn-providers 是上下文数据，不含可逐 IP 匹配的完整列表，刻意不编译。
import * as ipaddr from "ipaddr.js";
import { splitCsvRow } from "../../shared/ip-db-sources";
import type { IpReputationClass } from "../../shared/ip-reputation";

export interface IpIndexEntry {
  /** IPv4 点分网络地址；IPv6 为 32 位十六进制（无冒号）。 */
  n: string;
  /** 前缀长度。 */
  b: number;
  c: IpReputationClass;
  /** 原因 token（见 shared/ip-reputation）。 */
  r: string;
  /** 来源 id（目录 id）。 */
  s: string;
}

export interface IpIndexBucket {
  v: 2;
  e: IpIndexEntry[];
}

export interface BuiltIpIndex {
  v4: Map<string, IpIndexEntry[]>;
  v6: Map<string, IpIndexEntry[]>;
  asn: { hosting: number[]; vpn: number[]; mobileCarrier: Record<string, string> };
  counts: Record<string, number>;
  /** IPv6 前缀短于 /32 的条目：当前分桶只覆盖自身 /32，显式跳过并计数（不静默漏判）。 */
  omittedShortV6: number;
}

interface SourceRule {
  class: IpReputationClass;
  reason: string;
  parse: (body: string) => string[];
}

const ACTIVE = "1";

function lines(body: string, opts: { comment?: string; header?: boolean } = {}): string[] {
  let out = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const comment = opts.comment;
  if (comment) out = out.filter((line) => !line.startsWith(comment));
  if (opts.header && out.length) out = out.slice(1);
  return out;
}

function csvColumn(body: string, index: number, activeColumn?: number, header = true): string[] {
  const rows = lines(body, { header });
  return rows
    .map((row) => splitCsvRow(row))
    .filter((cells) => (activeColumn === undefined ? true : cells[activeColumn]?.trim() === ACTIVE))
    .map((cells) => (cells[index] ?? "").trim())
    .filter(Boolean);
}

function mullvadIps(body: string): string[] {
  const rows = lines(body, { header: true });
  const out: string[] = [];
  for (const row of rows) {
    const cells = splitCsvRow(row);
    if (cells[8]?.trim() !== ACTIVE) continue;
    for (const cell of [cells[4], cells[5]]) {
      const value = (cell ?? "").trim();
      if (value) out.push(value);
    }
  }
  return out;
}

function jsonPrefixes(body: string): string[] {
  const parsed = JSON.parse(body) as { prefixes?: Array<Record<string, unknown>> };
  const out: string[] = [];
  for (const prefix of parsed.prefixes ?? []) {
    for (const key of ["ip_prefix", "ipv4Prefix", "ipv6Prefix", "ipv6_prefix"]) {
      const value = prefix[key];
      if (typeof value === "string" && value) out.push(value);
    }
  }
  return out;
}

function oracleCidrs(body: string): string[] {
  const parsed = JSON.parse(body) as { regions?: Array<{ cidrs?: unknown }> };
  const out: string[] = [];
  for (const region of parsed.regions ?? []) {
    if (!Array.isArray(region.cidrs)) continue;
    for (const item of region.cidrs) {
      // 上游当前形状是 { cidr, tags }；旧样本仍是裸字符串，两者都接受。
      if (typeof item === "string" && item) out.push(item);
      else if (item && typeof item === "object" && typeof (item as { cidr?: unknown }).cidr === "string")
        out.push((item as { cidr: string }).cidr);
    }
  }
  return out;
}

function fastlyAddresses(body: string): string[] {
  const parsed = JSON.parse(body) as { addresses?: unknown; ipv6_addresses?: unknown };
  const out: string[] = [];
  for (const key of ["addresses", "ipv6_addresses"] as const) {
    const value = parsed[key];
    if (Array.isArray(value)) for (const item of value) if (typeof item === "string" && item) out.push(item);
  }
  return out;
}

/** 目录源 → 分类/原因/解析器。未列出的源不参与逐 IP 索引。 */
const SOURCE_RULES: Record<string, SourceRule> = {
  "iplogs-tor-exits": {
    class: "tor",
    reason: "tor:exit",
    parse: (body) => csvColumn(body, 0),
  },
  "iplogs-mullvad-relays": {
    class: "vpn",
    reason: "vpn:mullvad",
    parse: mullvadIps,
  },
  "iplogs-firehol-abusers": {
    class: "abuse",
    reason: "abuse:firehol",
    parse: (body) => lines(body, { comment: "#" }),
  },
  "iplogs-spamhaus-drop": {
    class: "abuse",
    reason: "abuse:spamhaus",
    // 实测行格式：`1.10.16.0/20 ; SBL256894`，注释也用 `;`。
    parse: (body) =>
      lines(body, { comment: ";" })
        .map((line) => line.split(";")[0]?.trim() ?? "")
        .filter(Boolean),
  },
  "aws-ip-ranges": {
    class: "hosting",
    reason: "dc:aws",
    parse: (body) => {
      const parsed = JSON.parse(body) as {
        prefixes?: Array<{ ip_prefix?: string }>;
        ipv6_prefixes?: Array<{ ipv6_prefix?: string }>;
      };
      const out: string[] = [];
      for (const prefix of parsed.prefixes ?? []) if (prefix.ip_prefix) out.push(prefix.ip_prefix);
      for (const prefix of parsed.ipv6_prefixes ?? []) if (prefix.ipv6_prefix) out.push(prefix.ipv6_prefix);
      return out;
    },
  },
  "gcp-cloud-ranges": { class: "hosting", reason: "dc:gcp", parse: jsonPrefixes },
  "cloudflare-ips-v4": { class: "hosting", reason: "dc:cloudflare", parse: (body) => lines(body) },
  "cloudflare-ips-v6": { class: "hosting", reason: "dc:cloudflare", parse: (body) => lines(body) },
  "digitalocean-ranges": {
    class: "hosting",
    reason: "dc:digitalocean",
    parse: (body) => csvColumn(body, 0, undefined, false),
  },
  "oracle-cloud-ranges": { class: "hosting", reason: "dc:oracle", parse: oracleCidrs },
  "fastly-ranges": { class: "hosting", reason: "dc:fastly", parse: fastlyAddresses },
};

/** ASN 目录：仅两个 CSV（首列 AS<number>）。 */
const ASN_SOURCES: Record<string, "hosting" | "vpn"> = {
  "iplogs-datacenter-asns": "hosting",
  "iplogs-vpn-asns": "vpn",
};

/** 参与索引编译的目录源（CIDR/IP + ASN）；用于“启用了源却编译出 0 条”的安全闸门。 */
export const IP_INDEX_SOURCE_IDS: readonly string[] = [...Object.keys(SOURCE_RULES), ...Object.keys(ASN_SOURCES)];

function ipv4Int(value: string): number | null {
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

function normalizeCidr(value: string): { v6: boolean; network: string; bits: number } | null {
  try {
    // 名单里允许裸 IP；ipaddr.parseCIDR 对无斜杠输入的行为不保证，显式补 /32 或 /128。
    const candidate = value.includes("/") ? value : `${value}/${ipaddr.parse(value).kind() === "ipv6" ? 128 : 32}`;
    const [address, bits] = ipaddr.parseCIDR(candidate);
    if (address.kind() === "ipv4") {
      return { v6: false, network: address.toString(), bits };
    }
    const v6Address = address as ipaddr.IPv6;
    if (v6Address.isIPv4MappedAddress() && bits >= 96) {
      return { v6: false, network: v6Address.toIPv4Address().toString(), bits: bits - 96 };
    }
    const bytes = v6Address.toByteArray();
    return {
      v6: true,
      network: bytes.map((byte) => byte.toString(16).padStart(2, "0")).join(""),
      bits,
    };
  } catch {
    return null;
  }
}

function v4Bucket(network: string): string {
  return network.split(".")[0] ?? "0";
}

function v6Bucket(hex: string): string {
  return hex.slice(0, 8);
}

function pushEntry(map: Map<string, IpIndexEntry[]>, bucket: string, entry: IpIndexEntry): void {
  const list = map.get(bucket);
  if (list) list.push(entry);
  else map.set(bucket, [entry]);
}

export function bucketKeyV4(bucket: string): string {
  return `ipdb:idx:v4:${bucket}`;
}

export function bucketKeyV6(bucket: string): string {
  return `ipdb:idx:v6:${bucket}`;
}

export function parseAsnTokens(body: string): number[] {
  const out: number[] = [];
  for (const row of lines(body, { header: true })) {
    const token = (row.split(",")[0] ?? "").trim();
    const match = /^AS(\d{1,10})$/i.exec(token);
    if (!match) continue;
    const asn = Number(match[1]);
    if (Number.isSafeInteger(asn) && asn > 0) out.push(asn);
  }
  return [...new Set(out)];
}

const MOBILE_CARRIER_KEYWORDS =
  /\b(mobile|cellular|wireless|telecom|telekom|vodafone|t-mobile|verizon|at&t|sprint|orange|movistar|claro|telcel|docomo|kddi|softbank|rakuten|china mobile|china unicom|china telecom|singtel|starhub|m1|ais|dtac|true|telkomsel|indosat|xl axiata|smartfren|globe|smart|telstra|optus|bell mobility|rogers wireless|telus|telefonica|o2|three|ee|swisscom|bouygues|sfr|free mobile|tim|wind tre|kpn|proximus|mts|beeline|megafon|tele2|kyivstar|lifecell|turkcell|etisalat|du|stc|mobily|zain|ooredoo|mtn|airtel|jio|reliance|bsnl|safaricom)\b/i;
const HOSTING_EXCLUDE_KEYWORDS = /\b(cloud|hosting|server|datacenter|data center|vps|dedicated|cdn|colocation)\b/i;

export function parseMobileCarrierAsns(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of lines(body, { header: true })) {
    const cells = splitCsvRow(row);
    const rawAsn = (cells[0] ?? "").trim().replace(/^AS/i, "");
    if (!/^\d{1,10}$/.test(rawAsn)) continue;
    const asn = Number(rawAsn);
    if (!Number.isSafeInteger(asn) || asn <= 0) continue;
    const desc = (cells[2] ?? "").trim();
    if (!desc) continue;
    if (!MOBILE_CARRIER_KEYWORDS.test(desc) || HOSTING_EXCLUDE_KEYWORDS.test(desc)) continue;
    out[String(asn)] = desc.slice(0, 128);
  }
  return out;
}

/** 单个启用源：逐值归一、短 v6 跳过、按桶加入 v4/v6 索引；返回新增数与短 v6 跳过数。 */
function indexSourceValues(
  values: readonly string[],
  rule: SourceRule,
  id: string,
  v4: Map<string, IpIndexEntry[]>,
  v6: Map<string, IpIndexEntry[]>,
): { added: number; omitted: number } {
  let added = 0;
  let omitted = 0;
  for (const value of values) {
    const normalized = normalizeCidr(value.trim());
    if (!normalized) continue;
    if (normalized.v6 && normalized.bits < 32) {
      omitted += 1;
      continue;
    }
    const entry: IpIndexEntry = { n: normalized.network, b: normalized.bits, c: rule.class, r: rule.reason, s: id };
    if (normalized.v6) pushEntry(v6, v6Bucket(normalized.network), entry);
    else pushEntry(v4, v4Bucket(normalized.network), entry);
    added += 1;
  }
  return { added, omitted };
}

/** ASN 来源（hosting/vpn）合并去重并记账。 */
function mergeAsnSources(
  raw: ReadonlyMap<string, string>,
  enabledIds: readonly string[],
  asn: { hosting: number[]; vpn: number[]; mobileCarrier: Record<string, string> },
  counts: Record<string, number>,
): void {
  for (const [id, kind] of Object.entries(ASN_SOURCES)) {
    if (!enabledIds.includes(id)) continue;
    const body = raw.get(id);
    if (!body) continue;
    try {
      const list = parseAsnTokens(body);
      if (!list.length) continue;
      asn[kind] = [...new Set([...asn[kind], ...list])];
      counts[id] = (counts[id] ?? 0) + list.length;
    } catch {
      // 单源坏文件跳过。
    }
  }
}

/** 移动运营商 ASN → 展示名映射（非空才生效并记账）。 */
function mergeMobileCarriers(
  raw: ReadonlyMap<string, string>,
  enabledIds: readonly string[],
  asn: { hosting: number[]; vpn: number[]; mobileCarrier: Record<string, string> },
  counts: Record<string, number>,
): void {
  if (!enabledIds.includes("mobile-carrier-asns")) return;
  const body = raw.get("mobile-carrier-asns");
  if (!body) return;
  try {
    const carriers = parseMobileCarrierAsns(body);
    const carrierCount = Object.keys(carriers).length;
    if (carrierCount > 0) {
      asn.mobileCarrier = carriers;
      counts["mobile-carrier-asns"] = carrierCount;
    }
  } catch {
    // 单源坏文件跳过。
  }
}

/**
 * 编译启用源的原始文件。未知/未列出的源忽略；单源解析失败只跳过该源（不拖垮整轮）。
 * 返回的 Map 只含非空桶。
 */
export function buildIpIndex(raw: ReadonlyMap<string, string>, enabledIds: readonly string[]): BuiltIpIndex {
  const v4 = new Map<string, IpIndexEntry[]>();
  const v6 = new Map<string, IpIndexEntry[]>();
  const asn = { hosting: [] as number[], vpn: [] as number[], mobileCarrier: {} as Record<string, string> };
  const counts: Record<string, number> = {};
  let omittedShortV6 = 0;

  for (const id of enabledIds) {
    const body = raw.get(id);
    if (!body) continue;
    const rule = SOURCE_RULES[id];
    if (!rule) continue;
    let values: string[];
    try {
      values = rule.parse(body);
    } catch {
      continue;
    }
    const result = indexSourceValues(values, rule, id, v4, v6);
    omittedShortV6 += result.omitted;
    if (result.added > 0) counts[id] = (counts[id] ?? 0) + result.added;
  }

  mergeAsnSources(raw, enabledIds, asn, counts);
  mergeMobileCarriers(raw, enabledIds, asn, counts);

  return { v4, v6, asn, counts, omittedShortV6 };
}

export function serializeBucket(entries: readonly IpIndexEntry[]): string {
  const bucket: IpIndexBucket = { v: 2, e: [...entries] };
  return JSON.stringify(bucket);
}

export function parseBucket(value: string | null | undefined): IpIndexEntry[] {
  return decodeBucket(value).value;
}

export function decodeBucket(value: string | null | undefined): {
  value: IpIndexEntry[];
  outcome: "value" | "empty" | "error";
} {
  if (value == null || value === "[]") return { value: [], outcome: "empty" };
  try {
    const parsed = JSON.parse(value) as Partial<IpIndexBucket>;
    if (parsed.v !== 2 || !Array.isArray(parsed.e)) return { value: [], outcome: "error" };
    const entries = parsed.e.filter(
      (entry): entry is IpIndexEntry =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as IpIndexEntry).n === "string" &&
        Number.isInteger((entry as IpIndexEntry).b) &&
        typeof (entry as IpIndexEntry).r === "string" &&
        typeof (entry as IpIndexEntry).s === "string",
    );
    return {
      value: entries,
      outcome: entries.length !== parsed.e.length ? "error" : entries.length ? "value" : "empty",
    };
  } catch {
    return { value: [], outcome: "error" };
  }
}

/** IPv4 地址是否落在条目网段内（导出给分类器与单测复用）。 */
export function ipv4Matches(ip: string, entry: IpIndexEntry): boolean {
  if (entry.n.includes(":")) return false;
  const target = ipv4Int(ip);
  const base = ipv4Int(entry.n);
  if (target === null || base === null || entry.b < 0 || entry.b > 32) return false;
  if (entry.b === 0) return true;
  const mask = (0xffffffff << (32 - entry.b)) >>> 0;
  return (target & mask) === (base & mask);
}

/** IPv6 以规范化 128 位十六进制比较；前缀长度非 4 的倍数时按位掩码比较末位。 */
export function ipv6Matches(hex: string, entry: IpIndexEntry): boolean {
  if (entry.n.includes(".")) return false;
  if (entry.n.length !== 32 || hex.length !== 32 || entry.b < 0 || entry.b > 128) return false;
  const nibbles = Math.floor(entry.b / 4);
  if (hex.slice(0, nibbles) !== entry.n.slice(0, nibbles)) return false;
  const remainder = entry.b % 4;
  if (!remainder) return true;
  const mask = (0xf << (4 - remainder)) & 0xf;
  const a = parseInt(hex[nibbles] ?? "0", 16);
  const b = parseInt(entry.n[nibbles] ?? "0", 16);
  return (a & mask) === (b & mask);
}

/** 把任意 IP 规范化为 {v6, v4Int, hex}；非法返回 null。 */
export function normalizeIp(
  ip: string,
): { v6: false; v4: string; bucket: string } | { v6: true; hex: string; bucket: string } | null {
  try {
    const address = ipaddr.process(ip);
    if (address.kind() === "ipv4") {
      const dotted = address.toString();
      return { v6: false, v4: dotted, bucket: v4Bucket(dotted) };
    }
    const hex = address
      .toByteArray()
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    return { v6: true, hex, bucket: v6Bucket(hex) };
  } catch {
    return null;
  }
}
