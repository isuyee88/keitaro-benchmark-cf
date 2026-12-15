import { describe, expect, it } from "vitest";
import {
  base64UrlDecode,
  base64UrlEncode,
  constantTimeEqualBytes,
  sha256HexBytes,
  sha256HexText,
  tryBase64UrlDecode,
} from "./crypto-primitives";

const enc = (s: string) => new TextEncoder().encode(s);

describe("sha256 (B04 crypto-primitives)", () => {
  it("RFC 4868 known vectors", async () => {
    expect(await sha256HexText("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(await sha256HexText("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  it("hexBytes and hexText agree; non-ASCII preserved", async () => {
    const utf = "雪×😀";
    expect(await sha256HexBytes(enc(utf))).toBe(await sha256HexText(utf));
  });
});

describe("constantTimeEqualBytes", () => {
  it("equal arrays -> true (including zero length)", () => {
    expect(constantTimeEqualBytes(new Uint8Array(0), new Uint8Array(0))).toBe(true);
    expect(constantTimeEqualBytes(enc("sig"), enc("sig"))).toBe(true);
  });
  it("first-byte difference -> false", () => {
    expect(constantTimeEqualBytes(enc("aaaa"), enc("baaa"))).toBe(false);
  });
  it("length mismatch -> false (never compares contents)", () => {
    expect(constantTimeEqualBytes(enc("short"), enc("a-longer-one"))).toBe(false);
    expect(constantTimeEqualBytes(new Uint8Array(0), enc("x"))).toBe(false);
  });
  it("single trailing-byte difference -> false", () => {
    expect(constantTimeEqualBytes(enc("aaab"), enc("aaaa"))).toBe(false);
  });
});

describe("base64url (B04 crypto-primitives)", () => {
  it("encode is unpadded url-safe base64 and round-trips", () => {
    const bytes = new Uint8Array([0, 1, 254, 255, 123, 45, 67, 89, 0, 0, 1]);
    const encoded = base64UrlEncode(bytes);
    expect(encoded).not.toContain("=");
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(base64UrlDecode(encoded)).toEqual(bytes);
  });
  it("encode('hello') matches base64url of UTF-8", () => {
    expect(base64UrlEncode(enc("hello"))).toBe("aGVsbG8");
    expect(String.fromCharCode(...Array.from(base64UrlDecode("aGVsbG8")))).toBe("hello");
  });
  it("empty input handled", () => {
    expect(base64UrlEncode(new Uint8Array(0))).toBe("");
    expect(tryBase64UrlDecode("")).toEqual(new Uint8Array(0));
  });
  it("throw decoder rejects invalid charset, tries version returns null", () => {
    expect(() => base64UrlDecode("a+b/c=")).toThrow();
    expect(() => base64UrlDecode("!!")).toThrow();
    expect(tryBase64UrlDecode("a+b/c=")).toBeNull();
    expect(tryBase64UrlDecode("!!")).toBeNull();
  });
  it("url-safe alphabet (- and _) encodes stably and round-trips", () => {
    const bytes = new Uint8Array([0xfb, 0xff, 0xbf, 0xfe]);
    const encoded = base64UrlEncode(bytes);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(base64UrlDecode(encoded)).toEqual(bytes);
  });
  it("standard alphabet (+, /, =) is rejected by the decoder", () => {
    expect(() => base64UrlDecode("aGVsbG8=")).toThrow();
    expect(() => base64UrlDecode("a+b/c=")).toThrow();
    expect(tryBase64UrlDecode("aGVsbG8=")).toBeNull();
  });
});
