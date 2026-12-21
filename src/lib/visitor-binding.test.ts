import { describe, expect, it } from "vitest";
import { bindingTtlSeconds, verifyVisitorIdentity, visitorCookie, visitorIdentity } from "./visitor-binding";

const SECRET = "browser-signing-test";

describe("authenticated browser visitor identity", () => {
  it("uses a random stable identity distinct from IP, UA and click tokens", async () => {
    const first = await visitorIdentity("", SECRET, "old-secret");
    const second = await visitorIdentity("", SECRET, "old-secret");
    expect(first.visitorKey).toMatch(/^[a-f0-9]{64}$/);
    expect(second.visitorKey).not.toBe(first.visitorKey);
    expect(await visitorIdentity(`ct=per-click-token; __Host-cvb=${first.token}`, SECRET, "old-secret")).toEqual(first);
  });

  it("rotates signatures using the previous secret without changing browser identity", async () => {
    const old = await visitorIdentity("", "old-secret", "");
    const rotated = await visitorIdentity(`__Host-cvb=${old.token}`, SECRET, "old-secret");
    expect(rotated.visitorKey).toBe(old.visitorKey);
    expect(rotated.token).not.toBe(old.token);
    expect(await visitorIdentity(`__Host-cvb=${rotated.token}`, SECRET, "")).toEqual(rotated);
    expect((await visitorIdentity(`__Host-cvb=${old.token}`, SECRET, "")).visitorKey).not.toBe(old.visitorKey);
  });

  it("rejects malformed, duplicated, changed and oversized cookie values", async () => {
    const valid = await visitorIdentity("", SECRET, "");
    for (const header of [
      "__Host-cvb=invalid",
      `__Host-cvb=${valid.token.slice(0, -1)}!`,
      `__Host-cvb=${valid.token}; __Host-cvb=${valid.token}`,
      `ignored=${"a".repeat(8192)}; __Host-cvb=${valid.token}`,
    ]) {
      expect((await visitorIdentity(header, SECRET, "")).visitorKey).not.toBe(valid.visitorKey);
    }
  });

  it("rejects an otherwise valid HMAC generated without the visitor domain separator", async () => {
    const valid = await visitorIdentity("", SECRET, "");
    const id = valid.token.split(".")[1];
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", encoder.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, [
      "sign",
    ]);
    const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(id)));
    const encoded = btoa(String.fromCharCode(...signature))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect((await visitorIdentity(`__Host-cvb=v1.${id}.${encoded}`, SECRET, "")).visitorKey).not.toBe(valid.visitorKey);
  });

  it("keeps cookies host-only, Secure, HttpOnly, SameSite Lax and uses seconds", async () => {
    const identity = await visitorIdentity("", SECRET, "");
    expect(visitorCookie(identity.token)).toBe(
      `__Host-cvb=${identity.token}; Max-Age=31536000; Path=/; Secure; HttpOnly; SameSite=Lax`,
    );
    expect(bindingTtlSeconds(null)).toBe(86_400);
    expect(bindingTtlSeconds(0)).toBe(86_400);
    expect(bindingTtlSeconds(3600)).toBe(3600);
  });

  it("verifies existing cookies without minting a new identity on rotation or invalid headers", async () => {
    const current = await visitorIdentity("", SECRET, "");
    const old = await visitorIdentity("", "old-secret", "");
    expect(await verifyVisitorIdentity(`__Host-cvb=${current.token}`, SECRET, "old-secret")).toBe(current.visitorKey);
    expect(await verifyVisitorIdentity(`__Host-cvb=${old.token}`, SECRET, "old-secret")).toBe(old.visitorKey);
    expect(await verifyVisitorIdentity(`__Host-cvb=${old.token}`, SECRET, "")).toBeNull();
    expect(await verifyVisitorIdentity("", SECRET, "old-secret")).toBeNull();
    expect(
      await verifyVisitorIdentity(`__Host-cvb=${current.token}; __Host-cvb=${current.token}`, SECRET, ""),
    ).toBeNull();
    expect(
      await verifyVisitorIdentity(`ignored=${"a".repeat(8192)}; __Host-cvb=${current.token}`, SECRET, ""),
    ).toBeNull();
  });
});
