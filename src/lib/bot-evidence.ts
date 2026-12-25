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
import { matchesConfiguredUa, type BotUaRule } from "../../shared/bot-ua";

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

const BUILTIN_DATACENTER_ASN_SET: ReadonlySet<number> = new Set(BUILTIN_DATACENTER_ASNS);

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
  "client_hints:brand_mismatch": 25,
  hosting_org: 25,
  "heuristic:ua": 25,
  "client_hints:missing": 20,
  "client_hints:version_mismatch": 20,
  "http11:modern_ua": 15,
  "heuristic:headless_ua": 20,
  "http:http10": 15,
  "rtt_anomaly:lt2ms": 10,
};

/** 名单类设置投影（与 settings.BotSettings 结构一致；独立接口避免本模块与存储层耦合）。 */
export interface BotEvidenceSettings {
  emptyUaAsBot: boolean;
  enableUserAgentList: boolean;
  extraSignatures: string;
  uaRules?: readonly BotUaRule[];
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
  clientQuicRtt?: number;
  httpProtocol?: string;
  clientAcceptEncoding?: string;
  acceptLanguageHeader?: string;
  /** request.cf.asOrganization（网络所属组织名）。 */
  asOrganization?: string;
  /** sec-ch-ua 请求头原文（Chromium 在 HTTPS 下默认发送）。 */
  secChUa?: string;
  /**
   * 请求由第三方服务器转发（Click API 断言访客 IP）。此时 TLS/协议/请求头属于转发方，
   * 下列协议一致性规则不适用，避免把客户服务器判成 Bot。
   */
  forwarded?: boolean;
  /** #983：来自 IP 信誉库动态托管 ASN 索引（ipdb:idx:<gen>:asn:hosting），与 BUILTIN_DATACENTER_ASNS 合并匹配。 */
  indexedHostingAsns?: readonly number[] | ReadonlySet<number>;
  /** #983：IP 信誉库已将本次请求的 IP/ASN 分类为 hosting/datacenter（直接复用 ipReputation 判定，无需重复读 KV）。 */
  ipReputationHosting?: boolean;
  /** #1899：点击热路径已计算过的 UA/IP 名单命中结果（避免同一请求内重复扫描 249 条 UA 规则）。 */
  precomputedListMatch?: {
    likelyBot: boolean;
    uaListMatch: boolean;
    ipListMatch: boolean;
  };
}

// 托管/云厂商组织名关键词（与 datacenter_asn 同源，二者只计一次）。
const HOSTING_ORG =
  /\b(hosting|host|cloud|server|servers|datacenter|data center|data-center|vps|colo|colocation)\b|amazon|aws|google cloud|microsoft|azure|digitalocean|ovh|hetzner|linode|akamai|vultr|choopa|contabo|alibaba|aliyun|tencent|oracle|leaseweb|m247|scaleway|upcloud/i;

/** UA 声称的 Chromium 系浏览器主版本；iOS 上的 Chrome/Edge 是 WebKit，不发 Client Hints，返回 null。 */
function chromiumMajor(ua: string): number | null {
  if (/iPhone|iPad|iPod|CriOS|EdgiOS|FxiOS|Firefox\//.test(ua)) return null;
  const match = /(?:Chrome|Chromium)\/(\d+)/.exec(ua);
  return match ? Number(match[1]) : null;
}

/** sec-ch-ua 里 Chromium 品牌的主版本；没有该品牌返回 null。 */
function chromiumBrandMajor(secChUa: string): number | null {
  const match = /"Chromium";\s*v="(\d+)"/i.exec(secChUa);
  return match ? Number(match[1]) : null;
}

function protocolEvidence(source: BotEvidenceSource, add: (reason: string) => void): void {
  if (source.forwarded) return;
  const ua = source.ua;
  const major = chromiumMajor(ua);
  // Client Hints 自 Chromium 89 默认随 HTTPS 请求发送；声称新版 Chromium 却没有 → 多为改 UA 的脚本。
  if (major !== null && major >= 90) {
    const secChUa = (source.secChUa ?? "").trim();
    if (!secChUa) add("client_hints:missing");
    else {
      const brandMajor = chromiumBrandMajor(secChUa);
      if (brandMajor === null) add("client_hints:brand_mismatch");
      else if (Math.abs(brandMajor - major) >= 2) add("client_hints:version_mismatch");
    }
  }
  // 现代浏览器到 Cloudflare 默认走 HTTP/2 或 HTTP/3；HTTP/1.1 多见于 curl/requests 等脚本（也可能是企业代理）。
  const modernBrowser = (major !== null && major >= 90) || /Firefox\/\d+|Version\/\d+[\d.]* .*Safari\//.test(ua);
  if (source.httpProtocol === "HTTP/1.1" && modernBrowser) add("http11:modern_ua");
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
 * 有效网络 RTT（ms）：
 * - HTTP/3 走 UDP/QUIC，Cloudflare 把 clientTcpRtt 填为 0（不适用/未测量），真实延迟在 clientQuicRtt；
 * - 任何协议下 0 均代表「未测量/无 TCP 握手」，绝不等于 0ms 真实延迟，只有 >0 才视为有效物理观测。
 */
function effectiveClientRtt(source: BotEvidenceSource): number | null {
  const isQuic = typeof source.httpProtocol === "string" && source.httpProtocol.toUpperCase().startsWith("HTTP/3");
  const primary = isQuic ? source.clientQuicRtt : source.clientTcpRtt;
  if (typeof primary === "number" && Number.isFinite(primary) && primary > 0) return primary;
  if (
    !isQuic &&
    typeof source.clientQuicRtt === "number" &&
    Number.isFinite(source.clientQuicRtt) &&
    source.clientQuicRtt > 0
  ) {
    return source.clientQuicRtt;
  }
  return null;
}

function inIndexedHostingAsns(asn: number, indexed?: readonly number[] | ReadonlySet<number>): boolean {
  if (!indexed) return false;
  return indexed instanceof Set ? indexed.has(asn) : (indexed as readonly number[]).includes(asn);
}

/** 原生 CF 证据（非名单）：分数、TLS、协议、RTT、头缺失启发式。 */
function collectRequestEvidence(source: BotEvidenceSource, byName: Set<string>): void {
  if (source.botScore !== undefined && source.botScore < 30) byName.add("bm_score:lt30");
  if (source.clientTrustScore !== undefined && source.clientTrustScore < 30) byName.add("client_trust_score:lt30");
  if (tlsLessThan12(source.tlsVersion)) byName.add("tls_version:lt12");
  if (source.httpProtocol === "HTTP/1.0") byName.add("http:http10");
  const rtt = effectiveClientRtt(source);
  if (rtt !== null && rtt < 2) byName.add("rtt_anomaly:lt2ms");
  if (!(source.acceptLanguageHeader ?? "").trim() && !(source.clientAcceptEncoding ?? "").trim())
    byName.add("heuristic:headless_ua");
}

function matchesDatacenterAsn(
  asn: number | null,
  source: BotEvidenceSource,
  builtinDc: ReadonlySet<number>,
  settings: BotEvidenceSettings,
): boolean {
  return (
    settings.enableDatacenterAsnList &&
    asn !== null &&
    (source.ipReputationHosting === true ||
      inIndexedHostingAsns(asn, source.indexedHostingAsns) ||
      builtinDc.has(asn) ||
      asnInList(asn, settings.customAsnList))
  );
}

function resolveListMatch(
  source: BotEvidenceSource,
  settings: BotEvidenceSettings,
): { likelyBot: boolean; uaListMatch: boolean; ipListMatch: boolean } {
  if (source.precomputedListMatch) return source.precomputedListMatch;
  return {
    likelyBot: isLikelyBot(source.ua),
    uaListMatch: matchesConfiguredUa(source.ua, settings),
    ipListMatch: Boolean(settings.enableIpList && source.ip && ipMatchesList(source.ip, settings.extraIpList)),
  };
}

/** UA/IP/ASN 名单证据（与 isConfiguredBot 语义对齐）。 */
function collectListEvidence(
  source: BotEvidenceSource,
  settings: BotEvidenceSettings,
  byName: Set<string>,
  asn: number | null,
  builtinDc: ReadonlySet<number>,
): void {
  const { likelyBot, uaListMatch, ipListMatch } = resolveListMatch(source, settings);
  if (likelyBot) byName.add("heuristic:ua");
  if (settings.emptyUaAsBot && !source.ua.trim()) byName.add("empty_ua");
  if (uaListMatch) byName.add("list:ua");
  if (ipListMatch) byName.add("list:ip");
  if (matchesDatacenterAsn(asn, source, builtinDc, settings)) byName.add(`datacenter_asn:${asn}`);
  // 同源证据只计一次：已按 ASN 命中数据中心时不再按组织名加分。
  if (
    settings.enableDatacenterAsnList &&
    ![...byName].some((reason) => reason.startsWith("datacenter_asn:")) &&
    HOSTING_ORG.test(source.asOrganization ?? "")
  )
    byName.add("hosting_org");
}

/** 信任 ASN/IP 排除优先于名单拒绝；Cloudflare 决定性 verified 不受信任清单覆盖。 */
function applyTrustExclusion(
  byName: Set<string>,
  source: BotEvidenceSource,
  settings: BotEvidenceSettings,
  asn: number | null,
  verified: boolean,
): boolean {
  let trusted = false;
  if (settings.enableTrustedBotList) {
    if (asn !== null && asnInList(asn, settings.trustedAsnList)) trusted = true;
    if (source.ip && settings.trustedIpList && ipMatchesList(source.ip, settings.trustedIpList)) trusted = true;
  }
  if (trusted && !verified) {
    for (const reason of [...byName]) byName.delete(reason);
  }
  if (trusted && byName.size === 0) byName.add(TRUST_REASON);
  return trusted;
}

/**
 * 计算影子 Bot 证据。纯函数、不抛错。
 * verified_bot 决定性 → 只保留该理由并 score=100；否则收集原生 cf 与名单证据。
 * 信任 ASN/IP 排除优先于名单拒绝：命中信任则抑制 empty_ua/list:ua/list:ip/datacenter_asn，
 * 保留 request 原生 cf 证据（那非「名单拒绝」，且 Cloudflare 决定性证据不受信任名单覆盖）。
 */
export function evaluateBotEvidence(source: BotEvidenceSource, settings: BotEvidenceSettings): BotEvidence {
  const byName = new Set<string>();
  const asn = normaliseAsn(source.asn);

  const verified = Boolean((source.verifiedBotCategory ?? "").trim() || source.botVerified === true);
  if (verified) {
    byName.add("verified_bot");
  } else {
    collectRequestEvidence(source, byName);
    collectListEvidence(source, settings, byName, asn, BUILTIN_DATACENTER_ASN_SET);
    protocolEvidence(source, (reason) => byName.add(reason));
  }

  const trusted = applyTrustExclusion(byName, source, settings, asn, verified);
  const reasons = sortReasons([...byName]);
  const rawScore = verified ? 100 : reasons.reduce((acc, reason) => acc + weightOf(reason), 0);
  return {
    reasons,
    score: Math.min(100, Math.max(0, rawScore)),
    verifiedBot: verified,
    trusted,
  };
}

/** #446：把「是否强制判定」收敛成纯函数，便于单测四档行为。
 * shadow（默认）永不改判定；enforce 且分数达阈值才判 Bot；killSwitchOff 立即回到影子期。 */
export function enforceBotDecision(
  baseIsBot: boolean,
  evidence: { score: number },
  settings: { evidenceMode?: string; evidenceThreshold?: number },
  killSwitchOff: boolean,
): { isBot: boolean; enforced: boolean } {
  const threshold = typeof settings.evidenceThreshold === "number" ? settings.evidenceThreshold : 70;
  const enforce = settings.evidenceMode === "enforce" && !killSwitchOff;
  const enforced = enforce && !baseIsBot && evidence.score >= threshold;
  return { isBot: baseIsBot || enforced, enforced };
}
