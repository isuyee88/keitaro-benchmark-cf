import { describe, expect, it } from "vitest";
import {
  evaluateUniquenessCookie,
  mergeUniquenessState,
  readUniquenessCookie,
  signUniquenessCookieHeader,
  TOP_SLOTS,
} from "./uniqueness-cookie";

describe("uniqueness-cookie HMAC signed Cookie-first helper (v2)", () => {
  const SECRET = "test-secret-key-0123456789";
  const PREV_SECRET = "old-secret-key-0123456789";

  it("signs & verifies v2, short-circuits when campaign and flows are seen, tracks offer", async () => {
    const now = 1_700_000_000_000;
    const state = mergeUniquenessState({ c: {}, o: {}, f: {} }, "59", "79", 3600, now, "143");
    const header = await signUniquenessCookieHeader(state, SECRET);
    expect(header).toMatch(/^uc=v2\./);

    const cookiePair = header!.split(";")[0]!;
    const read = await readUniquenessCookie(cookiePair, SECRET, "", now + 60_000);
    expect(read.valid).toBe(true);

    const evalHit = evaluateUniquenessCookie(read.state, "59", ["79"], "143", now + 60_000);
    expect(evalHit.hitAll).toBe(true);
    expect(evalHit.campaignSeen).toBe(true);
    expect(evalHit.offerSeen).toBe(true);
    expect(evalHit.perFlow).toEqual({ "79": false });

    const evalOtherOffer = evaluateUniquenessCookie(read.state, "59", ["79"], "146", now + 60_000);
    expect(evalOtherOffer.offerSeen).toBe(false);
    expect(evalOtherOffer.hitAll).toBe(false);

    const evalNewFlow = evaluateUniquenessCookie(read.state, "59", ["79", "80"], "143", now + 60_000);
    expect(evalNewFlow.hitAll).toBe(false);
    expect(evalNewFlow.perFlow).toEqual({ "79": false, "80": true });
  });

  it("reads legacy v1 cookies (numeric campaign/flow values)", async () => {
    const now = 1_700_000_000_000;
    const nowSec = Math.floor(now / 1000);
    // 手工构造旧格式 v1 cookie：payload 的 c/f 值为过期秒(number)
    const b64url = (bytes: Uint8Array) =>
      btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
    const enc = new TextEncoder();
    const payloadObj = { c: { "59": nowSec + 3600 }, f: { "79": nowSec + 3600 } };
    const payloadB64 = b64url(enc.encode(JSON.stringify(payloadObj)));
    const key = await crypto.subtle.importKey("raw", enc.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, [
      "sign",
    ]);
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`uniqueness-cookie:v1:${payloadB64}`)));
    const v1Token = `v1.${payloadB64}.${b64url(sig)}`;

    const read = await readUniquenessCookie(`uc=${v1Token}; Max-Age=100`, SECRET, "", now + 60_000);
    expect(read.valid).toBe(true);
    expect(read.state.c["59"]).toMatchObject({ x: nowSec + 3600 });
    expect(read.state.f["79"]).toBe(nowSec + 3600);
  });

  it("keeps fixed window (t slides, x never extends) and drops expired entries", async () => {
    const now = 1_700_000_000_000;
    const first = mergeUniquenessState({ c: {}, o: {}, f: {} }, "59", "79", 100, now, "143");
    const second = mergeUniquenessState(first, "59", "79", 100, now + 50_000, "143");
    expect(second.c["59"].x).toBe(first.c["59"].x); // 过期点不滑动
    expect(second.c["59"].t).toBe(first.c["59"].t + 50); // 最近访问时间滑动到本次

    const expired = evaluateUniquenessCookie(second, "59", ["79"], "143", now + 101_000);
    expect(expired.hitAll).toBe(false);
    expect(expired.campaignSeen).toBe(false);
  });

  it("caps campaign/offer slots to TOP_SLOTS with edge-in/edge-out (newest visit evicts oldest)", async () => {
    const now = 1_700_000_000_000;
    // 依序访问 4 个 campaign，期望只保留 3 个、最旧的被顶掉
    let state = mergeUniquenessState({ c: {}, o: {}, f: {} }, "c1", null, 3600, now);
    state = mergeUniquenessState(state, "c2", null, 3600, now + 1000);
    state = mergeUniquenessState(state, "c3", null, 3600, now + 2000);
    state = mergeUniquenessState(state, "c4", null, 3600, now + 3000);
    expect(Object.keys(state.c)).toHaveLength(TOP_SLOTS);
    expect(Object.keys(state.c).sort()).toEqual(["c2", "c3", "c4"].sort());
    expect(state.c.c1).toBeUndefined(); // 最旧被顶掉
    expect(state.c.c4.t).toBe(now / 1000 + 3);
  });

  it("rejects tampered cookies and supports previous secret rotation", async () => {
    const now = 1_700_000_000_000;
    const state = mergeUniquenessState({ c: {}, o: {}, f: {} }, "59", "79", 3600, now, "143");
    const header = await signUniquenessCookieHeader(state, PREV_SECRET);
    const cookiePair = header!.split(";")[0]!;

    const rotated = await readUniquenessCookie(cookiePair, SECRET, PREV_SECRET, now + 10_000);
    expect(rotated.valid).toBe(true);
    expect(rotated.state.c["59"]).toBeDefined();

    const tampered = await readUniquenessCookie(`${cookiePair}tampered`, SECRET, PREV_SECRET, now + 10_000);
    expect(tampered.valid).toBe(false);
    expect(tampered.state).toEqual({ c: {}, o: {}, f: {} });
  });
});
