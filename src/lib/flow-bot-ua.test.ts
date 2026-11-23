import { describe, it, expect } from "vitest";
import { parseFlowBotUaPatterns, matchesFlowBotUa, type CustomBotUaPattern } from "./flow-bot-ua";

describe("parseFlowBotUaPatterns", () => {
  it("returns empty for null/undefined/empty", () => {
    expect(parseFlowBotUaPatterns(null)).toEqual([]);
    expect(parseFlowBotUaPatterns(undefined)).toEqual([]);
    expect(parseFlowBotUaPatterns("")).toEqual([]);
    expect(parseFlowBotUaPatterns("  ")).toEqual([]);
  });

  it("returns empty for invalid JSON", () => {
    expect(parseFlowBotUaPatterns("{invalid")).toEqual([]);
    expect(parseFlowBotUaPatterns("not-json")).toEqual([]);
  });

  it("returns empty for non-array JSON", () => {
    expect(parseFlowBotUaPatterns('{"foo":"bar"}')).toEqual([]);
    expect(parseFlowBotUaPatterns('"string"')).toEqual([]);
  });

  it("filters out disabled patterns", () => {
    const json = JSON.stringify([
      { pattern: "bot1", enabled: true, comment: "active" },
      { pattern: "bot2", enabled: false, comment: "disabled" },
    ]);
    const result = parseFlowBotUaPatterns(json);
    expect(result).toHaveLength(1);
    expect(result[0].pattern).toBe("bot1");
  });

  it("filters out malformed items", () => {
    const json = JSON.stringify([
      { pattern: "ok", enabled: true, comment: "" },
      null,
      "string",
      { pattern: "missing-enabled", comment: "bad" },
    ]);
    const result = parseFlowBotUaPatterns(json);
    expect(result).toHaveLength(1);
    expect(result[0].pattern).toBe("ok");
  });
});

describe("matchesFlowBotUa", () => {
  const patterns: CustomBotUaPattern[] = [
    { pattern: "MyBot", enabled: true, comment: "Custom crawler" },
    { pattern: "^TestAgent/", enabled: true, comment: "Test tool" },
  ];

  it("matches case-insensitively", () => {
    expect(matchesFlowBotUa("MyBot/1.0", patterns)).toBe(true);
    expect(matchesFlowBotUa("mybot/1.0", patterns)).toBe(true);
    expect(matchesFlowBotUa("MYBOT", patterns)).toBe(true);
  });

  it("matches an anchored prefix only at the start", () => {
    expect(matchesFlowBotUa("TestAgent/2.1", patterns)).toBe(true);
    expect(matchesFlowBotUa("prefix TestAgent/10.99", patterns)).toBe(false);
  });

  it("returns false for non-matching UA", () => {
    expect(matchesFlowBotUa("Mozilla/5.0", patterns)).toBe(false);
    expect(matchesFlowBotUa("Chrome/120", patterns)).toBe(false);
  });

  it("skips invalid regex without crashing", () => {
    const badPatterns: CustomBotUaPattern[] = [
      { pattern: "[unclosed", enabled: true, comment: "malformed" },
      { pattern: "GoodBot", enabled: true, comment: "valid" },
    ];
    expect(matchesFlowBotUa("GoodBot/1", badPatterns)).toBe(true);
    expect(matchesFlowBotUa("[unclosed", badPatterns)).toBe(false); // 跳过坏正则，不匹配
  });

  it("rejects syntactically valid but unsupported regex and honors disabled entries", () => {
    expect(matchesFlowBotUa("abab", [{ pattern: "(ab)+", enabled: true, comment: "" }])).toBe(false);
    expect(matchesFlowBotUa("Runner", [{ pattern: "Runner", enabled: false, comment: "" }])).toBe(false);
  });

  it("supports literal alternatives, optional anchors and escaped metacharacters", () => {
    const anchored = [{ pattern: String.raw`^Runner\.1$|TestAgent/`, enabled: true, comment: "" }];
    expect(matchesFlowBotUa("RUNNER.1", anchored)).toBe(true);
    expect(matchesFlowBotUa("prefix Runner.1", anchored)).toBe(false);
    expect(matchesFlowBotUa("RunnerX1", anchored)).toBe(false);
    expect(matchesFlowBotUa("Mozilla TestAgent/2.1", anchored)).toBe(true);
  });

  it("returns false for empty patterns", () => {
    expect(matchesFlowBotUa("anything", [])).toBe(false);
  });
});
