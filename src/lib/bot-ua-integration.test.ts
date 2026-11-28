import { describe, expect, it } from "vitest";
import { defaultRuntimeSettings, isConfiguredBot, buildRuntimeSettings } from "./runtime-settings";
import { evaluateBotEvidence } from "./bot-evidence";
import { parseSettingsValue } from "./settings";
import { importUaRules, type BotUaRule } from "../../shared/bot-ua";

const uaRules: BotUaRule[] = [
  {
    id: "node",
    pattern: "node",
    match: "exact",
    enabled: true,
    category: "programmatic",
    source: "arcjet",
    comment: "",
  },
  {
    id: "b2b",
    pattern: "Mozilla/5.0 B2bSharedFlow",
    match: "exact",
    enabled: true,
    category: "test",
    source: "manual",
    comment: "User confirmed automation",
  },
];

describe("Bot UA catalog storage and decision", () => {
  it("round trips the catalog through settings and runtime, and marks the two real regressions", () => {
    const runtime = buildRuntimeSettings([{ key: "bots", value: JSON.stringify({ uaRules }) }]);
    expect((runtime.bots as any).uaRules).toEqual(uaRules);
    for (const ua of ["node", "Mozilla/5.0 B2bSharedFlow"]) {
      expect(isConfiguredBot(ua, "203.0.113.1", runtime)).toBe(true);
      const evidence = evaluateBotEvidence(
        { ua, ip: "203.0.113.1", acceptLanguageHeader: "*", clientAcceptEncoding: "gzip", botScore: 99 },
        runtime.bots,
      );
      expect(evidence.reasons).toContain("list:ua");
      expect(evidence.score).toBeGreaterThan(0);
    }
    expect(isConfiguredBot("Mozilla/5.0 NodeBrowser/1.0", "203.0.113.1", runtime)).toBe(false);
  });
  it("honors disabling and existing additional signatures without changing base defaults", () => {
    const runtime = defaultRuntimeSettings();
    expect((runtime.bots as any).uaRules).toEqual([]);
    const bots = { ...runtime.bots, extraSignatures: "OldAutomation", uaRules };
    expect(isConfiguredBot("OldAutomation/1", "", { ...runtime, bots })).toBe(true);
    expect(isConfiguredBot("node", "", { ...runtime, bots: { ...bots, enableUserAgentList: false } })).toBe(false);
    expect(
      isConfiguredBot("node", "", {
        ...runtime,
        bots: { ...bots, uaRules: uaRules.map((r) => ({ ...r, enabled: false })) },
      }),
    ).toBe(false);
  });
  it("rejects invalid rules at the settings boundary", () => {
    expect(() => parseSettingsValue("bots", { uaRules: [{ ...uaRules[0], match: "regex" }] })).toThrow();
    expect(() => parseSettingsValue("bots", { uaRules: [uaRules[0], uaRules[0]] })).toThrow();
  });
  it("lets an imported catalog disable a previously duplicated legacy signature after persistence", () => {
    const imported = importUaRules([], uaRules, "node\nLegacyAutomation");
    const saved = parseSettingsValue("bots", {
      uaRules: imported.rules.map((rule) => ({ ...rule, enabled: false })),
      extraSignatures: imported.extraSignatures,
    });
    const runtime = buildRuntimeSettings([{ key: "bots", value: JSON.stringify(saved) }]);
    expect(isConfiguredBot("node", "", runtime)).toBe(false);
    expect(isConfiguredBot("LegacyAutomation/1", "", runtime)).toBe(true);
  });
});
