import { describe, expect, it } from "vitest";
import { buildIpIndex } from "./ip-reputation-index";
import { buildFlatSnapshot, classifyFlatIp, matchFlatSnapshot, type FlatIpSnapshot } from "./ip-reputation-flat";
import {
  IPDB_FLAT_BINARY_MAGIC,
  IPDB_FLAT_BINARY_VERSION,
  decodeFlatSnapshotBinary,
  encodeFlatSnapshotBinary,
  isPlausibleFlatJsonHeader,
  isValidFlatBinaryHeader,
  matchFlatBinarySnapshot,
} from "./ip-reputation-flat-binary";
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
  ["cloudflare-ips-v6", "2606:4700::/32\n2a06:98c0::/29\n"],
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

function fixtureSnapshot(): FlatIpSnapshot {
  const index = buildIpIndex(RAW, ENABLED);
  return buildFlatSnapshot(index, { generation: "gen-bin-test", builtAt: "2026-12-25T00:00:00.000Z" });
}

function hitKeySet(hits: ReturnType<typeof matchFlatSnapshot>): string[] {
  return hits.map((h) => `${h.class}|${h.reason}|${h.source}`).sort();
}

describe("ip-reputation-flat-binary: v4 compact ArrayBuffer codec", () => {
  it("round-trips a FlatIpSnapshot through binary v4 and validates O(1) header", () => {
    const jsonSnap = fixtureSnapshot();
    const buf = encodeFlatSnapshotBinary(jsonSnap);
    expect(buf.byteLength).toBeGreaterThan(32);
    expect(isValidFlatBinaryHeader(buf)).toBe(true);

    const view = new DataView(buf);
    expect(view.getUint32(0, true)).toBe(IPDB_FLAT_BINARY_MAGIC);
    expect(view.getUint32(4, true)).toBe(IPDB_FLAT_BINARY_VERSION);

    const decoded = decodeFlatSnapshotBinary(buf);
    expect(decoded).not.toBeNull();
    expect(decoded?.v).toBe(4);
    expect(decoded?.generation).toBe("gen-bin-test");
    expect(decoded?.builtAt).toBe("2026-12-25T00:00:00.000Z");
    expect(decoded?.attrs).toEqual(jsonSnap.attrs);
    expect(decoded?.asn).toEqual(jsonSnap.asn);
    expect(decoded?.v4Count).toBe(jsonSnap.v4.length);
    expect(decoded?.v6Count).toBe(jsonSnap.v6.length);
    expect(decoded?.stats).toEqual(jsonSnap.stats);
  });

  it("matches v3 JSON classification 100% identically across IPv4, IPv6, boundaries, overlaps, and ASNs", () => {
    const jsonSnap = fixtureSnapshot();
    const binSnap = decodeFlatSnapshotBinary(encodeFlatSnapshotBinary(jsonSnap))!;
    const testCases: Array<{ ip: string; asn?: number | string | null; trustedIp?: boolean; trustedAsn?: boolean }> = [
      { ip: "1.1.255.255" }, // just before 1.2.0.0/16
      { ip: "1.2.0.0" }, // start of 1.2.0.0/16
      { ip: "1.2.2.255" },
      { ip: "1.2.3.0" },
      { ip: "1.2.3.3" },
      { ip: "1.2.3.4" }, // tor + hosting overlap
      { ip: "1.2.3.5" },
      { ip: "1.2.4.0" }, // spamhaus + hosting overlap
      { ip: "1.2.4.255" },
      { ip: "1.2.255.255" }, // end of 1.2.0.0/16
      { ip: "1.3.0.0" }, // just after
      { ip: "9.9.9.8" },
      { ip: "9.9.9.9" }, // single IP tor
      { ip: "9.9.9.10" },
      { ip: "8.8.8.8" }, // clean
      { ip: "8.8.8.8", asn: 64500 }, // hosting ASN
      { ip: "8.8.8.8", asn: "AS64501" }, // vpn ASN
      { ip: "1.2.3.4", trustedIp: true },
      { ip: "8.8.8.8", asn: 64500, trustedAsn: true },
      { ip: "2606:46ff:ffff:ffff:ffff:ffff:ffff:ffff" }, // just before v6 range
      { ip: "2606:4700::" }, // start of v6 range
      { ip: "2606:4700::1111" }, // middle of v6 range
      { ip: "2606:4700:ffff:ffff:ffff:ffff:ffff:ffff" }, // end of v6 range
      { ip: "2606:4701::" }, // just after v6 range
      { ip: "2a06:98c0:3600::103" }, // second v6 range
      { ip: "::ffff:1.2.3.4" }, // IPv4-mapped IPv6
      { ip: "invalid-ip" },
    ];

    for (const tc of testCases) {
      expect(hitKeySet(matchFlatBinarySnapshot(binSnap, tc.ip))).toEqual(hitKeySet(matchFlatSnapshot(jsonSnap, tc.ip)));
      expect(classifyFlatIp({ snapshot: binSnap, settings: SETTINGS, ...tc })).toEqual(
        classifyFlatIp({ snapshot: jsonSnap, settings: SETTINGS, ...tc }),
      );
    }
  });

  it("preserves high attribute mask bits (bits 32..51) without 32-bit bitwise truncation", () => {
    const attrs = Array.from({ length: 42 }, (_, i) => `hosting|r${i}|s${i}`);
    attrs[40] = "vpn|high-bit-40|src-40";
    attrs[41] = "tor|high-bit-41|src-41";
    const highMask = 2 ** 40 + 2 ** 41 + 1; // bit 0 + bit 40 + bit 41
    const synthetic: FlatIpSnapshot = {
      v: 3,
      generation: "gen-52bit",
      builtAt: "2026-12-25T00:00:00.000Z",
      attrs,
      v4: [[0x0a000001, 0x0a000005, highMask]],
      v6: [["20010db8000000000000000000000001", "20010db80000000000000000000000ff", highMask]],
      asn: { hosting: [], vpn: [] },
    };
    const binSnap = decodeFlatSnapshotBinary(encodeFlatSnapshotBinary(synthetic))!;
    expect(hitKeySet(matchFlatBinarySnapshot(binSnap, "10.0.0.3"))).toEqual([
      "hosting|r0|s0",
      "tor|high-bit-41|src-41",
      "vpn|high-bit-40|src-40",
    ]);
    expect(hitKeySet(matchFlatBinarySnapshot(binSnap, "2001:db8::42"))).toEqual([
      "hosting|r0|s0",
      "tor|high-bit-41|src-41",
      "vpn|high-bit-40|src-40",
    ]);
  });

  it("supports decoding from an unaligned Uint8Array slice without RangeError", () => {
    const buf = encodeFlatSnapshotBinary(fixtureSnapshot());
    const padded = new Uint8Array(buf.byteLength + 3);
    padded.set(new Uint8Array(buf), 1); // byteOffset = 1 (not 4-byte aligned!)
    const unalignedView = padded.subarray(1, 1 + buf.byteLength);
    expect(isValidFlatBinaryHeader(unalignedView)).toBe(true);
    const decoded = decodeFlatSnapshotBinary(unalignedView);
    expect(decoded).not.toBeNull();
    expect(hitKeySet(matchFlatBinarySnapshot(decoded!, "1.2.3.4"))).toContain("tor|tor:exit|iplogs-tor-exits");
  });

  it("fails closed on corrupt, truncated, or tampered binary buffers", () => {
    const buf = encodeFlatSnapshotBinary(fixtureSnapshot());
    expect(isValidFlatBinaryHeader(null)).toBe(false);
    expect(isValidFlatBinaryHeader(new ArrayBuffer(16))).toBe(false);
    expect(decodeFlatSnapshotBinary(buf.slice(0, buf.byteLength - 1))).toBeNull(); // truncated by 1 byte

    const extra = new Uint8Array(buf.byteLength + 4);
    extra.set(new Uint8Array(buf), 0);
    expect(decodeFlatSnapshotBinary(extra.buffer)).toBeNull(); // trailing garbage

    const badMagic = buf.slice(0);
    new DataView(badMagic).setUint32(0, 0xdeadbeef, true);
    expect(isValidFlatBinaryHeader(badMagic)).toBe(false);
    expect(decodeFlatSnapshotBinary(badMagic)).toBeNull();

    const badVersion = buf.slice(0);
    new DataView(badVersion).setUint32(4, 3, true);
    expect(isValidFlatBinaryHeader(badVersion)).toBe(false);
    expect(decodeFlatSnapshotBinary(badVersion)).toBeNull();
  });

  it("validates plausible v3 JSON headers in O(1) without full JSON.parse", () => {
    expect(isPlausibleFlatJsonHeader('{"v":3,"generation":"g1","builtAt":"2026-12-25","attrs":[]}')).toBe(true);
    expect(isPlausibleFlatJsonHeader(null)).toBe(false);
    expect(isPlausibleFlatJsonHeader("")).toBe(false);
    expect(isPlausibleFlatJsonHeader("{}")).toBe(false);
    expect(isPlausibleFlatJsonHeader('{"v":2,"generation":"g1"}')).toBe(false);
    expect(isPlausibleFlatJsonHeader('{"v":3,"generation":"g1","truncated":true')).toBe(false);
  });

  it("handles bit-31 signed masks (-2147483648 / 2**31), high-bit IPv4/IPv6 ranges, zero ranges, and encode bounds", () => {
    const attrs = Array.from({ length: 36 }, (_, i) => `hosting|r${i}|s${i}`);
    attrs[31] = "tor|bit-31|src-31";
    const signedBit31 = 1 << 31; // -2147483648 in JS
    const unsignedBit31 = 2 ** 31;
    const synthetic: FlatIpSnapshot = {
      v: 3,
      generation: "gen-edge",
      builtAt: "2026-12-25T00:00:00.000Z",
      attrs,
      v4: [
        [0x80000000, 0x800000ff, signedBit31], // 128.0.0.0/24 with signed bit-31 mask
        [0xfffffffe, 0xffffffff, unsignedBit31], // 255.255.255.254..255.255.255.255
      ],
      v6: [
        ["80000000000000000000000000000000", "8000000000000000000000000000ffff", signedBit31],
        ["fe800000000000000000000000000001", "ffffffffffffffffffffffffffffffff", unsignedBit31],
      ],
      asn: { hosting: [], vpn: [] },
    };
    const binSnap = decodeFlatSnapshotBinary(encodeFlatSnapshotBinary(synthetic))!;
    // 不得因负数 mask 误污染 maskHi（只命中 bit 31，不得额外命中 bit 32..35）
    expect(hitKeySet(matchFlatBinarySnapshot(binSnap, "128.0.0.42"))).toEqual(["tor|bit-31|src-31"]);
    expect(hitKeySet(matchFlatBinarySnapshot(binSnap, "255.255.255.255"))).toEqual(["tor|bit-31|src-31"]);
    expect(hitKeySet(matchFlatBinarySnapshot(binSnap, "8000::1234"))).toEqual(["tor|bit-31|src-31"]);
    expect(hitKeySet(matchFlatBinarySnapshot(binSnap, "fe80::1"))).toEqual(["tor|bit-31|src-31"]);
    expect(hitKeySet(matchFlatBinarySnapshot(binSnap, "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"))).toEqual([
      "tor|bit-31|src-31",
    ]);

    // 空区间快照往返
    const emptySnap: FlatIpSnapshot = {
      v: 3,
      generation: "gen-empty",
      builtAt: "2026-12-25T00:00:00.000Z",
      attrs: [],
      v4: [],
      v6: [],
      asn: { hosting: [], vpn: [] },
    };
    const emptyBin = decodeFlatSnapshotBinary(encodeFlatSnapshotBinary(emptySnap))!;
    expect(emptyBin.v4Count).toBe(0);
    expect(emptyBin.v6Count).toBe(0);
    expect(matchFlatBinarySnapshot(emptyBin, "1.2.3.4")).toEqual([]);
    expect(matchFlatBinarySnapshot(emptyBin, "2001:db8::1")).toEqual([]);

    // 编码侧上界对称校验（attrs > 52 立即失败而非产出不可解码快照）
    expect(() =>
      encodeFlatSnapshotBinary({
        ...emptySnap,
        attrs: Array.from({ length: 53 }, (_, i) => `hosting|r${i}|s${i}`),
      }),
    ).toThrow(RangeError);
  });
});
