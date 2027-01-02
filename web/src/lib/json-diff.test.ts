import { describe, expect, it } from "vitest";
import { computeLineDiff, formatJsonText } from "./json-diff";

describe("#1956 PR-3: json-diff utility", () => {
  it("pretty-prints valid JSON objects and JSON strings, preserving raw non-JSON text", () => {
    expect(formatJsonText({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(formatJsonText('{"ok":true}')).toBe('{\n  "ok": true\n}');
    expect(formatJsonText("plain text response")).toBe("plain text response");
  });

  it("computes added, removed, and unchanged lines between two payloads", () => {
    const diff = computeLineDiff({ mode: "kv", ttl: 60 }, { mode: "d1_replica", ttl: 300 });
    expect(diff.some((d) => d.kind === "remove" && d.text.includes('"kv"'))).toBe(true);
    expect(diff.some((d) => d.kind === "add" && d.text.includes('"d1_replica"'))).toBe(true);
    expect(diff.some((d) => d.kind === "same" && d.text === "{")).toBe(true);
  });
});
