// bot-evidence.ts —— #304 阶段1 影子期：request.cf「可解释 Bot 证据」纯函数。
// 目标：把 request.cf 原生字段 + 既有名单（UA/IP/ASN）映射为 bot_reason[] + bot_score，
// 供 AE blob 与 ClickContextShard 影子观察。
//
// Task 4 起扩展为 verdict/class 判定：纯函数仍不回写 isBot，只产出
// bot_verdict / bot_class / tls_stack / quic / ua_tls_mismatch 标签，供策略层消费。
//
// 契约：
//  - 只观察，绝不改 isBot 布尔（isBot 仍由 click.ts 的 isLikelyBot || isConfiguredBot 决定）。
//  - bot_reason[] 每个元素对应一条具体证据（token），非单一布尔。
//  - bot_score 是确定函数：相同输入必得相同分数（供影子期误报分布校准）。
import { isLikelyBot } from "./dimensions";
import { asnInList, ipMatchesList } from "./runtime-settings";
import { detectTlsStack, isScriptTlsStack, type TlsStack } from "./tls-stack";

export type BotClass =
  | "declared_crawler"
  | "script_client"
  | "headless_browser"
  | "automation_suspected"
  | "proxy_suspected"
  | "none"
  | "unknown";

export type BotVerdict = "confirmed" | "suspected" | "unknown";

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
  tls_stack: 100,
  "ua:tls_mismatch": 100,
  "ua:headless": 90,
  "ua:script": 90,
  "bm_score:lt30": 60,
  "list:ip": 40,
  datacenter_asn: 40,
  empty_ua: 35,
  "list:ua": 30,
  "tls_version:lt12": 30,
  "bm:corp_proxy": 30,
  "bm:detection_ids": 30,
  "client_hints:brand_mismatch": 25,
  hosting_org: 25,
  "heuristic:ua": 25,
  "client_hints:missing": 20,
  "client_hints:version_mismatch": 20,
  "heuristic:headless_ua": 20,
  "hdr:sparse": 20,
  "http11:modern_ua": 15,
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
  /** [deprecated] 已停止投影（与 score 重复）；规则已删除，字段仅保留读入兼容。 */
  clientTrustScore?: number;
  tlsVersion?: string;
  clientTcpRtt?: number;
  httpProtocol?: string;
  clientAcceptEncoding?: string;
  acceptLanguageHeader?: string;
  /** request.cf.asOrganization（网络所属组织名）。 */
  asOrganization?: string;
  /** sec-ch-ua 请求头原文（Chromium 在 HTTPS 下默认发送）。 */
  secChUa?: string;
  /** TLSClientCiphersSha1（base64），用于 TLS 栈注册表。 */
  tlsClientCiphersSha1?: string;
  /** tls_lite 派生值，TLS 栈注册表第二判据。 */
  tlsLite?: string;
  /** HTTP/3 下边缘到客户端的 QUIC RTT（HTTP/2 无值时 clientTcpRtt 生效）。 */
  clientQuicRtt?: number;
  /** requestHeaderNames 派生计数。 */
  headerCount?: number;
  /** requestHeaderNames 派生：是否含 sec-fetch-*。 */
  hasSecFetch?: boolean;
  /** botManagement.corpProxy（有则写）。 */
  corpProxy?: string | boolean | number;
  /** botManagement.detectionIds（有界数字数组）。 */
  detectionIds?: readonly number[];
  /**
   * 请求由第三方服务器转发（Click API 断言访客 IP）。此时 TLS/协议/请求头属于转发方，
   * 下列 TLS/协议/头/脚本规则不适用，避免把客户服务器判成 Bot。
   */
  forwarded?: boolean;
}

// 托管/云厂商组织名关键词（与 datacenter_asn 同源，二者只计一次）。
const HOSTING_ORG =
  /\b(hosting|host|cloud|server|servers|datacenter|data center|data-center|vps|colo|colocation)\b|amazon|aws|google cloud|microsoft|azure|digitalocean|ovh|hetzner|linode|akamai|vultr|choopa|contabo|alibaba|aliyun|tencent|oracle|leaseweb|m247|scaleway|upcloud/i;

/** 硬证据 token：命中任一即 confirmed（verified_bot 另行以 verified 标志处理）。 */
function isHardToken(reason: string): boolean {
  return (
    reason === "ua:script" ||
    reason === "ua:headless" ||
    reason === "ua:tls_mismatch" ||
    reason.startsWith("tls_stack:")
  );
}

/** 代理/网络信号：数据中心 ASN、托管组织、RTT 异常（仅疑似，不作 confirmed）。 */
function isProxyToken(reason: string): boolean {
  return reason.startsWith("datacenter_asn:") || reason === "hosting_org" || reason === "rtt_anomaly:lt2ms";
}

/** UA/协议矛盾 token：1 条此类弱证据即可判 suspected（规格 §5.2）。 */
const CONTRADICTION_TOKENS: ReadonlySet<string> = new Set([
  "client_hints:missing",
  "client_hints:brand_mismatch",
  "client_hints:version_mismatch",
  "http11:modern_ua",
  "ua:tls_mismatch",
]);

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

/** 判定层输出：观察字段 + verdict/class 标签（策略层只消费 verdict/class/evidence）。 */
export interface BotEvidenceResult extends BotEvidence {
  verdict: BotVerdict;
  class: BotClass;
  tlsStack: TlsStack;
  quic: boolean;
  uaTlsMismatch: boolean;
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
 * 计算影子 Bot 证据并产出 verdict/class。纯函数、不抛错。
 * verified_bot 决定性 → 只保留该理由并 score=100、verdict=confirmed、class=declared_crawler；
 * 否则收集原生 cf、名单与 TLS/脚本证据，按硬/代理/弱三级聚合 verdict 与 class。
 * 信任 ASN/IP 排除优先于名单拒绝：命中信任则抑制正向证据（verified_bot 不受覆盖）。
 * forwarded（Click API）跳过 TLS/协议/头/脚本规则，且除 verified_bot 外不会判 confirmed。
 */
export function evaluateBotEvidence(source: BotEvidenceSource, settings: BotEvidenceSettings): BotEvidenceResult {
  const byName = new Set<string>();
  const builtinDc = new Set(BUILTIN_DATACENTER_ASNS);
  const asn = normaliseAsn(source.asn);

  const verified = Boolean((source.verifiedBotCategory ?? "").trim() || source.botVerified === true);

  const tlsStack = detectTlsStack({ tlsClientCiphersSha1: source.tlsClientCiphersSha1, tls_lite: source.tlsLite });
  const quic = source.httpProtocol === "HTTP/3" || Number(source.clientQuicRtt) > 0;
  const forwarded = Boolean(source.forwarded);
  // UA↔TLS 一致性：声称浏览器却用脚本 TLS 栈 → 抓改 UA 的脚本。
  const uaTlsMismatch = source.ua.includes("Mozilla/") && isScriptTlsStack(tlsStack);
  const scriptUa =
    /^(node|curl|python|go-http-client|wget|powershell)/i.test(source.ua) || source.ua.includes("python-requests");
  const headlessUa = /headless/i.test(source.ua) || /headlesschrome/i.test(source.secChUa ?? "");

  if (verified) {
    byName.add("verified_bot");
  } else {
    // —— request 原生证据（非名单）——
    if (source.botScore !== undefined && source.botScore < 30) byName.add("bm_score:lt30");

    // —— TLS/协议/头/脚本规则（forwarded 跳过：这些信号属于转发服务器而非访客）——
    if (!forwarded) {
      if (tlsLessThan12(source.tlsVersion)) byName.add("tls_version:lt12");
      if (source.httpProtocol === "HTTP/1.0") byName.add("http:http10");
      // QUIC 下 clientTcpRtt 恒为 0，不能用 lt2ms 判异常（HTTP/3 真人修复）。
      if (!quic && source.clientTcpRtt !== undefined && source.clientTcpRtt < 2) byName.add("rtt_anomaly:lt2ms");
      if (!(source.acceptLanguageHeader ?? "").trim() && !(source.clientAcceptEncoding ?? "").trim())
        byName.add("heuristic:headless_ua");

      if (isScriptTlsStack(tlsStack)) byName.add(`tls_stack:${tlsStack}`);
      if (scriptUa) byName.add("ua:script");
      if (headlessUa) byName.add("ua:headless");
      if (uaTlsMismatch) byName.add("ua:tls_mismatch");
      if (typeof source.headerCount === "number" && source.headerCount < 8 && source.ua.includes("Mozilla/"))
        byName.add("hdr:sparse");
      // botManagement 弱证据（有则加分，§5.1）：corpProxy=true 或 detectionIds 非空。
      if (source.corpProxy === true) byName.add("bm:corp_proxy");
      if (Array.isArray(source.detectionIds) && source.detectionIds.length > 0) byName.add("bm:detection_ids");
    }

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
    // 同源证据只计一次：已按 ASN 命中数据中心时不再按组织名加分。
    if (
      settings.enableDatacenterAsnList &&
      ![...byName].some((reason) => reason.startsWith("datacenter_asn:")) &&
      HOSTING_ORG.test(source.asOrganization ?? "")
    )
      byName.add("hosting_org");
    protocolEvidence(source, (reason) => byName.add(reason));
  }

  // —— 信任 ASN/IP 排除优先于名单拒绝 ——
  let trusted = false;
  if (settings.enableTrustedBotList) {
    if (asn !== null && asnInList(asn, settings.trustedAsnList)) trusted = true;
    if (source.ip && settings.trustedIpList && ipMatchesList(source.ip, settings.trustedIpList)) trusted = true;
  }
  // 被信任来源抑制名单/弱证据；硬证据（TLS/脚本）与 Cloudflare 决定性 verified 保留（规格 §5.5）。
  if (trusted && !verified) {
    for (const reason of [...byName]) {
      if (!isHardToken(reason)) byName.delete(reason);
    }
  }
  if (trusted && byName.size === 0) byName.add(TRUST_REASON);

  const reasons = sortReasons([...byName]);
  const rawScore = verified ? 100 : reasons.reduce((acc, reason) => acc + weightOf(reason), 0);
  const score = Math.min(100, Math.max(0, rawScore));

  // —— verdict / class 聚合（trust:excluded 是标记，不计入证据聚合）——
  const evidence = reasons.filter((reason) => reason !== TRUST_REASON);
  const hasHard = evidence.some(isHardToken);
  const hasProxy = evidence.some(isProxyToken);
  const hasContradiction = evidence.some((reason) => CONTRADICTION_TOKENS.has(reason));
  // 弱证据 = 全部非硬、非 verified_bot 的证据（含代理类信号）。
  const weakCount = evidence.filter((reason) => !isHardToken(reason) && reason !== "verified_bot").length;

  let verdict: BotVerdict;
  if (verified || hasHard) verdict = "confirmed";
  else if (weakCount >= 2) verdict = "suspected";
  else if (weakCount === 1 && hasContradiction) verdict = "suspected";
  else verdict = "unknown";

  let cls: BotClass;
  if (verified) cls = "declared_crawler";
  else if (evidence.includes("ua:headless")) cls = "headless_browser";
  else if (
    evidence.some((reason) => reason === "ua:tls_mismatch" || reason === "ua:script" || reason.startsWith("tls_stack:"))
  )
    cls = "script_client";
  else if (hasProxy) cls = "proxy_suspected";
  else if (weakCount >= 2) cls = "automation_suspected";
  else if (evidence.length === 0) cls = "none";
  else cls = "unknown";
  // 单条矛盾弱证据可判 suspected，但 class 阶梯落空；补足为 automation_suspected，避免 verdict/class 不一致。
  if (verdict === "suspected" && cls === "unknown") cls = "automation_suspected";

  return {
    reasons,
    score,
    verifiedBot: verified,
    trusted,
    verdict,
    class: cls,
    tlsStack,
    quic,
    uaTlsMismatch: !forwarded && uaTlsMismatch,
  };
}
