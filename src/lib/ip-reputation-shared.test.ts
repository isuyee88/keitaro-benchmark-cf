import { describe, expect, it } from "vitest";
import {
  DEFAULT_IP_REPUTATION_SETTINGS,
  normalizeIpReputationSettings,
  summarizeIpReputation,
  type IpReputationHit,
} from "../../shared/ip-reputation";

const settings = DEFAULT_IP_REPUTATION_SETTINGS;

const hit = (cls: IpReputationHit["class"], reason: string, source: string): IpReputationHit => ({
  class: cls,
  reason,
  source,
});

describe("normalizeIpReputationSettings", () => {
  it("returns safe defaults for missing/invalid input", () => {
    expect(normalizeIpReputationSettings(null)).toEqual(DEFAULT_IP_REPUTATION_SETTINGS);
    expect(normalizeIpReputationSettings("bad")).toEqual(DEFAULT_IP_REPUTATION_SETTINGS);
  });

  it("drops unknown proxy classes and falls back when the list is empty", () => {
    expect(normalizeIpReputationSettings({ proxyClasses: ["vpn", "unknown"] }).proxyClasses).toEqual(["vpn"]);
    expect(normalizeIpReputationSettings({ proxyClasses: [] }).proxyClasses).toEqual(
      DEFAULT_IP_REPUTATION_SETTINGS.proxyClasses,
    );
  });

  it("keeps explicit booleans", () => {
    expect(normalizeIpReputationSettings({ enabled: true, observeOnly: false, useTrustedLists: false })).toMatchObject({
      enabled: true,
      observeOnly: false,
      useTrustedLists: false,
    });
  });
});

describe("summarizeIpReputation", () => {
  it("classifies hosting as proxy by default", () => {
    const result = summarizeIpReputation([hit("hosting", "dc:aws", "aws-ip-ranges")], settings);
    expect(result).toMatchObject({ ipClass: "hosting", proxy: true, score: 40, trust: false });
    expect(result.reasons).toEqual(["dc:aws"]);
    expect(result.sources).toEqual(["aws-ip-ranges"]);
  });

  it("keeps abuse out of proxy by default", () => {
    const result = summarizeIpReputation([hit("abuse", "abuse:firehol", "iplogs-firehol-abusers")], settings);
    expect(result).toMatchObject({ ipClass: "abuse", proxy: false, score: 70 });
  });

  it("uses precedence tor > vpn > abuse > hosting and keeps all reasons", () => {
    const result = summarizeIpReputation(
      [
        hit("hosting", "dc:aws", "aws-ip-ranges"),
        hit("vpn", "vpn:mullvad", "iplogs-mullvad-relays"),
        hit("tor", "tor:exit", "iplogs-tor-exits"),
      ],
      settings,
    );
    expect(result.ipClass).toBe("tor");
    expect(result.proxy).toBe(true);
    expect(result.reasons).toEqual(["tor:exit", "vpn:mullvad", "dc:aws"]);
    expect(result.score).toBe(100); // 95 + 2*5 封顶 100
  });

  it("counts any proxy-class hit even when a higher-severity class wins", () => {
    const result = summarizeIpReputation(
      [hit("hosting", "dc:aws", "aws-ip-ranges"), hit("abuse", "abuse:spamhaus", "iplogs-spamhaus-drop")],
      settings,
    );
    expect(result.ipClass).toBe("abuse");
    expect(result.proxy).toBe(true);
  });

  it("honours a narrowed proxyClasses list", () => {
    const narrowed = { ...settings, proxyClasses: ["vpn" as const] };
    const result = summarizeIpReputation([hit("hosting", "dc:aws", "aws-ip-ranges")], narrowed);
    expect(result.proxy).toBe(false);
  });

  it("trust override forces clean/zero and keeps only the trust reason", () => {
    const result = summarizeIpReputation([hit("tor", "tor:exit", "iplogs-tor-exits")], settings, true);
    expect(result).toEqual({
      ipClass: "clean",
      proxy: false,
      score: 0,
      reasons: ["trust:excluded"],
      sources: [],
      trust: true,
    });
  });

  it("no hits → clean, zero, not proxy", () => {
    expect(summarizeIpReputation([], settings)).toEqual({
      ipClass: "clean",
      proxy: false,
      score: 0,
      reasons: [],
      sources: [],
      trust: false,
    });
  });

  it("caps reasons at 8 and sources at 4", () => {
    const hits = Array.from({ length: 12 }, (_, i) => hit("hosting", `r:${i}`, `s:${i}`));
    const result = summarizeIpReputation(hits, settings);
    expect(result.reasons).toHaveLength(8);
    expect(result.sources).toHaveLength(4);
    expect(result.score).toBe(40 + 3 * 5);
  });
});
