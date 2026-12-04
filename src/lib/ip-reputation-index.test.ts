import { describe, expect, it } from "vitest";
import {
  buildIpIndex,
  ipv4Matches,
  ipv6Matches,
  normalizeIp,
  parseAsnTokens,
  parseBucket,
  parseMobileCarrierAsns,
  serializeBucket,
  type IpIndexEntry,
} from "./ip-reputation-index";

const torCsv = "ip,first_seen,last_seen,date\n171.25.193.25,2026-11-24 23:01:32,2026-11-25 05:00:00,2026-11-25\n";
const mullvadCsv =
  "hostname,country_code,country,city,ipv4,ipv6,provider,type,active,owned\n" +
  "al-tia-wg-001,al,Albania,Tirana,45.142.26.2,,p,wireguard,1,0\n" +
  "al-tia-ovpn-002,al,Albania,Tirana,45.142.26.3,,p,openvpn,0,0\n" +
  "se-sto-wg-003,se,Sweden,Stockholm,45.142.27.4,2a03:1b20:7:f011::a01f, p,wireguard,1,1\n";
const firehol = "# comment\n1.2.3.0/24\n5.6.7.8\n";
const aws = JSON.stringify({
  prefixes: [{ ip_prefix: "3.5.140.0/22" }],
  ipv6_prefixes: [{ ipv6_prefix: "2600:1f00:6000::/40" }],
});
const gcp = JSON.stringify({ prefixes: [{ ipv4Prefix: "34.80.0.0/15" }, { ipv6Prefix: "2600:1900::/28" }] });
const oracle = JSON.stringify({ regions: [{ cidrs: ["140.91.0.0/17", "2603:c020::/48"] }] });
const fastly = JSON.stringify({ addresses: ["151.101.0.0/16"], ipv6_addresses: ["2a04:4e40::/32"] });

const raw = new Map<string, string>([
  ["iplogs-tor-exits", torCsv],
  ["iplogs-mullvad-relays", mullvadCsv],
  ["iplogs-firehol-abusers", firehol],
  ["aws-ip-ranges", aws],
  ["gcp-cloud-ranges", gcp],
  ["cloudflare-ips-v4", "173.245.48.0/20\n"],
  ["cloudflare-ips-v6", "2400:cb00::/32\n"],
  ["digitalocean-ranges", "5.101.96.0/21,NL,NL-NH,Amsterdam\n"],
  ["oracle-cloud-ranges", oracle],
  ["fastly-ranges", fastly],
  ["iplogs-datacenter-asns", 'asn,name,country\nAS16509,"Amazon",US\nAS15169,Google,US\n'],
  ["iplogs-vpn-asns", "asn,name,country\nAS39351,31173,SE\n"],
  ["iplogs-tor-relays", "fingerprint,ip,type\naaa,9.9.9.9,guard\n"],
  ["iplogs-vpn-providers", JSON.stringify({ providers: [{ ip_count: 1, sample_ips: ["8.8.8.8"] }] })],
]);

const enabled = [...raw.keys()];

const entry = (n: string, b: number): IpIndexEntry => ({ n, b, c: "hosting", r: "dc:aws", s: "aws-ip-ranges" });

describe("buildIpIndex", () => {
  const index = buildIpIndex(raw, enabled);

  it("indexes exact IPs into the first-octet bucket", () => {
    expect(index.v4.get("171")?.map((e) => e.n)).toContain("171.25.193.25");
    expect(index.v4.get("45")?.map((e) => [e.n, e.c, e.r])).toContainEqual(["45.142.26.2", "vpn", "vpn:mullvad"]);
    expect(index.v4.get("45")?.map((e) => e.n)).toContain("45.142.27.4");
  });

  it("ignores inactive Mullvad rows", () => {
    expect(index.v4.get("45")?.map((e) => e.n)).not.toContain("45.142.26.3");
  });

  it("parses quoted commas in Mullvad city fields", () => {
    const quoted = new Map([
      [
        "iplogs-mullvad-relays",
        "hostname,country_code,country,city,ipv4,ipv6,provider,type,active,owned\n" +
          'us-atl-wg-001,us,USA,"Atlanta, GA",45.134.140.130,,p,wireguard,1,0\n',
      ],
    ]);
    const built = buildIpIndex(quoted, ["iplogs-mullvad-relays"]);
    expect(built.v4.get("45")?.map((entry) => entry.n)).toEqual(["45.134.140.130"]);
  });

  it("parses Oracle CIDR objects (current upstream shape)", () => {
    const body = JSON.stringify({
      regions: [{ cidrs: [{ cidr: "40.233.0.0/19", tags: ["OCI"] }, "140.91.0.0/16"] }],
    });
    const built = buildIpIndex(new Map([["oracle-cloud-ranges", body]]), ["oracle-cloud-ranges"]);
    expect(built.v4.get("40")?.map((entry) => [entry.n, entry.b, entry.r])).toEqual([["40.233.0.0", 19, "dc:oracle"]]);
    expect(built.v4.get("140")?.map((entry) => [entry.n, entry.b])).toEqual([["140.91.0.0", 16]]);
  });

  it("strips inline Spamhaus comments", () => {
    const body = "; comment\n1.10.16.0/20 ; SBL256894\n";
    const built = buildIpIndex(new Map([["iplogs-spamhaus-drop", body]]), ["iplogs-spamhaus-drop"]);
    expect(built.v4.get("1")?.map((entry) => [entry.n, entry.b])).toEqual([["1.10.16.0", 20]]);
  });

  it("keeps IPv6 exact hits in the first-32-bit bucket", () => {
    expect(index.v6.get("2a031b20")?.map((e) => e.n)).toContain("2a031b200007f011000000000000a01f");
  });

  it("parses abuse lists with comments", () => {
    expect(index.v4.get("1")?.map((e) => e.n)).toContain("1.2.3.0");
    expect(index.v4.get("5")?.map((e) => e.n)).toContain("5.6.7.8");
  });

  it("parses cloud providers (v4 and v6)", () => {
    expect(index.v4.get("3")?.map((e) => [e.n, e.r])).toContainEqual(["3.5.140.0", "dc:aws"]);
    expect(index.v4.get("34")?.map((e) => [e.n, e.r])).toContainEqual(["34.80.0.0", "dc:gcp"]);
    expect(index.v4.get("151")?.map((e) => [e.n, e.r])).toContainEqual(["151.101.0.0", "dc:fastly"]);
    expect(index.v4.get("173")?.map((e) => [e.n, e.r])).toContainEqual(["173.245.48.0", "dc:cloudflare"]);
    expect(index.v4.get("140")?.map((e) => [e.n, e.r])).toContainEqual(["140.91.0.0", "dc:oracle"]);
    expect(index.v6.get("26001f00")?.map((e) => e.r)).toContain("dc:aws");
    expect(index.v6.get("2a044e40")?.map((e) => e.r)).toContain("dc:fastly");
  });

  it("indexes enabled ASN sources only", () => {
    expect(index.asn.hosting).toEqual([16509, 15169]);
    expect(index.asn.vpn).toEqual([39351]);
  });

  it("does not compile context-only sources (tor-relays / vpn-providers)", () => {
    expect(index.counts["iplogs-tor-relays"]).toBeUndefined();
    expect(index.counts["iplogs-vpn-providers"]).toBeUndefined();
    expect(index.v4.get("9")).toBeUndefined();
  });

  it("skips invalid CIDRs and disabled sources", () => {
    const partial = buildIpIndex(new Map([["iplogs-firehol-abusers", "not-an-ip\n1.1.1.0/24\n"]]), [
      "iplogs-firehol-abusers",
    ]);
    expect(partial.v4.get("1")?.map((e) => e.n)).toEqual(["1.1.1.0"]);
  });
});

describe("matching", () => {
  it("matches IPv4 CIDR boundaries", () => {
    expect(ipv4Matches("3.5.140.1", entry("3.5.140.0", 22))).toBe(true);
    expect(ipv4Matches("3.5.143.255", entry("3.5.140.0", 22))).toBe(true);
    expect(ipv4Matches("3.5.144.1", entry("3.5.140.0", 22))).toBe(false);
    expect(ipv4Matches("45.142.26.2", entry("45.142.26.2", 32))).toBe(true);
    expect(ipv4Matches("45.142.26.2", entry("0.0.0.0", 0))).toBe(true);
  });

  it("matches IPv6 prefixes including non-nibble lengths", () => {
    const network = "26001f0060".padEnd(32, "0");
    expect(ipv6Matches("26001f0060".padEnd(32, "f"), entry(network, 40))).toBe(true);
    expect(ipv6Matches("26001f00610000000000000000000000", entry(network, 40))).toBe(false);
    // /42：第 11 个 nibble 只看高 2 位（0x3 的高两位为 00 → 命中；0x4 → 不命中）。
    expect(ipv6Matches("26001f00603000000000000000000000", entry(network, 42))).toBe(true);
    expect(ipv6Matches("26001f00604000000000000000000000", entry(network, 42))).toBe(false);
  });
});

describe("normalizeIp", () => {
  it("normalizes IPv4, IPv6, IPv4-mapped and rejects garbage", () => {
    expect(normalizeIp("3.5.140.1")).toEqual({ v6: false, v4: "3.5.140.1", bucket: "3" });
    expect(normalizeIp("2600:1f00:6000::1")?.bucket).toBe("26001f00");
    expect(normalizeIp("::ffff:3.5.140.1")).toEqual({ v6: false, v4: "3.5.140.1", bucket: "3" });
    expect(normalizeIp("not-an-ip")).toBeNull();
  });
});

describe("serialization and ASN parsing", () => {
  it("round-trips buckets and rejects malformed values", () => {
    const entries = [entry("3.5.140.0", 22)];
    expect(parseBucket(serializeBucket(entries))).toEqual(entries);
    expect(parseBucket("null")).toEqual([]);
    expect(parseBucket('{"v":1,"e":[]}')).toEqual([]);
    expect(parseBucket("not json")).toEqual([]);
  });

  it("parses AS<number> tokens and skips junk", () => {
    expect(parseAsnTokens('asn,name\nAS16509,A\nAS00001,B\nbad,C\nAS15169,"D"\n')).toEqual([16509, 1, 15169]);
    expect(parseAsnTokens("")).toEqual([]);
  });

  it("extracts mobile carrier ASNs while excluding cloud/hosting ASNs", () => {
    const csv = [
      "asn,handle,description,country-code",
      "9808,CMNET,China Mobile Communications Corporation,CN",
      "21928,T-MOBILE,T-Mobile USA Inc.,US",
      "16509,AMAZON-02,Amazon.com Inc. Cloud Hosting,US",
      "14061,DIGITALOCEAN,DigitalOcean Mobile Cloud VPS,US",
    ].join("\n");
    const carriers = parseMobileCarrierAsns(csv);
    expect(carriers).toEqual({
      "9808": "China Mobile Communications Corporation",
      "21928": "T-Mobile USA Inc.",
    });
    const built = buildIpIndex(new Map([["mobile-carrier-asns", csv]]), ["mobile-carrier-asns"]);
    expect(built.asn.mobileCarrier).toEqual(carriers);
    expect(built.counts["mobile-carrier-asns"]).toBe(2);
  });
});
