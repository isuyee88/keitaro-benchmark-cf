import { describe, expect, it } from "vitest";
import { detectTlsStack, isScriptTlsStack } from "./tls-stack";

describe("tls-stack registry", () => {
  it("detects node and curl by cipher SHA1", () => {
    expect(detectTlsStack({ tlsClientCiphersSha1: "kXrN3VEKDdzz2cPKTQaKzpxVTxQ=" })).toBe("node");
    expect(detectTlsStack({ tlsClientCiphersSha1: "kTkJ+HAwBvIuoPFncb1wEDLcgfg=" })).toBe("curl");
  });
  it("falls back to tls_lite", () => {
    expect(detectTlsStack({ tls_lite: "t1_3lbjct7o" })).toBe("node");
    expect(detectTlsStack({ tls_lite: "t1_xeygzhba" })).toBe("curl");
  });
  it("returns unknown for real browsers and missing input", () => {
    expect(detectTlsStack({ tlsClientCiphersSha1: "3HTt3+R/6BL3zeALJDSq0pR1yOQ=" })).toBe("unknown");
    expect(detectTlsStack({})).toBe("unknown");
  });
  it("marks every non-unknown as script", () => {
    expect(isScriptTlsStack("node")).toBe(true);
    expect(isScriptTlsStack("unknown")).toBe(false);
  });
});
