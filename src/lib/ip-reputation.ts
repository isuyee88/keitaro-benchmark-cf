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
}

function asnNumber(value: number | string | null | undefined): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? value : null;
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/^AS/i, "");
  if (!/^\d{1,10}$/.test(text)) return null;
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * 分类一个 IP。顺序：信任 → 索引命中（桶内逐条）→ ASN 集合。
 * 任何读取异常或非法 IP 都返回 unclassified，且 proxy=false、score=0。
 */
export async function classifyIp(input: ClassifyIpInput): Promise<IpReputation> {
  const normalized = normalizeIp(input.ip);
  if (!normalized) return emptyIpReputation();

  if (input.settings.useTrustedLists && (input.trustedIp || input.trustedAsn)) {
    return summarizeIpReputation([], input.settings, true);
  }

  let entries: IpIndexEntry[] | null;
  try {
    entries = normalized.v6 ? await input.reader.v6(normalized.bucket) : await input.reader.v4(normalized.bucket);
  } catch {
    return emptyIpReputation();
  }
  if (entries === null) return emptyIpReputation();

  const hits: IpReputationHit[] = [];
  for (const entry of entries) {
    const matched = normalized.v6 ? ipv6Matches(normalized.hex, entry) : ipv4Matches(normalized.v4, entry);
    if (matched) hits.push({ class: entry.c, reason: entry.r, source: entry.s });
  }

  const asn = asnNumber(input.asn);
  if (asn !== null) {
    const [hosting, vpn] = await Promise.all([
      input.reader.asn("hosting").catch(() => null),
      input.reader.asn("vpn").catch(() => null),
    ]);
    if (vpn?.includes(asn)) hits.push({ class: "vpn", reason: "vpn:asn", source: "iplogs-vpn-asns" });
    if (hosting?.includes(asn)) hits.push({ class: "hosting", reason: "dc:asn", source: "iplogs-datacenter-asns" });
  }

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
