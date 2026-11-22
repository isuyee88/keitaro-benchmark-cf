import { describe, expect, it } from "vitest";

import {
  deriveClickId,
  formatSid,
  newClickIds,
  parseSid,
  resolveSidClickIds,
  uuidV7Timestamp,
  visitorKey,
} from "./click-ids";

const SECRET = "click-ids-test-secret-0123456789abcdef";
const NOW = Date.parse("2026-11-23T08:00:00.123Z");

describe("readable click IDs (sid) and UUIDv7 click IDs", () => {
  it("formats stable segments first: vkey . visitN . click part", async () => {
    const ids = await newClickIds(SECRET, { basis: "cookie:v-1", visitN: 2, now: NOW, random: () => 0.5 });
    expect(ids.sid).toMatch(/^[0-9a-z]{8}\.2\.[0-9a-z]{14}$/);
    expect(ids.sid.startsWith(ids.vkey + ".")).toBe(true);
    const next = await newClickIds(SECRET, { basis: "cookie:v-1", visitN: 3, now: NOW + 5000, random: () => 0.1 });
    expect(next.vkey).toBe(ids.vkey);
    expect(next.sid.split(".")[0]).toBe(ids.sid.split(".")[0]);
  });

  it("produces RFC 9562 UUIDv7 click IDs that carry the click time", async () => {
    const ids = await newClickIds(SECRET, { basis: "ipua:1.2.3.4|ua", visitN: 1, now: NOW, random: () => 0.25 });
    expect(ids.clickId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(uuidV7Timestamp(ids.clickId)).toBe(NOW);
    expect(uuidV7Timestamp(crypto.randomUUID())).toBeNull();
  });

  it("re-derives the same click ID from the sid alone", async () => {
    const ids = await newClickIds(SECRET, { basis: "cookie:v-9", visitN: 4, now: NOW, random: () => 0.75 });
    expect(await resolveSidClickIds(ids.sid, [SECRET])).toEqual([ids.clickId]);
  });

  it("visit count is display-only and does not change the click ID", async () => {
    const parts = parseSid((await newClickIds(SECRET, { basis: "b", visitN: 1, now: NOW, random: () => 0.3 })).sid)!;
    const a = await deriveClickId(SECRET, parts);
    const b = (await resolveSidClickIds(formatSid({ ...parts, visitN: 7 }), [SECRET]))[0];
    expect(b).toBe(a);
  });

  it("different secrets, visitors or random parts produce different click IDs", async () => {
    const parts = { vkey: await visitorKey(SECRET, "b"), ts: NOW, rand24: 42 };
    const base = await deriveClickId(SECRET, parts);
    expect(await deriveClickId("another-secret-value-0123456789abcd", parts)).not.toBe(base);
    expect(await deriveClickId(SECRET, { ...parts, vkey: await visitorKey(SECRET, "c") })).not.toBe(base);
    expect(await deriveClickId(SECRET, { ...parts, rand24: 43 })).not.toBe(base);
  });

  it("resolves both secrets during rotation, current first", async () => {
    const ids = await newClickIds(SECRET, { basis: "b", visitN: 1, now: NOW, random: () => 0.9 });
    const candidates = await resolveSidClickIds(ids.sid, ["new-secret-value-0123456789abcdefgh", SECRET]);
    expect(candidates).toHaveLength(2);
    expect(candidates[1]).toBe(ids.clickId);
  });

  it("rejects malformed sids and out-of-range parts", async () => {
    for (const bad of [
      "",
      "abc",
      "k3j9x2ab.0.mfzq3c1x40c8z1",
      "K3J9X2AB.1.mfzq3c1x40c8z1",
      "k3j9x2ab.1.short",
      "k3j9x2ab.1.mfzq3c1x4zzzzz",
    ])
      expect(parseSid(bad)).toBeNull();
    expect(await resolveSidClickIds("not-a-sid", [SECRET])).toEqual([]);
    expect(() => formatSid({ vkey: "short", visitN: 1, ts: NOW, rand24: 1 })).toThrow();
    expect(() => formatSid({ vkey: "abcdefgh", visitN: 1_000_000, ts: NOW, rand24: 1 })).toThrow();
  });

  it("clamps visit count into 1..999999", async () => {
    expect((await newClickIds(SECRET, { basis: "b", visitN: 0, now: NOW, random: () => 0 })).sid.split(".")[1]).toBe(
      "1",
    );
    expect(
      (await newClickIds(SECRET, { basis: "b", visitN: 5_000_000, now: NOW, random: () => 0 })).sid.split(".")[1],
    ).toBe("999999");
  });
});
