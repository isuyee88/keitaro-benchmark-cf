import { describe, expect, it } from "vitest";
import { classifyIp, type IpIndexReader } from "./ip-reputation";
import { buildIpIndex } from "./ip-reputation-index";
import {
  FlatAttrOverflowError,
  classifyFlatIp,
  buildFlatSnapshot,
  decodeFlatSnapshot,
  matchFlatSnapshot,
  serializeFlatSnapshot,
  type FlatIpSnapshot,
} from "./ip-reputation-flat";
import type { IpReputationSettings } from "../../shared/ip-reputation";

const SETTINGS: IpReputationSettings = {
  enabled: true,
  proxyClasses: ["tor", "vpn", "hosting"],
  useTrustedLists: true,
  observeOnly: false,
};

const RAW = new Map<string, string>([
  ["aws-ip-ranges", JSON.stringify({ prefixes: [{ ip_prefix: "1.2.0.0/16" }, { ip_prefix: "1.2.3.0/24" }] })],
  ["iplogs-tor-exits", "ip,date\n1.2.3.4,2026-12-01\n9.9.9.9,2026-12-01\n"],
  ["iplogs-spamhaus-drop", "1.2.4.0/24 ; SBL1\n"],
  ["cloudflare-ips-v6", "2606:4700::/32\n"],
  ["iplogs-datacenter-asns", "asn,name\nAS64500,DC\n"],
  ["iplogs-vpn-asns", "asn,name\nAS64501,VPN\n"],
]);

const ENABLED = [
  "aws-ip-ranges",
  "iplogs-tor-exits",
  "iplogs-spamhaus-drop",
  "cloudflare-ips-v6",
  "iplogs-datacenter-asns",
  "iplogs-vpn-asns",
];

function fixture(): { snapshot: FlatIpSnapshot; reader: IpIndexReader } {
  const index = buildIpIndex(RAW, ENABLED);
  const snapshot = buildFlatSnapshot(index, { generation: "gen-flat-test", builtAt: "2026-12-15T00:00:00.000Z" });
  const reader: IpIndexReader = {
    v4: async (bucket) => index.v4.get(bucket) ?? [],
    v6: async (bucket) => index.v6.get(bucket) ?? [],
    asn: async (kind) => index.asn[kind],
  };
  return { snapshot, reader };
}

function hitSet(snapshot: FlatIpSnapshot, ip: string): string[] {
  return matchFlatSnapshot(snapshot, ip)
    .map((h) => `${h.class}|${h.reason}|${h.source}`)
    .sort();
}

describe("ip-reputation-flat: build / encode / decode", () => {
  it("merges overlapping CIDRs into disjoint ranges with attribute bitmaps and carries ASN lists", () => {
    const { snapshot } = fixture();
    // 1.2.0.0/16 + 1.2.3.0/24 + tor 1.2.3.4 + spamhaus 1.2.4.0/24 合并成不相交区间。
    expect(snapshot.v).toBe(3);
    expect(snapshot.attrs.length).toBeGreaterThanOrEqual(4);
    // 1.2.0.0/16 内因 1.2.3.0/24、1.2.3.4、1.2.4.0/24 切出 6 段不相交区间（不能把不同属性位图硬合并）。
    expect(snapshot.v4.length).toBe(6);
    // 区间严格升序且不相交。
    for (let i = 1; i < snapshot.v4.length; i += 1) {
      expect(snapshot.v4[i][0]).toBeGreaterThan(snapshot.v4[i - 1][1]);
    }
    expect(snapshot.v6.length).toBe(1);
    expect(snapshot.asn).toEqual({ hosting: [64500], vpn: [64501] });
    expect(snapshot.stats).toMatchObject({ entries: 6, v4Ranges: snapshot.v4.length, v6Ranges: 1 });
  });

  it("round-trips through JSON and rejects malformed snapshots", () => {
    const { snapshot } = fixture();
    const decoded = decodeFlatSnapshot(serializeFlatSnapshot(snapshot));
    expect(decoded).not.toBeNull();
    expect(decoded?.attrs).toEqual(snapshot.attrs);
    expect(decoded?.v4).toEqual(snapshot.v4);
    expect(decoded?.v6).toEqual(snapshot.v6);
    expect(decoded?.asn).toEqual(snapshot.asn);
    expect(decodeFlatSnapshot(null)).toBeNull();
    expect(decodeFlatSnapshot("not-json")).toBeNull();
    expect(decodeFlatSnapshot(JSON.stringify({ ...snapshot, v: 2 }))).toBeNull();
    expect(decodeFlatSnapshot(JSON.stringify({ ...snapshot, v4: [[10, 1, 1]] }))).toBeNull();
    expect(decodeFlatSnapshot(JSON.stringify({ ...snapshot, attrs: ["no-pipe"] }))).toBeNull();
  });

  it("throws on attribute dictionary overflow instead of silently dropping attributes", () => {
    const index = buildIpIndex(RAW, ENABLED);
    // 构造 >52 个不同属性（同 class/reason/source 三元组不会重复；通过大量不同 source 触发）。
    for (let i = 0; i < 60; i += 1) {
      index.v4.set(`x${i}`, [{ n: `10.${i}.0.0`, b: 16, c: "hosting", r: "dc:aws", s: `src-${i}` }]);
    }
    expect(() => buildFlatSnapshot(index, { generation: "g", builtAt: "2026-12-15T00:00:00.000Z" })).toThrow(
      FlatAttrOverflowError,
    );
  });
});

describe("ip-reputation-flat: matching", () => {
  it("matches multi-source overlaps, single-source ranges, misses and IPv6 boundaries", () => {
    const { snapshot } = fixture();
    expect(hitSet(snapshot, "1.2.3.4")).toEqual(
      ["hosting|dc:aws|aws-ip-ranges", "tor|tor:exit|iplogs-tor-exits"].sort(),
    );
    expect(hitSet(snapshot, "1.2.4.5")).toEqual(
      ["abuse|abuse:spamhaus|iplogs-spamhaus-drop", "hosting|dc:aws|aws-ip-ranges"].sort(),
    );
    expect(hitSet(snapshot, "1.2.9.9")).toEqual(["hosting|dc:aws|aws-ip-ranges"]);
    expect(hitSet(snapshot, "9.9.9.9")).toEqual(["tor|tor:exit|iplogs-tor-exits"]);
    expect(hitSet(snapshot, "8.8.8.8")).toEqual([]);
    expect(hitSet(snapshot, "2606:4700::1")).toEqual(["hosting|dc:cloudflare|cloudflare-ips-v6"]);
    expect(hitSet(snapshot, "2606:4701::1")).toEqual([]);
    expect(hitSet(snapshot, "not-an-ip")).toEqual([]);
  });

  it("classifies identically to the bucket reader path (including proxy/trust/multi-hit rules)", async () => {
    const { snapshot, reader } = fixture();
    const cases: Array<{ ip: string; asn?: number | string | null; trustedIp?: boolean; trustedAsn?: boolean }> = [
      { ip: "1.2.3.4" },
      { ip: "1.2.4.5" },
      { ip: "1.2.9.9", asn: 64500 },
      { ip: "9.9.9.9", asn: 64501 },
      { ip: "8.8.8.8", asn: 64500 },
      { ip: "8.8.8.8", asn: 64501 },
      { ip: "8.8.8.8", asn: 64500, trustedIp: true },
      { ip: "8.8.8.8", asn: 64501, trustedAsn: true },
      { ip: "2606:4700::1" },
      { ip: "not-an-ip" },
    ];
    for (const c of cases) {
      const flat = classifyFlatIp({
        snapshot,
        ip: c.ip,
        asn: c.asn,
        settings: SETTINGS,
        trustedIp: c.trustedIp,
        trustedAsn: c.trustedAsn,
      });
      const bucket = await classifyIp({
        ip: c.ip,
        asn: c.asn,
        settings: SETTINGS,
        reader,
        trustedIp: c.trustedIp,
        trustedAsn: c.trustedAsn,
      });
      expect(flat.ipClass).toBe(bucket.ipClass);
      expect(flat.proxy).toBe(bucket.proxy);
      expect(flat.score).toBe(bucket.score);
      expect(flat.trust).toBe(bucket.trust);
      expect([...flat.reasons].sort()).toEqual([...bucket.reasons].sort());
      expect([...flat.sources].sort()).toEqual([...bucket.sources].sort());
    }
  });

  it("prefers Flagship-style ASN override only when generation matches the snapshot", () => {
    const { snapshot } = fixture();
    const override = { generation: "gen-flat-test", hosting: [64599], vpn: [] };
    const matched = classifyFlatIp({
      snapshot,
      ip: "8.8.8.8",
      asn: 64599,
      settings: SETTINGS,
      asnLists: override,
    });
    expect(matched.ipClass).toBe("hosting");
    const stale = classifyFlatIp({
      snapshot,
      ip: "8.8.8.8",
      asn: 64599,
      settings: SETTINGS,
      asnLists: { ...override, generation: "old-gen" },
    });
    expect(stale.ipClass).toBe("clean");
    const fallback = classifyFlatIp({ snapshot, ip: "8.8.8.8", asn: 64500, settings: SETTINGS });
    expect(fallback.ipClass).toBe("hosting");
  });
});
