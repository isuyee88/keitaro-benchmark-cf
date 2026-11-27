import { describe, expect, it } from "vitest";
import { importUaRules, matchUaRule, mergeUaRules, routingUaRules, validateUaRules, type BotUaRule } from "./bot-ua";
import seed from "./bot-ua-seed.json";

const rule = (changes: Partial<BotUaRule> = {}): BotUaRule => ({
  id: "custom-node",
  pattern: "node",
  match: "exact",
  enabled: true,
  category: "programmatic",
  source: "manual",
  comment: "",
  ...changes,
});

describe("editable Bot UA catalog", () => {
  it("validates the public snapshot and keeps ordinary browser and app identities out of enabled matches", () => {
    const rules = seed.rules as BotUaRule[];
    expect(validateUaRules(rules)).toBeNull();
    for (const ua of [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
      "Mozilla/5.0 (X11; Linux x86_64; rv:144.0) Gecko/20100101 Firefox/144.0",
      "WhatsApp/2.25.1",
      "Mozilla/5.0 NodeBrowser/1.0",
    ])
      expect(matchUaRule(ua, rules)).toBeNull();
    expect(matchUaRule("node", rules)?.match).toBe("exact");
    expect(matchUaRule("undici", rules)).not.toBeNull();
    expect(matchUaRule("Mozilla/5.0 B2bSharedFlow", rules)?.source).toBe("local-confirmed");
  });
  it("recognizes exact script UAs without matching a browser containing the same word", () => {
    expect(matchUaRule("node", [rule()])?.id).toBe("custom-node");
    expect(matchUaRule("NODE", [rule()])?.id).toBe("custom-node");
    expect(matchUaRule("Mozilla/5.0 NodeBrowser/1.0", [rule()])).toBeNull();
    expect(matchUaRule("node/22", [rule()])).toBeNull();
  });
  it("supports explicit prefix/contains, literal metacharacters, and disabled rules", () => {
    expect(matchUaRule("undici/7", [rule({ pattern: "undici/", match: "prefix" })])).not.toBeNull();
    expect(matchUaRule("Mozilla undici/7", [rule({ pattern: "undici/", match: "prefix" })])).toBeNull();
    expect(matchUaRule("Mozilla ExampleBot/2.0", [rule({ pattern: "ExampleBot/", match: "contains" })])).not.toBeNull();
    expect(matchUaRule("anything", [rule({ pattern: ".*", match: "contains" })])).toBeNull();
    expect(matchUaRule("node", [rule({ enabled: false })])).toBeNull();
  });
  it("merges new public entries without replacing local edits or re-enabling entries", () => {
    const existing = [rule({ pattern: "my-test-client", enabled: false })];
    const merged = mergeUaRules(existing, [rule(), rule({ id: "new", pattern: "curl/", match: "prefix" })]);
    expect(merged).toEqual([...existing, rule({ id: "new", pattern: "curl/", match: "prefix" })]);
    expect(existing).toHaveLength(1);
    expect(mergeUaRules(merged, merged)).toEqual(merged);
  });
  it("rejects duplicate IDs, empty/huge patterns, invalid matching and unbounded catalogs", () => {
    expect(validateUaRules([rule()])).toBeNull();
    expect(validateUaRules([rule(), rule()])).not.toBeNull();
    expect(validateUaRules([rule({ pattern: " " })])).not.toBeNull();
    expect(validateUaRules([rule({ pattern: "a".repeat(257) })])).not.toBeNull();
    expect(validateUaRules([rule({ match: "regex" as never })])).not.toBeNull();
    expect(validateUaRules(Array.from({ length: 1001 }, (_, i) => rule({ id: `r${i}` })))).not.toBeNull();
  });
  it("moves identical legacy signatures to catalog control while preserving unrelated manual entries", () => {
    const imported = importUaRules([], [rule()], " node \nManualAutomation");
    expect(imported.extraSignatures).toBe("ManualAutomation");
    expect(imported.rules).toEqual([rule()]);
    const disabled = imported.rules.map((r) => ({ ...r, enabled: false }));
    expect(importUaRules(disabled, [rule()], imported.extraSignatures).rules).toEqual(disabled);
  });
  it("bounds serialized UTF-8 bytes as well as character counts", () => {
    const rules = Array.from({ length: 500 }, (_, i) => rule({ id: `r${i}`, comment: "测".repeat(500) }));
    expect(validateUaRules(rules)).not.toBeNull();
  });
  it("keeps only enabled matching data in Campaign snapshots", () => {
    const input = [
      rule({ comment: "private editing note", source: "public-source" }),
      rule({ id: "disabled", enabled: false }),
    ];
    const projected = routingUaRules(input);
    expect(projected).toEqual([rule({ comment: "", source: "", category: "" })]);
    expect(matchUaRule("node", projected)?.id).toBe(input[0].id);
    expect(input[0].comment).toBe("private editing note");
  });
});
