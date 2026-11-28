import { test } from "node:test";
import assert from "node:assert/strict";
import { literalUaPattern, buildUaSeed } from "./build-bot-ua-seed.mjs";

test("only translates literal patterns, preserving anchors and rejecting regex semantics", () => {
  assert.deepEqual(literalUaPattern("^node$"), { match: "exact", pattern: "node" });
  assert.deepEqual(literalUaPattern("^curl\\/"), { match: "prefix", pattern: "curl/" });
  assert.deepEqual(literalUaPattern("ExampleBot\\/"), { match: "contains", pattern: "ExampleBot/" });
  for (const p of [".*", "bot|spider", "Mozilla.*Chrome", "\\d+", "[abc]", "x{2}", "foo$", "a"]) {
    assert.equal(literalUaPattern(p), null);
  }
});

test("skips forbidden and unknown sources, keeps ambiguous identities disabled, and includes the confirmed local test", () => {
  const entry = (id, pattern, categories = ["programmatic"], forbidden = []) => ({
    id,
    categories,
    pattern: { accepted: [pattern], forbidden },
  });
  const raw = JSON.stringify([
    entry("node", "^node$"),
    entry("testbot", "TestBot/", ["monitor"]),
    entry("ambiguous", "WhatsApp", ["social"]),
    entry("unsafe", "validBot", ["tool"], ["human"]),
    entry("unknown", "MysteryBot", ["unknown"]),
    entry("complex", "foo|bar"),
  ]);
  const seed = buildUaSeed(raw, "Nikto\nMozilla\nsqlmap\n", "2026-11-28");
  assert.equal(seed.rules.find((r) => r.id === "arcjet:node:0").match, "exact");
  assert.equal(seed.rules.find((r) => r.pattern === "WhatsApp").enabled, false);
  assert.ok(!seed.rules.some((r) => r.id.includes("unsafe") || r.id.includes("unknown") || r.id.includes("complex")));
  assert.ok(seed.rules.some((r) => r.pattern === "Nikto"));
  assert.ok(!seed.rules.some((r) => r.pattern === "Mozilla"));
  assert.ok(seed.rules.some((r) => r.pattern === "Mozilla/5.0 B2bSharedFlow" && r.match === "exact"));
  assert.equal(seed.sources[0].sha256.length, 64);
});
