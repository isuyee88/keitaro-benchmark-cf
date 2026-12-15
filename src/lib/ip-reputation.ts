// ip-reputation.ts —— IP 信誉分类器：IP/CIDR 桶 + ASN 集合 → IpReputation。
// 纯依赖注入（索引读取器由调用方提供），便于 fixture 单测；读取失败返回 unclassified（fail-open）。
import {
  emptyIpReputation,
  summarizeIpReputation,
  type IpReputation,
  type IpReputationHit,
  type IpReputationSettings,
} from "../../shared/ip-reputation";
import { ipv4Matches, ipv6Matches, normalizeIp, type IpIndexEntry } from "./ip-reputation-index";

export interface IpIndexReader {
  /** null = 索引不可用（缺代际/读失败）；[] = 该桶确实为空。 */
  v4(bucket: string): Promise<IpIndexEntry[] | null>;
  v6(bucket: string): Promise<IpIndexEntry[] | null>;
  asn(kind: "hosting" | "vpn"): Promise<number[] | null>;
}

export interface ClassifyIpInput {
  ip: string;
  asn?: number | string | null;
  settings: IpReputationSettings;
  reader: IpIndexReader;
  /** 信任名单判定（由调用方按 bots 设置计算；settings.useTrustedLists=false 时忽略）。 */
  trustedIp?: boolean;
  trustedAsn?: boolean;
  /**
   * ASN 先行名单（由 Flagship/KV 解析后传入）。
   * 提供时优先用本名单判定 hosting/vpn，替代读 reader.asn（KV 路径），
   * 但**桶仍照常读**——ASN 命中不等同于覆盖更严重标签，最终结果由最严重者胜出。
   * null/undefined = 不启用先行（回到 reader.asn 现状）。
   */
  asnLists?: { hosting: number[]; vpn: number[]; generation: string } | null;
}

function asnNumber(value: number | string | null | undefined): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? value : null;
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/^AS/i, "");
  if (!/^\d{1,10}$/.test(text)) return null;
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/** 信任名单命中：直接信任态（不做索引/ASN 查询）。 */
function trustedReputation(input: ClassifyIpInput): IpReputation | null {
  if (!input.settings.useTrustedLists || (!input.trustedIp && !input.trustedAsn)) return null;
  return summarizeIpReputation([], input.settings, true);
}

/** 索引桶读取；缺失/异常一律 null（调用方退化为 unclassified）。 */
async function fetchIndexEntries(
  reader: ClassifyIpInput["reader"],
  normalized: NonNullable<ReturnType<typeof normalizeIp>>,
): Promise<IpIndexEntry[] | null> {
  try {
    return normalized.v6 ? await reader.v6(normalized.bucket) : await reader.v4(normalized.bucket);
  } catch {
    return null;
  }
}

/** 桶内逐条匹配命中项。 */
function collectEntryHits(
  entries: readonly IpIndexEntry[],
  normalized: NonNullable<ReturnType<typeof normalizeIp>>,
): IpReputationHit[] {
  const hits: IpReputationHit[] = [];
  for (const entry of entries) {
    const matched = normalized.v6 ? ipv6Matches(normalized.hex, entry) : ipv4Matches(normalized.v4, entry);
    if (matched) hits.push({ class: entry.c, reason: entry.r, source: entry.s });
  }
  return hits;
}

/**
 * ASN 集合命中：优先用调用方传入的 asnLists（Flagship 先行名单），否则回退 reader.asn
 * （hosting + vpn 两源并发读取，单源失败忽略）。
 */
async function collectAsnHits(input: ClassifyIpInput, asn: number | null): Promise<IpReputationHit[]> {
  if (asn === null) return [];
  let hosting: number[] | null;
  let vpn: number[] | null;
  if (input.asnLists) {
    hosting = input.asnLists.hosting;
    vpn = input.asnLists.vpn;
  } else {
    [hosting, vpn] = await Promise.all([
      input.reader.asn("hosting").catch(() => null),
      input.reader.asn("vpn").catch(() => null),
    ]);
  }
  const hits: IpReputationHit[] = [];
  if (vpn?.includes(asn)) hits.push({ class: "vpn", reason: "vpn:asn", source: "iplogs-vpn-asns" });
  if (hosting?.includes(asn)) hits.push({ class: "hosting", reason: "dc:asn", source: "iplogs-datacenter-asns" });
  return hits;
}

/**
 * 分类一个 IP。顺序：信任 → 索引命中（桶内逐条）→ ASN 集合（asnLists 优先，否则 reader.asn）。
 * ASN 命中不跳过桶读：桶更严重标签（tor/abuse）优先于 ASN hosting/vpn，避免 ASN 先行吞掉覆盖。
 * 任何读取异常或非法 IP 都返回 unclassified，且 proxy=false、score=0。
 */
export async function classifyIp(input: ClassifyIpInput): Promise<IpReputation> {
  const normalized = normalizeIp(input.ip);
  if (!normalized) return emptyIpReputation();
  const trusted = trustedReputation(input);
  if (trusted) return trusted;
  const entries = await fetchIndexEntries(input.reader, normalized);
  if (!entries) return emptyIpReputation();
  const hits = collectEntryHits(entries, normalized);
  hits.push(...(await collectAsnHits(input, asnNumber(input.asn))));
  return summarizeIpReputation(hits, input.settings);
}

/** 把分类结果投影为请求上下文字段（与 bot_reason 同风格）。 */
export function ipReputationContext(reputation: IpReputation): Record<string, unknown> {
  return {
    ip_class: reputation.ipClass,
    ip_proxy: reputation.proxy,
    ip_score: reputation.score,
    ...(reputation.reasons.length ? { ip_reason: reputation.reasons } : {}),
    ...(reputation.sources.length ? { ip_src: reputation.sources } : {}),
    ...(reputation.trust ? { ip_trust: true } : {}),
  };
}
