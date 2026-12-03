import { describe, expect, it } from "vitest";
import {
  evaluateUniquenessCookie,
  mergeUniquenessState,
  readUniquenessCookie,
  signUniquenessCookieHeader,
} from "./uniqueness-cookie";

describe("uniqueness-cookie HMAC signed Cookie-first helper", () => {
  const SECRET = "test-secret-key-0123456789";
  const PREV_SECRET = "old-secret-key-0123456789";

  it("signs, verifies, and short-circuits returning visitors when campaign and flows are seen", async () => {
    const now = 1_700_000_000_000;
    const state = mergeUniquenessState({ c: {}, f: {} }, "59", "79", 3600, now);
    const header = await signUniquenessCookieHeader(state, SECRET);
    expect(header).toMatch(/^uc=v1\./);

    const cookiePair = header!.split(";")[0]!;
    const read = await readUniquenessCookie(cookiePair, SECRET, "", now + 60_000);
    expect(read.valid).toBe(true);

    const evalHit = evaluateUniquenessCookie(read.state, "59", ["79"], now + 60_000);
    expect(evalHit.hitAll).toBe(true);
    expect(evalHit.campaignSeen).toBe(true);
    expect(evalHit.perFlow).toEqual({ "79": false });

    const evalNewFlow = evaluateUniquenessCookie(read.state, "59", ["79", "80"], now + 60_000);
    expect(evalNewFlow.hitAll).toBe(false);
    expect(evalNewFlow.perFlow).toEqual({ "79": false, "80": true });
  });

  it("rejects tampered cookies and supports previous secret rotation", async () => {
    const now = 1_700_000_000_000;
    const state = mergeUniquenessState({ c: {}, f: {} }, "59", "79", 3600, now);
    const header = await signUniquenessCookieHeader(state, PREV_SECRET);
    const cookiePair = header!.split(";")[0]!;

    const rotated = await readUniquenessCookie(cookiePair, SECRET, PREV_SECRET, now + 10_000);
    expect(rotated.valid).toBe(true);
    expect(rotated.state.c["59"]).toBeDefined();

    const tampered = await readUniquenessCookie(`${cookiePair}tampered`, SECRET, PREV_SECRET, now + 10_000);
    expect(tampered.valid).toBe(false);
    expect(tampered.state).toEqual({ c: {}, f: {} });
  });

  it("keeps fixed window (never slides expiry) and drops expired entries", async () => {
    const now = 1_700_000_000_000;
    const first = mergeUniquenessState({ c: {}, f: {} }, "59", "79", 100, now);
    const second = mergeUniquenessState(first, "59", "79", 100, now + 50_000);
    expect(second.c["59"]).toBe(first.c["59"]);

    const expired = evaluateUniquenessCookie(second, "59", ["79"], now + 101_000);
    expect(expired.hitAll).toBe(false);
    expect(expired.campaignSeen).toBe(false);
  });
});
