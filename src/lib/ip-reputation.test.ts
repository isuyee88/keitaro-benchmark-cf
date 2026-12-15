import { describe, expect, it } from "vitest";
import { DEFAULT_IP_REPUTATION_SETTINGS } from "../../shared/ip-reputation";
import { classifyIp, ipReputationContext, type IpIndexReader } from "./ip-reputation";
import type { IpIndexEntry } from "./ip-reputation-index";

const settings = DEFAULT_IP_REPUTATION_SETTINGS;

function entry(n: string, b: number, c: IpIndexEntry["c"], r: string, s: string): IpIndexEntry {
  return { n, b, c, r, s };
}

function reader(options: {
  v4?: Record<string, IpIndexEntry[]>;
  v6?: Record<string, IpIndexEntry[]>;
  hosting?: number[];
  vpn?: number[];
  unavailable?: boolean;
}): IpIndexReader {
  return {
    v4: async (bucket) => (options.unavailable ? null : (options.v4?.[bucket] ?? [])),
    v6: async (bucket) => (options.unavailable ? null : (options.v6?.[bucket] ?? [])),
    asn: async (kind) => (options.unavailable ? null : kind === "vpn" ? (options.vpn ?? []) : (options.hosting ?? [])),
  };
}

const AWS = "aws-ip-ranges";
const torEntry = entry("171.25.193.25", 32, "tor", "tor:exit", "iplogs-tor-exits");
const mullvadEntry = entry("45.142.26.2", 32, "vpn", "vpn:mullvad", "iplogs-mullvad-relays");
const awsEntry = entry("3.5.140.0", 22, "hosting", "dc:aws", AWS);
const abuseEntry = entry("1.2.3.0", 24, "abuse", "abuse:firehol", "iplogs-firehol-abusers");

describe("classifyIp", () => {
  it("classifies exact Tor and VPN hits and marks them proxy", async () => {
    const tor = await classifyIp({
      ip: "171.25.193.25",
      settings,
      reader: reader({ v4: { "171": [torEntry], "45": [mullvadEntry] } }),
    });
    expect(tor).toMatchObject({ ipClass: "tor", proxy: true, score: 95, trust: false });
    expect(tor.reasons).toEqual(["tor:exit"]);

    const vpn = await classifyIp({
      ip: "45.142.26.2",
      settings,
      reader: reader({ v4: { "45": [mullvadEntry] } }),
    });
    expect(vpn).toMatchObject({ ipClass: "vpn", proxy: true, score: 80 });
  });

  it("classifies AWS CIDR as hosting and includes it in proxy by default", async () => {
    const result = await classifyIp({
      ip: "3.5.140.1",
      settings,
      reader: reader({ v4: { "3": [awsEntry] } }),
    });
    expect(result).toMatchObject({ ipClass: "hosting", proxy: true, score: 40 });
    expect(result.reasons).toEqual(["dc:aws"]);
  });

  it("classifies abuse but keeps proxy false by default", async () => {
    const result = await classifyIp({
      ip: "1.2.3.4",
      settings,
      reader: reader({ v4: { "1": [abuseEntry] } }),
    });
    expect(result).toMatchObject({ ipClass: "abuse", proxy: false, score: 70 });
  });

  it("returns clean when the bucket has no hit", async () => {
    const result = await classifyIp({
      ip: "203.0.113.77",
      settings,
      reader: reader({ v4: {} }),
    });
    expect(result).toMatchObject({ ipClass: "clean", proxy: false, score: 0 });
  });

  it("returns unclassified when the index is unavailable or the IP is invalid", async () => {
    expect(await classifyIp({ ip: "3.5.140.1", settings, reader: reader({ unavailable: true }) })).toMatchObject({
      ipClass: "unclassified",
      proxy: false,
      score: 0,
    });
    expect(await classifyIp({ ip: "nope", settings, reader: reader({}) })).toMatchObject({
      ipClass: "unclassified",
    });
  });

  it("applies the trusted IP/ASN override before matching", async () => {
    const byIp = await classifyIp({
      ip: "171.25.193.25",
      settings,
      trustedIp: true,
      reader: reader({ v4: { "171": [torEntry] } }),
    });
    expect(byIp).toMatchObject({ ipClass: "clean", proxy: false, score: 0, trust: true });
    expect(byIp.reasons).toEqual(["trust:excluded"]);

    const byAsn = await classifyIp({
      ip: "3.5.140.1",
      asn: 16509,
      settings,
      trustedAsn: true,
      reader: reader({ v4: { "3": [awsEntry] }, hosting: [16509] }),
    });
    expect(byAsn.trust).toBe(true);
  });

  it("ignores trust when the setting is off", async () => {
    const result = await classifyIp({
      ip: "171.25.193.25",
      settings: { ...settings, useTrustedLists: false },
      trustedIp: true,
      reader: reader({ v4: { "171": [torEntry] } }),
    });
    expect(result.ipClass).toBe("tor");
  });

  it("adds ASN hits and keeps vpn above hosting", async () => {
    const result = await classifyIp({
      ip: "203.0.113.5",
      asn: "AS39351",
      settings,
      reader: reader({ v4: {}, hosting: [39351], vpn: [39351] }),
    });
    expect(result.ipClass).toBe("vpn");
    expect(result.reasons).toEqual(["vpn:asn", "dc:asn"]);
    expect(result.sources).toEqual(["iplogs-vpn-asns", "iplogs-datacenter-asns"]);
    expect(result.score).toBe(85);
  });

  it("combines IP and ASN evidence without duplicating sources", async () => {
    const result = await classifyIp({
      ip: "3.5.140.1",
      asn: 16509,
      settings,
      reader: reader({ v4: { "3": [awsEntry] }, hosting: [16509] }),
    });
    expect(result.ipClass).toBe("hosting");
    expect(result.reasons).toEqual(["dc:aws", "dc:asn"]);
    expect(result.sources).toEqual([AWS, "iplogs-datacenter-asns"]);
    expect(result.score).toBe(45);
  });

  it("ASN 命中 hosting 名单时仍读桶（防漏更严重标签），结果以最严重者胜", async () => {
    let v4Calls = 0;
    const invokedReader: IpIndexReader = {
      v4: async () => {
        v4Calls += 1;
        return [];
      },
      v6: async () => null,
      asn: async () => [],
    };
    const result = await classifyIp({
      ip: "203.0.113.77",
      asn: 16509,
      settings,
      reader: invokedReader,
      asnLists: { generation: "g-1", hosting: [16509], vpn: [] },
    });
    // 桶空 + ASN 命中 hosting → hosting，且仍读桶（不吞更严重标签依赖读桶）
    expect(result).toMatchObject({ ipClass: "hosting", score: 40 });
    expect(result.reasons).toEqual(["dc:asn"]);
    expect(v4Calls).toBe(1);
  });

  it("ASN 名单未命中时仍读桶（不丢 IP 级覆盖）", async () => {
    const result = await classifyIp({
      ip: "1.2.3.4",
      asn: 99999,
      settings,
      reader: reader({ v4: { "1": [abuseEntry] } }),
      asnLists: { generation: "g-1", hosting: [16509], vpn: [] },
    });
    expect(result).toMatchObject({ ipClass: "abuse", proxy: false, score: 70 });
  });

  it("ASN 命中 vpn 名单但桶有更优先 tor 时，以更优先者胜（不吞标签）", async () => {
    const result = await classifyIp({
      ip: "171.25.193.25",
      asn: 9009,
      settings,
      reader: reader({ v4: { "171": [torEntry] } }),
      asnLists: { generation: "g-1", hosting: [], vpn: [9009] },
    });
    expect(result.ipClass).toBe("tor");
    expect(result.reasons).toEqual(["tor:exit", "vpn:asn"]);
    expect(result.proxy).toBe(true); // vpn 命中算代理
  });

  it("ASN 命中的 hosting 不会压过桶内 abuse 标签", async () => {
    const result = await classifyIp({
      ip: "1.2.3.4",
      asn: 16509,
      settings,
      reader: reader({ v4: { "1": [abuseEntry] } }),
      asnLists: { generation: "g-1", hosting: [16509], vpn: [] },
    });
    expect(result.ipClass).toBe("abuse");
    expect(result.reasons).toEqual(["abuse:firehol", "dc:asn"]);
  });

  it("asnLists 为空（null 或缺省）时行为与现状一致（不启用先行）", async () => {
    let v4Calls = 0;
    let asnCalls = 0;
    const invokedReader: IpIndexReader = {
      v4: async () => {
        v4Calls += 1;
        return [awsEntry];
      },
      v6: async () => null,
      asn: async () => {
        asnCalls += 1;
        return [];
      },
    };
    const result = await classifyIp({
      ip: "3.5.140.1",
      asn: 16509,
      settings,
      reader: invokedReader,
      asnLists: null,
    });
    expect(result).toMatchObject({ ipClass: "hosting", score: 40 });
    expect(v4Calls).toBe(1); // 仍走桶
    expect(asnCalls).toBe(2); // hosting + vpn 两源仍读 reader.asn
  });

  it("matches IPv6 buckets", async () => {
    const v6Entry = entry("26001f00600000000000000000000000", 40, "hosting", "dc:aws", AWS);
    const result = await classifyIp({
      ip: "2600:1f00:6000::1",
      settings,
      reader: reader({ v6: { "26001f00": [v6Entry] } }),
    });
    expect(result).toMatchObject({ ipClass: "hosting", score: 40 });
  });
});

describe("ipReputationContext", () => {
  it("projects bounded context fields", () => {
    expect(
      ipReputationContext({
        ipClass: "vpn",
        proxy: true,
        score: 80,
        reasons: ["vpn:mullvad"],
        sources: ["iplogs-mullvad-relays"],
        trust: false,
      }),
    ).toEqual({
      ip_class: "vpn",
      ip_proxy: true,
      ip_score: 80,
      ip_reason: ["vpn:mullvad"],
      ip_src: ["iplogs-mullvad-relays"],
    });
  });

  it("omits empty arrays and adds trust when excluded", () => {
    expect(
      ipReputationContext({ ipClass: "clean", proxy: false, score: 0, reasons: [], sources: [], trust: true }),
    ).toEqual({ ip_class: "clean", ip_proxy: false, ip_score: 0, ip_trust: true });
  });
});
