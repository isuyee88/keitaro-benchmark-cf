// bot-evidence.ts —— #304 阶段1 影子期：request.cf「可解释 Bot 证据」纯函数。
// 目标：把 request.cf 原生字段 + 既有名单（UA/IP/ASN）映射为 bot_reason[] + bot_score，
// 供 AE blob 与 ClickContextShard 影子观察。
//
// 契约：
//  - 只观察，绝不改 isBot 布尔（isBot 仍由 click.ts 的 isLikelyBot || isConfiguredBot 决定）。
//  - bot_reason[] 每个元素对应一条具体证据（token），非单一布尔。
//  - bot_score 是确定函数：相同输入必得相同分数（供影子期误报分布校准）。
//  - 阈值一律标 [design-decision-needed]：影子期只观察，正式拦截阈值由 #304 阶段2 用误报分布定。
import { isLikelyBot } from "./dimensions";
import { asnInList, ipMatchesList } from "./runtime-settings";

/** 内置数据中心/托管 ASN 起点清单（影子观察用，非拦截）。
 * [design-decision-needed]：生产完整清单应由 Radar `/radar/entities/asns/botnet_threat_feed`
 * + 企业订阅导出维护；此处为常见云/托管提供商的保守起点，仅作观察收集命中率，不用于拒绝。 */
export const BUILTIN_DATACENTER_ASNS: readonly number[] = [
  16509, // Amazon AWS (global)
  14618, // Amazon AWS (us-east-1)
  15169, // Google LLC / Google Cloud
  8075, // Microsoft / Azure
  14061, // DigitalOcean
  16276, // OVH SAS
  24940, // Hetzner Online
  63949, // Linode (Akamai Connected Cloud)
  20473, // Vultr / Choopa
  51167, // Contabo
  45102, // Alibaba US
  26496, // GoDaddy (AS-26496-GOADDY)
];

const TRUST_REASON = "trust:excluded";

/** 影子观察权重（相对严重程度）。值=设计决策，仅用于可能性排序与得分展示，不触发拦截。
 * [design-decision-needed]：阶段2 阈值与实际误报分布校准后取代。 */
const REASON_WEIGHTS: Record<string, number> = {
  verified_bot: 100,
  "bm_score:lt30": 60,
  "client_trust_score:lt30": 50,
  "list:ip": 40,
  datacenter_asn: 40,
  empty_ua: 35,
  "list:ua": 30,
  "tls_version:lt12": 30,
  "heuristic:ua": 25,
  "heuristic:headless_ua": 20,
  "http:http10": 15,
  "rtt_anomaly:lt2ms": 10,
};

/** 名单类设置投影（与 settings.BotSettings 结构一致；独立接口避免本模块与存储层耦合）。 */
export interface BotEvidenceSettings {
  emptyUaAsBot: boolean;
  enableUserAgentList: boolean;
  extraSignatures: string;
  enableIpList: boolean;
  extraIpList: string;
  enableDatacenterAsnList: boolean;
  customAsnList: string;
  enableTrustedBotList: boolean;
  trustedAsnList: string;
  trustedIpList: string;
}

/** request.cf 已投影/可得的证据源（取自 ClickRequestContext 投影字段子集）。 */
export interface BotEvidenceSource {
  ua: string;
  ip: string;
  asn?: string | number;
  verifiedBotCategory?: string;
  botScore?: number; // botManagement.score
  botVerified?: boolean; // botManagement.verifiedBot
  clientTrustScore?: number; // clientTrustScore（Enterprise/Bot Mgmt 缓存期可空）
  tlsVersion?: string;
  clientTcpRtt?: number;
  httpProtocol?: string;
  clientAcceptEncoding?: string;
  acceptLanguageHeader?: string;
}

export interface BotEvidence {
  /** 命中证据 token 清单（每元素一具体证据）。顺序：verified 最前，其余权重降序、同权字典序。 */
  reasons: readonly string[];
  /** 影子观察分 0..100；越高越像 bot。不驱动任何拦截。 */
  score: number;
  /** Cloudflare 判定 verified bot（决定性，不计 cost 归 #135，非本阶段承诺）。 */
  verifiedBot: boolean;
  /** 命中信任 ASN/IP 排除名单（优先级高于名单拒绝；只影响观察理由，不改 isBot）。 */
  trusted: boolean;
}

function tlsLessThan12(version: string | undefined): boolean {
  if (!version) return false;
  if (/^TLSv1\.0$/i.test(version)) return true;
  if (/^TLSv1$/i.test(version)) return true;
  if (/^TLSv1\.1$/i.test(version)) return true;
  if (
    version.toLowerCase().startsWith("TLSv1") &&
    !version.toLowerCase().startsWith("TLSv1.2") &&
    !version.toLowerCase().startsWith("TLSv1.3")
  )
    return true;
  return false;
}

function normaliseAsn(asn: string | number | undefined): number | null {
  if (asn === undefined || asn === null || asn === "") return null;
  const n = typeof asn === "number" ? asn : Number(asn);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function weightOf(reason: string): number {
  for (const [prefix, weight] of Object.entries(REASON_WEIGHTS)) {
    if (reason === prefix) return weight;
    if (reason.startsWith(prefix + ":")) return weight;
  }
  return 0;
}

/** 确定排序：verified 最前，其余按权重降序、同权字典序。 */
function sortReasons(reasons: readonly string[]): string[] {
  return [...reasons].sort((a, b) => {
    const av = weightOf(a);
    const bv = weightOf(b);
    if (bv !== av) return bv - av;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

/**
 * 计算影子 Bot 证据。纯函数、不抛错。
 * verified_bot 决定性 → 只保留该理由并 score=100；否则收集原生 cf 与名单证据。
 * 信任 ASN/IP 排除优先于名单拒绝：命中信任则抑制 empty_ua/list:ua/list:ip/datacenter_asn，
 * 保留 request 原生 cf 证据（那非「名单拒绝」，且 Cloudflare 决定性证据不受信任名单覆盖）。
 */
export function evaluateBotEvidence(source: BotEvidenceSource, settings: BotEvidenceSettings): BotEvidence {
  const byName = new Set<string>();
  const builtinDc = new Set(BUILTIN_DATACENTER_ASNS);
  const asn = normaliseAsn(source.asn);

  const verified = Boolean((source.verifiedBotCategory ?? "").trim() || source.botVerified === true);

  if (verified) {
    byName.add("verified_bot");
  } else {
    // —— request 原生证据（非名单）——
    if (source.botScore !== undefined && source.botScore < 30) byName.add("bm_score:lt30");
    if (source.clientTrustScore !== undefined && source.clientTrustScore < 30) byName.add("client_trust_score:lt30");
    if (tlsLessThan12(source.tlsVersion)) byName.add("tls_version:lt12");
    if (source.httpProtocol === "HTTP/1.0") byName.add("http:http10");
    if (source.clientTcpRtt !== undefined && source.clientTcpRtt < 2) byName.add("rtt_anomaly:lt2ms");
    if (!(source.acceptLanguageHeader ?? "").trim() && !(source.clientAcceptEncoding ?? "").trim())
      byName.add("heuristic:headless_ua");

    // —— UA/名单证据（与 isConfiguredBot 语义对齐）——
    if (isLikelyBot(source.ua)) byName.add("heuristic:ua");
    if (settings.emptyUaAsBot && !source.ua.trim()) byName.add("empty_ua");
    if (settings.enableUserAgentList && source.ua) {
      const haystack = source.ua.toLowerCase();
      for (const line of settings.extraSignatures.split(/\r?\n/)) {
        const sig = line.trim().toLowerCase();
        if (sig && haystack.includes(sig)) {
          byName.add("list:ua");
          break;
        }
      }
    }
    if (settings.enableIpList && source.ip && ipMatchesList(source.ip, settings.extraIpList)) byName.add("list:ip");
    if (
      settings.enableDatacenterAsnList &&
      asn !== null &&
      (builtinDc.has(asn) || asnInList(asn, settings.customAsnList))
    )
      byName.add(`datacenter_asn:${asn}`);
  }

  // —— 信任 ASN/IP 排除优先于名单拒绝 ——
  let trusted = false;
  if (settings.enableTrustedBotList) {
    if (asn !== null && asnInList(asn, settings.trustedAsnList)) trusted = true;
    if (source.ip && settings.trustedIpList && ipMatchesList(source.ip, settings.trustedIpList)) trusted = true;
  }
  // 被信任来源不应计入任何 Bot 正向证据；唯一例外是 Cloudflare 决定性 verified（不受信任清单覆盖）。
  if (trusted && !verified) {
    for (const reason of [...byName]) byName.delete(reason);
  }
  if (trusted && byName.size === 0) byName.add(TRUST_REASON);

  const reasons = sortReasons([...byName]);
  const rawScore = verified ? 100 : reasons.reduce((acc, reason) => acc + weightOf(reason), 0);
  return {
    reasons,
    score: Math.min(100, Math.max(0, rawScore)),
    verifiedBot: verified,
    trusted,
  };
}
