import { describe, expect, it } from "vitest";
import { canonicalJson, runtimeVersionDigest } from "./runtime-version-codec";
import { sha256HexText } from "./crypto-primitives";

describe("runtime-version-codec (B05)", () => {
  it("canonicalJson sorts object keys and preserves array order", () => {
    expect(canonicalJson({ b: 2, a: 1 })).toBe(`{"a":1,"b":2}`);
    expect(canonicalJson([{ z: 1 }, { a: 2 }])).toBe(`[{"z":1},{"a":2}]`);
    expect(canonicalJson("a:b")).toBe(JSON.stringify("a:b"));
  });
  it("canonicalJson is stable across key insertion orders (version ID must not drift)", () => {
    expect(canonicalJson({ flowId: "1", campaignId: "2", pool: [{ landingId: "l", weight: 1 }] })).toBe(
      canonicalJson({ pool: [{ landingId: "l", weight: 1 }], campaignId: "2", flowId: "1" }),
    );
  });
  it("runtimeVersionDigest equals sha256HexText (sha256 of UTF-8)", async () => {
    expect(await runtimeVersionDigest("abc")).toBe(await sha256HexText("abc"));
    expect(await runtimeVersionDigest("")).toBe(await sha256HexText(""));
  });
  it("digest of a canonical JSON is length 64 lowercase hex", async () => {
    const digest = await runtimeVersionDigest(canonicalJson({ a: [1, 2, { b: "x" }], c: null }));
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
  });
});
