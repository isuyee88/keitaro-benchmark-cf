import { describe, expect, it } from "vitest";
import { matchUaRule, mergeUaRules, validateUaRules, type BotUaRule } from "./bot-ua";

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
});
