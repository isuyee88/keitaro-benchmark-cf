import { describe, expect, it } from "vitest";

import {
  NETWORK_CLICK_ID_LENGTH,
  generateNetworkClickId,
  md5HexOf,
  networkBasis,
  networkBasisFromContext,
  parseNetworkClickId,
} from "./click-id-network";

const NOW = Date.parse("2026-11-23T08:00:00.123Z");
const RAND3 = () => 0.5;

describe("network click id (≤32, subid-consistent)", () => {
  it("keeps the whole id at or under 32 chars for max-width fields", () => {
    const id = generateNetworkClickId(
      { ip: "1.2.3.4", asn: 12345, colo: "HKG", httpProtocol: "http/2", tlsVersion: "TLSv1.3" },
      "1234567890", // 10-char campaign (max)
      NOW,
      RAND3,
    );
    expect(id.length).toBeLessThanOrEqual(32);
    expect(id.length).toBe(NETWORK_CLICK_ID_LENGTH);
  });

  it("is deterministic for the same stable network basis and clock", () => {
    const basis = { ip: "1.2.3.4", asn: 12345, colo: "HKG", httpProtocol: "http/2", tlsVersion: "TLSv1.3" };
    const a = generateNetworkClickId(basis, "1", NOW, RAND3);
    const b = generateNetworkClickId(basis, "1", NOW, RAND3);
    expect(a).toBe(b);
  });

  it("stable front segment only depends on network basis, not campaign/time/random", () => {
    const basis = { ip: "9.9.9.9", asn: 99, colo: "SEA", httpProtocol: "http/3", tlsVersion: "TLSv1.3" };
    const a = generateNetworkClickId(basis, "7", NOW, RAND3);
    const b = generateNetworkClickId(basis, "8", NOW + 123_456, () => 0.9);
    expect(a.split(".")[0]).toBe(b.split(".")[0]);
    expect(a).not.toBe(b); // tail still differs
  });

  it("different network bases yield different front segments", () => {
    const base = { ip: "1.2.3.4", asn: 1, colo: "HKG", httpProtocol: "http/2", tlsVersion: "TLSv1.3" };
    const altered = { ...base, asn: 2 };
    expect(generateNetworkClickId(base, "1", NOW, RAND3).split(".")[0]).not.toBe(
      generateNetworkClickId(altered, "1", NOW, RAND3).split(".")[0],
    );
  });

  it("appends campaignId + time series + random code after the dot", () => {
    const id = generateNetworkClickId(
      { ip: "1.2.3.4", asn: 5, colo: "HKG", httpProtocol: "http/2", tlsVersion: "TLSv1.3" },
      "42",
      NOW,
      () => 0.25,
    );
    const parts = parseNetworkClickId(id)!;
    expect(parts.campaignId).toBe("42");
    expect(parts.ts).toBe(NOW);
  });

  it("round-trips via parse with exact time and random fields", () => {
    const id = generateNetworkClickId(
      { ip: "1.2.3.4", asn: 5, colo: "HKG", httpProtocol: "http/2", tlsVersion: "TLSv1.3" },
      "7",
      NOW,
      () => 0.9,
    );
    const parts = parseNetworkClickId(id)!;
    expect(parts.ts).toBe(NOW);
    expect(parts.rand).toBe(Math.floor(0.9 * 2 ** 24));
    expect(id.startsWith(parts.front + ".")).toBe(true);
  });

  it("rejects over-length or malformed click ids", () => {
    expect(parseNetworkClickId("")).toBeNull();
    expect(parseNetworkClickId("abc")).toBeNull();
    // 9-char front (over the 8-hex budget)
    expect(parseNetworkClickId(`a`.repeat(9) + `.1` + `0`.repeat(13))).toBeNull();
    // front not within hex alphabet
    expect(parseNetworkClickId(`zzzzz000.1` + `0`.repeat(13))).toBeNull();
    // campaign part beyond 10 chars
    expect(parseNetworkClickId(`a`.repeat(8) + `.` + `1`.repeat(11) + `0`.repeat(13))).toBeNull();
    // 12-char id is too short for the fixed-width back part
    expect(parseNetworkClickId(`a`.repeat(8) + `.` + `123`)).toBeNull();
  });

  it("clamps an absent network basis to its stable default (deterministic)", () => {
    const a = generateNetworkClickId({}, "3", NOW, RAND3);
    expect(a).toBe(generateNetworkClickId({}, "3", NOW, RAND3));
  });

  it("projects network fields from a request context", () => {
    const context = {
      ip: "1.2.3.4",
      asn: "12345",
      colo: "HKG",
      httpProtocol: "http/2",
      tlsVersion: "TLSv1.3",
    } as Parameters<typeof networkBasisFromContext>[0];
    expect(networkBasisFromContext(context)).toEqual({
      ip: "1.2.3.4",
      asn: "12345",
      colo: "HKG",
      httpProtocol: "http/2",
      tlsVersion: "TLSv1.3",
    });
  });

  it("networkBasis is stable and joins only network ids", () => {
    const a = networkBasis({ ip: "1.2.3.4", asn: 5, colo: "HKG", httpProtocol: "http/2", tlsVersion: "TLSv1.3" });
    expect(a).toContain("1.2.3.4");
    expect(a).toContain("HKG");
    expect(a).not.toContain("undefined");
  });

  it("pure JS MD5 matches RFC 1321 known vectors (full 32-char hex)", () => {
    expect(md5HexOf("")).toBe("d41d8cd98f00b204e9800998ecf8427e");
    expect(md5HexOf("abc")).toBe("900150983cd24fb0d6963f7d28e17f72");
    expect(md5HexOf("The quick brown fox jumps over the lazy dog")).toBe("9e107d9d372bb6826bd81d3542a419d6");
    // A longer (>56 byte) input forces a full block after the length padding.
    expect(md5HexOf("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe(
      "8215ef0796a20bcaaae116d3876c664a",
    );
  });
});
