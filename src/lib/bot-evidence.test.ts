// bot-evidence.test.ts —— #304 阶段1 影子期：request.cf Bot 证据可解释化。
// 每条证据规则一个独立 fixture；bot_reason[] 每元素是一条约证；bot_score 为影子观察值，
// 不影响 isBot 布尔（isBot 仍由 click.ts 的 isLikelyBot || isConfiguredBot 决定，本模块不回写）。
import { describe, expect, it } from "vitest";

import { BUILTIN_DATACENTER_ASNS, evaluateBotEvidence, type BotEvidenceSettings } from "./bot-evidence";

const NO_LIST: BotEvidenceSettings = {
  emptyUaAsBot: false,
  enableUserAgentList: false,
  extraSignatures: "",
  enableIpList: false,
  extraIpList: "",
  enableDatacenterAsnList: false,
  customAsnList: "",
  enableTrustedBotList: false,
  trustedAsnList: "",
  trustedIpList: "",
};

const HUMAN = {
  ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
  ip: "203.0.113.9",
  acceptLanguageHeader: "en-US,en;q=0.9",
  clientAcceptEncoding: "gzip, deflate, br",
  httpProtocol: "HTTP/1.1",
  tlsVersion: "TLSv1.3",
};

function ev(source: Partial<Parameters<typeof evaluateBotEvidence>[0]>, settings: BotEvidenceSettings = NO_LIST) {
  return evaluateBotEvidence({ ...HUMAN, ...source }, settings);
}

describe("evaluateBotEvidence: 可解释 bot_reason[]", () => {
  it("无证据 → 空 reasons、score 0、非 verified、非 trusted", () => {
    const e = ev({});
    expect(e.reasons).toEqual([]);
    expect(e.score).toBe(0);
    expect(e.verifiedBot).toBe(false);
    expect(e.trusted).toBe(false);
  });

  it("verified_bot：verifiedBotCategory 非空 → 决定性，score 100", () => {
    const e = ev({ verifiedBotCategory: "Likely automated" });
    expect(e.reasons).toEqual(["verified_bot"]);
    expect(e.score).toBe(100);
    expect(e.verifiedBot).toBe(true);
  });

  it("verified bot via botManagement.verifiedBot", () => {
    const e = ev({ botVerified: true });
    expect(e.verifiedBot).toBe(true);
    expect(e.score).toBe(100);
  });

  it("bm_score: botManagement.score < 30 且非 verified → 记录 bm_score:lt30", () => {
    const e = ev({ botScore: 12, botVerified: false });
    expect(e.reasons).toContain("bm_score:lt30");
    expect(e.reasons).not.toContain("verified_bot");
  });

  it("bm_score: score >= 30 不触发；score 缺失不触发", () => {
    expect(ev({ botScore: 30 }).reasons).not.toContain("bm_score:lt30");
    expect(ev({ botScore: 41 }).reasons).not.toContain("bm_score:lt30");
    expect(ev({}).reasons).not.toContain("bm_score:lt30");
  });

  it("clientTrustScore 已停止投影 → 不再产生 client_trust_score:lt30", () => {
    expect(ev({ clientTrustScore: 22 }).reasons).not.toContain("client_trust_score:lt30");
    expect(ev({ clientTrustScore: 30 }).reasons).not.toContain("client_trust_score:lt30");
  });

  it("datacenter_asn：ASN 命中内置数据中心名单（名单开关开启时）", () => {
    const bg = BUILTIN_DATACENTER_ASNS[0];
    const e = ev({ asn: bg }, { ...NO_LIST, enableDatacenterAsnList: true });
    expect(e.reasons).toContain(`datacenter_asn:${bg}`);
  });

  it("datacenter_asn：名单开关关闭时不触发；ASN 不在名单时不触发", () => {
    const bg = BUILTIN_DATACENTER_ASNS[0];
    expect(ev({ asn: bg }, NO_LIST).reasons).not.toContain(`datacenter_asn:${bg}`);
    expect(ev({ asn: 99999 }, { ...NO_LIST, enableDatacenterAsnList: true }).reasons).not.toContain(
      "datacenter_asn:99999",
    );
  });

  it("datacenter_asn：自定义 ASN 与内置合并命中", () => {
    const e = ev({ asn: 55555 }, { ...NO_LIST, enableDatacenterAsnList: true, customAsnList: "55555\n8123" });
    expect(e.reasons).toContain("datacenter_asn:55555");
    expect(e.reasons).not.toContain("datacenter_asn:8123");
  });

  it("tls_anomaly：TLSv1 / TLSv1.1 (<1.2) → tls_version:lt12", () => {
    expect(ev({ tlsVersion: "TLSv1.1" }).reasons).toContain("tls_version:lt12");
    expect(ev({ tlsVersion: "TLSv1.2" }).reasons).not.toContain("tls_version:lt12");
    expect(ev({ tlsVersion: "TLSv1.3" }).reasons).not.toContain("tls_version:lt12");
    expect(ev({}).reasons).not.toContain("tls_version:lt12");
  });

  it("rtt_anomaly：clientTcpRtt < 2ms → rtt_anomaly:lt2ms", () => {
    expect(ev({ clientTcpRtt: 1 }).reasons).toContain("rtt_anomaly:lt2ms");
    expect(ev({ clientTcpRtt: 2 }).reasons).not.toContain("rtt_anomaly:lt2ms");
    expect(ev({}).reasons).not.toContain("rtt_anomaly:lt2ms");
  });

  it("headless_hints：缺 Accept-Language 且无压缩编码 → heuristic:headless_ua", () => {
    expect(ev({ acceptLanguageHeader: "", clientAcceptEncoding: "" }).reasons).toContain("heuristic:headless_ua");
    expect(ev({ acceptLanguageHeader: "en-US", clientAcceptEncoding: "gzip" }).reasons).not.toContain(
      "heuristic:headless_ua",
    );
    const withLang = ev({ acceptLanguageHeader: "en-US,en;q=0.9", clientAcceptEncoding: "" });
    expect(withLang.reasons).not.toContain("heuristic:headless_ua");
    const withEncoding = ev({ acceptLanguageHeader: "", clientAcceptEncoding: "gzip, deflate" });
    expect(withEncoding.reasons).not.toContain("heuristic:headless_ua");
  });

  it("http/1.0 → http:http10", () => {
    expect(ev({ httpProtocol: "HTTP/1.0" }).reasons).toContain("http:http10");
    expect(ev({ httpProtocol: "HTTP/1.1" }).reasons).not.toContain("http:http10");
    expect(ev({}).reasons).not.toContain("http:http10");
  });

  it("heuristic:ua：UA 含典型机器人关键词（isLikelyBot 对齐）", () => {
    expect(ev({ ua: "Mozilla/5.0 Googlebot/2.1" }).reasons).toContain("heuristic:ua");
  });

  it("list:ua：extraSignatures 命中", () => {
    const e = ev(
      { ua: "Mozilla/5.0 (compatible; MyCrawler/1.0)" },
      { ...NO_LIST, enableUserAgentList: true, extraSignatures: "MyCrawler" },
    );
    expect(e.reasons).toContain("list:ua");
  });

  it("list:ip：extraIpList (精确 IP/CIDR) 命中", () => {
    const e = ev({ ip: "10.1.2.3" }, { ...NO_LIST, enableIpList: true, extraIpList: "10.0.0.0/8" });
    expect(e.reasons).toContain("list:ip");
  });

  it("empty_ua：空 UA 且 emptyUaAsBot", () => {
    const e = ev({ ua: "   " }, { ...NO_LIST, emptyUaAsBot: true });
    expect(e.reasons).toContain("empty_ua");
  });
});

describe("evaluateBotEvidence: 信任 ASN/IP 排除优先（影子不改变 isBot）", () => {
  it("命中信任 ASN → 抑制 datacenter/list:ip/empty_ua/list:ua，标 trust:excluded，score 归 0", () => {
    const bg = BUILTIN_DATACENTER_ASNS[0];
    const e = ev(
      { asn: bg, ua: "", ip: "10.1.2.3" },
      {
        emptyUaAsBot: true,
        enableUserAgentList: true,
        extraSignatures: "Googlebot",
        enableIpList: true,
        extraIpList: "10.0.0.0/8",
        enableDatacenterAsnList: true,
        customAsnList: "",
        enableTrustedBotList: true,
        trustedAsnList: String(bg),
        trustedIpList: "",
      },
    );
    expect(e.trusted).toBe(true);
    expect(e.reasons).toContain("trust:excluded");
    expect(e.reasons).not.toContain(`datacenter_asn:${bg}`);
    expect(e.reasons).not.toContain("list:ip");
    expect(e.reasons).not.toContain("empty_ua");
    expect(e.reasons).not.toContain("list:ua");
    expect(e.score).toBe(0);
  });

  it("命中信任 IP/CIDR → 抑制名单型证据", () => {
    const e = ev(
      { ua: "Googlebot/2.1", ip: "192.0.2.77" },
      {
        ...NO_LIST,
        enableUserAgentList: true,
        extraSignatures: "Googlebot",
        enableIpList: true,
        extraIpList: "192.0.2.0/24",
        enableTrustedBotList: true,
        trustedAsnList: "",
        trustedIpList: "192.0.2.0/24",
      },
    );
    expect(e.trusted).toBe(true);
    expect(e.reasons).toContain("trust:excluded");
    expect(e.reasons).not.toContain("list:ip");
    expect(e.reasons).not.toContain("list:ua");
  });

  it("信任名单不影响 verified_bot（Cloudflare 决定性证据保留）", () => {
    const e = ev(
      { verifiedBotCategory: "Google", botScore: 5 },
      { ...NO_LIST, enableTrustedBotList: true, trustedAsnList: "999", trustedIpList: "192.0.2.0/24" },
    );
    expect(e.reasons).toContain("verified_bot");
    expect(e.score).toBe(100);
  });

  it("信任开关关闭时不抑制", () => {
    const e = ev(
      { ua: "Googlebot/2.1", ip: "192.0.2.77" },
      { ...NO_LIST, enableUserAgentList: true, extraSignatures: "Googlebot", enableTrustedBotList: false },
    );
    expect(e.trusted).toBe(false);
    expect(e.reasons).toContain("list:ua");
  });
});

describe("evaluateBotEvidence: 评分聚合（影子观察值，阈值待影子期校准）", () => {
  it("累加多个证据；verified_bot 封顶 100", () => {
    const e = ev({
      tlsVersion: "TLSv1",
      clientTcpRtt: 1,
      httpProtocol: "HTTP/1.0",
      acceptLanguageHeader: "",
      clientAcceptEncoding: "",
    });
    expect(e.reasons).toContain("tls_version:lt12");
    expect(e.reasons).toContain("rtt_anomaly:lt2ms");
    expect(e.reasons).toContain("http:http10");
    expect(e.reasons).toContain("heuristic:headless_ua");
    expect(e.score).toBeGreaterThan(0);
    expect(e.score).toBeLessThanOrEqual(100);
  });

  it("reasons 顺序确定（verified 最前，其余按权重降序、同权字典序）", () => {
    const e = ev({ botScore: 10, tlsVersion: "TLSv1", httpProtocol: "HTTP/1.0", clientAcceptEncoding: "" });
    expect(e.reasons).toEqual(["bm_score:lt30", "tls_version:lt12", "http:http10"]);

    const verified = ev({ verifiedBotCategory: "Likely automated", botScore: 10, tlsVersion: "TLSv1" });
    // verified_bot 决定性：只保留该理由，不被其他证据稀释。
    expect(verified.reasons).toEqual(["verified_bot"]);
  });
});

describe("protocol consistency evidence (plan 2026-11-22 §3)", () => {
  const CHROME_UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  const CHROME_CH = '"Chromium";v="131", "Google Chrome";v="131", "Not_A Brand";v="24"';
  const chrome = { ua: CHROME_UA, secChUa: CHROME_CH, httpProtocol: "HTTP/2" };

  it("a real Chromium request with matching Client Hints over HTTP/2 adds no evidence", () => {
    expect(ev(chrome).reasons).toEqual([]);
  });

  it("flags a Chromium UA without Client Hints", () => {
    expect(ev({ ...chrome, secChUa: undefined }).reasons).toEqual(["client_hints:missing"]);
  });

  it("flags Client Hints without the Chromium brand", () => {
    expect(ev({ ...chrome, secChUa: '"Foo";v="1"' }).reasons).toEqual(["client_hints:brand_mismatch"]);
  });

  it("flags a spoofed UA major version that disagrees with Client Hints", () => {
    expect(ev({ ...chrome, ua: CHROME_UA.replace("Chrome/131", "Chrome/120") }).reasons).toEqual([
      "client_hints:version_mismatch",
    ]);
    expect(ev({ ...chrome, ua: CHROME_UA.replace("Chrome/131", "Chrome/130") }).reasons).toEqual([]);
  });

  it("does not expect Client Hints from iOS Chrome, Firefox or old Chromium", () => {
    const ios =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1";
    expect(ev({ ua: ios, secChUa: undefined, httpProtocol: "HTTP/2" }).reasons).toEqual([]);
    expect(
      ev({ ua: "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0", httpProtocol: "HTTP/2" })
        .reasons,
    ).toEqual([]);
    expect(ev({ ...chrome, ua: CHROME_UA.replace("Chrome/131", "Chrome/80"), secChUa: undefined }).reasons).toEqual([]);
  });

  it("flags a modern browser UA over HTTP/1.1", () => {
    expect(ev({ ...chrome, httpProtocol: "HTTP/1.1" }).reasons).toEqual(["http11:modern_ua"]);
  });

  it("skips protocol rules for forwarded Click API requests", () => {
    expect(ev({ ...chrome, secChUa: undefined, httpProtocol: "HTTP/1.1", forwarded: true }).reasons).toEqual([]);
  });

  it("counts a hosting organisation once and only when the datacenter list is enabled", () => {
    const on = { ...NO_LIST, enableDatacenterAsnList: true };
    expect(ev({ ...chrome, asOrganization: "Example Hosting LLC", asn: 64500 }, on).reasons).toEqual(["hosting_org"]);
    expect(ev({ ...chrome, asOrganization: "Example Hosting LLC", asn: 64500 }).reasons).toEqual([]);
    expect(ev({ ...chrome, asOrganization: "Amazon.com, Inc.", asn: 16509 }, on).reasons).toEqual([
      "datacenter_asn:16509",
    ]);
    expect(ev({ ...chrome, asOrganization: "Comcast Cable Communications", asn: 7922 }, on).reasons).toEqual([]);
  });

  it("trusted sources suppress the new protocol evidence", () => {
    const trusted = { ...NO_LIST, enableTrustedBotList: true, trustedIpList: "203.0.113.9" };
    expect(ev({ ...chrome, secChUa: undefined }, trusted).reasons).toEqual(["trust:excluded"]);
  });
});

describe("evaluateBotEvidence v2: verdict/class/TLS stack/QUIC（Task 4）", () => {
  const NODE = {
    ua: "node",
    tlsClientCiphersSha1: "kXrN3VEKDdzz2cPKTQaKzpxVTxQ=",
    httpProtocol: "HTTP/1.1",
    acceptLanguageHeader: "*",
    clientAcceptEncoding: "gzip, deflate, br",
  };
  const CURL = { ua: "curl/8.22.0", tlsClientCiphersSha1: "kTkJ+HAwBvIuoPFncb1wEDLcgfg=", httpProtocol: "HTTP/1.1" };
  const EDGE_H3 = {
    ua: "Mozilla/5.0 ... Edg/158...",
    secChUa: '"Microsoft Edge";v="158"',
    httpProtocol: "HTTP/3",
    clientQuicRtt: 227,
    clientTcpRtt: 0,
    acceptLanguageHeader: "zh-CN,zh;q=0.9",
  };
  const SPOOF = {
    ua: "Mozilla/5.0 ... Chrome/158...",
    tlsClientCiphersSha1: "kXrN3VEKDdzz2cPKTQaKzpxVTxQ=",
    httpProtocol: "HTTP/1.1",
    acceptLanguageHeader: "*",
  };

  it("node TLS/UA → confirmed / script_client", () => {
    const e = ev(NODE);
    expect(e.verdict).toBe("confirmed");
    expect(e.class).toBe("script_client");
    expect(e.tlsStack).toBe("node");
    expect(e.quic).toBe(false);
  });

  it("curl TLS → confirmed", () => {
    const e = ev(CURL);
    expect(e.verdict).toBe("confirmed");
    expect(e.tlsStack).toBe("curl");
  });

  it("real Edge over HTTP/3 is unknown/none and not rtt_anomaly", () => {
    const e = ev(EDGE_H3);
    expect(e.verdict).toBe("unknown");
    expect(e.class).toBe("none");
    expect(e.quic).toBe(true);
    expect(e.reasons).not.toContain("rtt_anomaly:lt2ms");
  });

  it("Mozilla UA with node TLS → confirmed via ua:tls_mismatch", () => {
    const e = ev(SPOOF);
    expect(e.verdict).toBe("confirmed");
    expect(e.reasons).toContain("ua:tls_mismatch");
    expect(e.tlsStack).toBe("node");
    expect(e.uaTlsMismatch).toBe(true);
  });

  it("forwarded Node keeps no TLS/script evidence and is not confirmed", () => {
    const e = ev({ ...NODE, forwarded: true });
    expect(e.verdict).not.toBe("confirmed");
    expect(e.reasons).not.toContain("tls_stack:node");
    expect(e.reasons).not.toContain("ua:script");
    expect(e.reasons).not.toContain("ua:tls_mismatch");
    expect(e.uaTlsMismatch).toBe(false);
  });

  it("datacenter ASN alone → unknown (proxy_suspected class), not confirmed", () => {
    const bg = BUILTIN_DATACENTER_ASNS[0];
    const e = ev({ asn: bg }, { ...NO_LIST, enableDatacenterAsnList: true });
    expect(e.verdict).toBe("unknown");
    expect(e.verdict).not.toBe("confirmed");
    expect(e.class).toBe("proxy_suspected");
  });

  it("datacenter ASN + one more weak evidence → suspected", () => {
    const bg = BUILTIN_DATACENTER_ASNS[0];
    const e = ev(
      { asn: bg, acceptLanguageHeader: "", clientAcceptEncoding: "" },
      { ...NO_LIST, enableDatacenterAsnList: true },
    );
    expect(e.reasons).toContain(`datacenter_asn:${bg}`);
    expect(e.reasons).toContain("heuristic:headless_ua");
    expect(e.verdict).toBe("suspected");
  });

  it("lone UA/protocol contradiction → suspected", () => {
    const e = ev({
      ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      secChUa: undefined,
      httpProtocol: "HTTP/2",
    });
    expect(e.reasons).toEqual(["client_hints:missing"]);
    expect(e.verdict).toBe("suspected");
  });

  it("lone client_hints:missing contradiction → suspected AND class automation_suspected", () => {
    const e = ev({
      ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      secChUa: undefined,
      httpProtocol: "HTTP/2",
    });
    expect(e.verdict).toBe("suspected");
    expect(e.class).toBe("automation_suspected");
  });

  it("no evidence → unknown / none", () => {
    const e = ev({});
    expect(e.verdict).toBe("unknown");
    expect(e.class).toBe("none");
  });

  it("verifiedBotCategory → confirmed / declared_crawler", () => {
    const e = ev({ verifiedBotCategory: "Likely automated" });
    expect(e.verdict).toBe("confirmed");
    expect(e.class).toBe("declared_crawler");
  });

  it("hdr:sparse only for browser-claiming UA with headerCount < 8", () => {
    expect(ev({ headerCount: 5 }).reasons).toContain("hdr:sparse");
    expect(ev({ headerCount: 9 }).reasons).not.toContain("hdr:sparse");
    // 非浏览器 UA（无 Mozilla/）不产生 hdr:sparse
    expect(ev({ ua: "node", headerCount: 5 }).reasons).not.toContain("hdr:sparse");
  });

  it("ua:script matches start-of-UA scripts but not Mozilla/UA", () => {
    expect(ev({ ua: "python-requests/2.31.0" }).reasons).toContain("ua:script");
    expect(ev({ ua: "PowerShell/7.6" }).reasons).toContain("ua:script");
    expect(ev({ ua: "Mozilla/5.0" }).reasons).not.toContain("ua:script");
  });

  it("headless UA → confirmed / headless_browser", () => {
    const e = ev({ ua: "Mozilla/5.0 HeadlessChrome/156.0.0.0" });
    expect(e.verdict).toBe("confirmed");
    expect(e.class).toBe("headless_browser");
    expect(e.reasons).toContain("ua:headless");
  });

  it("two weak evidences without hard → suspected / automation_suspected", () => {
    const e = ev({ botScore: 10, clientAcceptEncoding: "", acceptLanguageHeader: "" });
    expect(e.verdict).toBe("suspected");
    expect(e.class).toBe("automation_suspected");
  });

  it("forwarded skips TLS/protocol/header rules (tls/http10/rtt/headless)", () => {
    const e = ev({
      forwarded: true,
      tlsVersion: "TLSv1.1",
      httpProtocol: "HTTP/1.0",
      clientTcpRtt: 1,
      acceptLanguageHeader: "",
      clientAcceptEncoding: "",
    });
    expect(e.reasons).toEqual([]);
    expect(e.verdict).toBe("unknown");
    expect(e.class).toBe("none");
  });

  it("trusted source keeps hard evidence (node TLS) and stays confirmed", () => {
    const e = ev({ ...NODE }, { ...NO_LIST, enableTrustedBotList: true, trustedIpList: "203.0.113.9" });
    expect(e.trusted).toBe(true);
    expect(e.verdict).toBe("confirmed");
    expect(e.reasons).toContain("tls_stack:node");
    expect(e.reasons).not.toContain("trust:excluded");
  });
});

describe("evaluateBotEvidence v2: botManagement weak tokens（§5.1 corp_proxy/detection_ids）", () => {
  it("corpProxy:true alone → weak token + unknown (not confirmed/suspected)", () => {
    const e = ev({ corpProxy: true });
    expect(e.reasons).toContain("bm:corp_proxy");
    expect(e.verdict).toBe("unknown");
    expect(e.class).not.toBe("confirmed");
  });

  it("detectionIds non-empty alone → weak token + unknown", () => {
    const e = ev({ detectionIds: [1] });
    expect(e.reasons).toContain("bm:detection_ids");
    expect(e.verdict).toBe("unknown");
  });

  it("empty detectionIds and false/corpProxy string do not emit tokens", () => {
    expect(ev({ detectionIds: [] }).reasons).not.toContain("bm:detection_ids");
    expect(ev({ corpProxy: false }).reasons).not.toContain("bm:corp_proxy");
    expect(ev({ corpProxy: "Google apps" }).reasons).not.toContain("bm:corp_proxy");
  });

  it("both tokens + a contradiction → suspected", () => {
    const e = ev({
      ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      httpProtocol: "HTTP/2",
      corpProxy: true,
      detectionIds: [1],
    });
    expect(e.reasons).toContain("bm:corp_proxy");
    expect(e.reasons).toContain("bm:detection_ids");
    expect(e.reasons).toContain("client_hints:missing");
    expect(e.verdict).toBe("suspected");
  });

  it("forwarded Click API requests skip corp_proxy/detection_ids (server-native signals)", () => {
    const e = ev({ corpProxy: true, detectionIds: [1], forwarded: true });
    expect(e.reasons).not.toContain("bm:corp_proxy");
    expect(e.reasons).not.toContain("bm:detection_ids");
    expect(e.verdict).toBe("unknown");
  });
});
