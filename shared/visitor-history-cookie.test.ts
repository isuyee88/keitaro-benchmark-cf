import { describe, it, expect } from "vitest";
import {
  VISITOR_HISTORY_COOKIE_NAME,
  VISITOR_HISTORY_VERSION,
  VISITOR_HISTORY_MAX_ENTRIES,
  VISITOR_HISTORY_MAX_COOKIE_VALUE_BYTES,
  VISITOR_HISTORY_DEFAULT_TTL_SEC,
  createAnonymousVisitorId,
  resolveSharedCookieDomain,
  recordVisitorHistory,
  hasRecentVisit,
  encryptVisitorHistory,
  decryptVisitorHistory,
  readCookieValue,
  formatVisitorHistorySetCookie,
  shouldSuppressVisitorCookie,
  type VisitorHistoryState,
} from "./visitor-history-cookie";

const SECRET_CURRENT = "trk-visitor-cookie-current-secret-2026-abcdef0123456789";
const SECRET_PREVIOUS = "trk-visitor-cookie-previous-secret-2026-9876543210fedcba";
const SECRET_WRONG = "trk-visitor-cookie-wrong-secret-2026-000000000000000000";

describe("visitor-history-cookie constants & anonymous id", () => {
  it("exports expected protocol constants", () => {
    expect(VISITOR_HISTORY_COOKIE_NAME).toBe("__trk_vh");
    expect(VISITOR_HISTORY_VERSION).toBe(1);
    expect(VISITOR_HISTORY_MAX_ENTRIES).toBe(5);
    expect(VISITOR_HISTORY_MAX_COOKIE_VALUE_BYTES).toBe(1024);
    expect(VISITOR_HISTORY_DEFAULT_TTL_SEC).toBe(2592000);
  });

  it("mints 16-char lowercase hex anonymous visitor ids with high entropy", () => {
    const ids = new Set<string>();
    for (let i = 0; i < 64; i += 1) {
      const vid = createAnonymousVisitorId();
      expect(vid).toMatch(/^[0-9a-f]{16}$/);
      ids.add(vid);
    }
    expect(ids.size).toBe(64);
  });
});

describe("resolveSharedCookieDomain", () => {
  it("maps subdomains under the same shared root to a shared leading-dot domain", () => {
    expect(resolveSharedCookieDomain("p.isuyee.com")).toBe(".isuyee.com");
    expect(resolveSharedCookieDomain("em.isuyee.com")).toBe(".isuyee.com");
    expect(resolveSharedCookieDomain("ISUYEE.COM.")).toBe(".isuyee.com");
    expect(resolveSharedCookieDomain("diy.isuyee.com:8443")).toBe(".isuyee.com");
    expect(resolveSharedCookieDomain("diy.suyee.org")).toBe(".suyee.org");
    expect(resolveSharedCookieDomain("p.isenmy.com")).toBe(".isenmy.com");
    expect(resolveSharedCookieDomain("www.liveandletsfly.info")).toBe(".liveandletsfly.info");
    expect(resolveSharedCookieDomain("liveandletsfly.info")).toBe(".liveandletsfly.info");
  });

  it("returns null for unmatched hosts, suffix spoofs, localhost, and IP literals", () => {
    expect(resolveSharedCookieDomain("evil-isuyee.com")).toBeNull();
    expect(resolveSharedCookieDomain("example.com")).toBeNull();
    expect(resolveSharedCookieDomain("localhost")).toBeNull();
    expect(resolveSharedCookieDomain("localhost:8787")).toBeNull();
    expect(resolveSharedCookieDomain("sub.localhost")).toBeNull();
    expect(resolveSharedCookieDomain("127.0.0.1")).toBeNull();
    expect(resolveSharedCookieDomain("127.0.0.1:8787")).toBeNull();
    expect(resolveSharedCookieDomain("[::1]:8787")).toBeNull();
    expect(resolveSharedCookieDomain("::1")).toBeNull();
    expect(resolveSharedCookieDomain("")).toBeNull();
  });

  it("supports custom sharedRoots while still refusing localhost and IP literals", () => {
    expect(resolveSharedCookieDomain("trk.custom.example", ["custom.example"])).toBe(".custom.example");
    expect(resolveSharedCookieDomain("127.0.0.1", ["127.0.0.1"])).toBeNull();
    expect(resolveSharedCookieDomain("localhost", ["localhost"])).toBeNull();
  });
});

describe("recordVisitorHistory", () => {
  it("mints vid when current is null and preserves vid on subsequent updates", () => {
    const first = recordVisitorHistory(null, {
      campaignId: "cmp_01",
      offerId: "off_01",
      landingId: "lp_01",
      ts: 1765520001,
    });
    expect(first.v).toBe(1);
    expect(first.vid).toMatch(/^[0-9a-f]{16}$/);
    expect(first.history).toEqual([{ campaignId: "cmp_01", offerId: "off_01", landingId: "lp_01", ts: 1765520001 }]);

    const second = recordVisitorHistory(first, {
      campaignId: "cmp_02",
      offerId: "off_02",
      landingId: "lp_02",
      ts: 1765520002,
    });
    expect(second.vid).toBe(first.vid);
    expect(second.history).toHaveLength(2);
    expect(second.history[0]?.campaignId).toBe("cmp_02");
    expect(second.history[1]?.campaignId).toBe("cmp_01");
  });

  it("enforces LRU cap at 5 entries and promotes re-visited tuples to index 0", () => {
    let state: VisitorHistoryState | null = null;
    for (let i = 1; i <= 5; i += 1) {
      state = recordVisitorHistory(state, {
        campaignId: `cmp_${i}`,
        offerId: `off_${i}`,
        landingId: `lp_${i}`,
        ts: 1765520000 + i,
      });
    }
    expect(state!.history.map((e) => e.campaignId)).toEqual(["cmp_5", "cmp_4", "cmp_3", "cmp_2", "cmp_1"]);

    // 6th distinct tuple evicts the oldest (cmp_1)
    state = recordVisitorHistory(state, {
      campaignId: "cmp_6",
      offerId: "off_6",
      landingId: "lp_6",
      ts: 1765520006,
    });
    expect(state.history).toHaveLength(5);
    expect(state.history.map((e) => e.campaignId)).toEqual(["cmp_6", "cmp_5", "cmp_4", "cmp_3", "cmp_2"]);

    // Re-visiting cmp_3 promotes it to index 0 and updates ts without creating a duplicate
    state = recordVisitorHistory(state, {
      campaignId: "cmp_3",
      offerId: "off_3",
      landingId: "lp_3",
      ts: 1765520099,
    });
    expect(state.history).toHaveLength(5);
    expect(state.history.map((e) => e.campaignId)).toEqual(["cmp_3", "cmp_6", "cmp_5", "cmp_4", "cmp_2"]);
    expect(state.history[0]?.ts).toBe(1765520099);
  });

  it("sanitizes IDs to printable ASCII <= 64 chars", () => {
    const longDirty = `  cmp_\x00\x1f${"a".repeat(80)}  `;
    const state = recordVisitorHistory(null, {
      campaignId: longDirty,
      offerId: "off\t\n_1",
      landingId: "lp_中文_1",
      ts: 1765520000.9,
    });
    expect(state.history[0]!.campaignId.length).toBeLessThanOrEqual(64);
    expect(state.history[0]!.campaignId).toMatch(/^[\x20-\x7e]*$/);
    expect(state.history[0]!.offerId).toBe("off_1");
    expect(state.history[0]!.landingId).toBe("lp__1");
    expect(state.history[0]!.ts).toBe(1765520000);
  });
});

describe("hasRecentVisit (0-DO fast dedup)", () => {
  const baseTs = 1765520000;
  const state: VisitorHistoryState = {
    v: 1,
    vid: "0123456789abcdef",
    history: [
      { campaignId: "cmp_a", offerId: "off_a", landingId: "lp_a", ts: baseTs },
      { campaignId: "cmp_b", offerId: "off_b", landingId: "", ts: baseTs - 3600 },
    ],
  };

  it("returns true within TTL and false when expired or negative skew", () => {
    expect(
      hasRecentVisit(state, { campaignId: "cmp_a", offerId: "off_a", ttlSeconds: 300, nowSec: baseTs + 300 }),
    ).toBe(true);
    expect(hasRecentVisit(state, { campaignId: "cmp_a", offerId: "off_a", ttlSeconds: 300, nowSec: baseTs })).toBe(
      true,
    );
    expect(
      hasRecentVisit(state, { campaignId: "cmp_a", offerId: "off_a", ttlSeconds: 300, nowSec: baseTs + 301 }),
    ).toBe(false);
    expect(hasRecentVisit(state, { campaignId: "cmp_a", offerId: "off_a", ttlSeconds: 300, nowSec: baseTs - 1 })).toBe(
      false,
    );
  });

  it("matches all provided non-empty fields and rejects mismatched offer/landing/campaign", () => {
    expect(hasRecentVisit(state, { campaignId: "cmp_a", ttlSeconds: 300, nowSec: baseTs + 10 })).toBe(true);
    expect(
      hasRecentVisit(state, { campaignId: "cmp_a", offerId: "off_other", ttlSeconds: 300, nowSec: baseTs + 10 }),
    ).toBe(false);
    expect(
      hasRecentVisit(state, {
        campaignId: "cmp_a",
        offerId: "off_a",
        landingId: "lp_other",
        ttlSeconds: 300,
        nowSec: baseTs + 10,
      }),
    ).toBe(false);
    expect(hasRecentVisit(null, { campaignId: "cmp_a", ttlSeconds: 300, nowSec: baseTs + 10 })).toBe(false);
    expect(hasRecentVisit(state, { ttlSeconds: 300, nowSec: baseTs + 10 })).toBe(false);
  });
});

describe("encryptVisitorHistory / decryptVisitorHistory", () => {
  function buildFiveEntryState(): VisitorHistoryState {
    let state: VisitorHistoryState | null = null;
    for (let i = 1; i <= 5; i += 1) {
      state = recordVisitorHistory(state, {
        campaignId: `cmp${i}`,
        offerId: `off${i}`,
        landingId: `lp${i}`,
        ts: 1765520000 + i * 60,
      });
    }
    return state!;
  }

  it("roundtrips 5 entries cleanly, stays well under 1024 bytes (~240-360B), and leaks zero PII", async () => {
    const state = buildFiveEntryState();
    const token = await encryptVisitorHistory(state, SECRET_CURRENT, ".isuyee.com");

    expect(token).toMatch(/^vh1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
    const byteLen = new TextEncoder().encode(token).byteLength;
    expect(byteLen).toBeLessThanOrEqual(VISITOR_HISTORY_MAX_COOKIE_VALUE_BYTES);
    expect(byteLen).toBeGreaterThanOrEqual(240);
    expect(byteLen).toBeLessThanOrEqual(360);

    // Ciphertext must not contain plaintext IDs or PII markers
    expect(token).not.toContain("cmp1");
    expect(token).not.toContain(state.vid);

    const decoded = await decryptVisitorHistory(token, SECRET_CURRENT, undefined, ".isuyee.com");
    expect(decoded).toEqual(state);
    // Decoded payload contains only v, vid, and history tuples (zero IP/UA/PII)
    expect(Object.keys(decoded!).sort()).toEqual(["history", "v", "vid"]);
  });

  it("supports zero-downtime key rotation via previousSecret and rejects wrong secrets", async () => {
    const state = buildFiveEntryState();
    const token = await encryptVisitorHistory(state, SECRET_PREVIOUS, ".isuyee.com");

    // Decrypts with currentSecret + previousSecret fallback
    const rotated = await decryptVisitorHistory(token, SECRET_CURRENT, SECRET_PREVIOUS, ".isuyee.com");
    expect(rotated).toEqual(state);

    // Fails without previousSecret
    expect(await decryptVisitorHistory(token, SECRET_CURRENT, undefined, ".isuyee.com")).toBeNull();
    // Fails with wrong secret
    expect(await decryptVisitorHistory(token, SECRET_WRONG, SECRET_WRONG, ".isuyee.com")).toBeNull();
  });

  it("binds AAD to domainScope so cross-domain replay fails cleanly", async () => {
    const state = buildFiveEntryState();
    const token = await encryptVisitorHistory(state, SECRET_CURRENT, ".isuyee.com");

    expect(await decryptVisitorHistory(token, SECRET_CURRENT, undefined, ".isuyee.com")).toEqual(state);
    expect(await decryptVisitorHistory(token, SECRET_CURRENT, undefined, ".suyee.org")).toBeNull();
    expect(await decryptVisitorHistory(token, SECRET_CURRENT, undefined, "p.isuyee.com")).toBeNull();
  });

  it("returns null cleanly (never throws) on tampered ciphertext, wrong version, or malformed tokens", async () => {
    const state = buildFiveEntryState();
    const token = await encryptVisitorHistory(state, SECRET_CURRENT, ".isuyee.com");
    const parts = token.split(".");
    const tamperedCipher = `${parts[0]}.${parts[1]}.${parts[2]!.slice(0, -1)}${parts[2]!.endsWith("A") ? "B" : "A"}`;
    const tamperedIv = `${parts[0]}.${parts[1]!.slice(0, -1)}${parts[1]!.endsWith("A") ? "B" : "A"}.${parts[2]}`;

    const badInputs = [
      "",
      "vh1",
      "vh2." + parts[1] + "." + parts[2],
      tamperedCipher,
      tamperedIv,
      "vh1.not-valid-iv.abc",
      "vh1.AAAAAAAAAAAAAAAA.BBBB",
      "x".repeat(VISITOR_HISTORY_MAX_COOKIE_VALUE_BYTES + 1),
    ];

    for (const bad of badInputs) {
      await expect(decryptVisitorHistory(bad, SECRET_CURRENT, SECRET_PREVIOUS, ".isuyee.com")).resolves.toBeNull();
    }
  });

  it("rejects short secrets (< 32 chars) and enforces 1024-byte ceiling on encrypt", async () => {
    const state = buildFiveEntryState();
    await expect(encryptVisitorHistory(state, "short-secret", ".isuyee.com")).rejects.toThrow();

    // 5 entries with max 64-char fields across all 3 slots would exceed 1024B
    const oversized: VisitorHistoryState = {
      v: 1,
      vid: "0123456789abcdef",
      history: Array.from({ length: 5 }, (_, idx) => ({
        campaignId: `c${idx}_${"x".repeat(61)}`,
        offerId: `o${idx}_${"y".repeat(61)}`,
        landingId: `l${idx}_${"z".repeat(61)}`,
        ts: 1765520000 + idx,
      })),
    };
    await expect(encryptVisitorHistory(oversized, SECRET_CURRENT, ".isuyee.com")).rejects.toThrow();
  });
});

describe("readCookieValue, formatVisitorHistorySetCookie & shouldSuppressVisitorCookie", () => {
  it("reads __trk_vh or named cookie from a Cookie header", () => {
    const header = "foo=bar; __trk_vh=vh1.abc.def; tc_consent=granted";
    expect(readCookieValue(header)).toBe("vh1.abc.def");
    expect(readCookieValue(header, "tc_consent")).toBe("granted");
    expect(readCookieValue(header, "missing")).toBeNull();
    expect(readCookieValue(null)).toBeNull();
    expect(readCookieValue(undefined)).toBeNull();
  });

  it("formats Set-Cookie with HttpOnly, SameSite=Lax, optional Domain, and default Secure", () => {
    const shared = formatVisitorHistorySetCookie("vh1.iv.ct", { domain: ".isuyee.com" });
    expect(shared).toBe(
      "__trk_vh=vh1.iv.ct; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax; Domain=.isuyee.com; Secure",
    );

    const hostOnly = formatVisitorHistorySetCookie("vh1.iv.ct", { domain: null, maxAgeSeconds: 3600, secure: false });
    expect(hostOnly).toBe("__trk_vh=vh1.iv.ct; Path=/; Max-Age=3600; HttpOnly; SameSite=Lax");
  });

  it("suppresses Set-Cookie on Sec-GPC: 1, DNT: 1, tc_consent=denied, or allowCollectingData=false", () => {
    expect(shouldSuppressVisitorCookie(new Headers())).toBe(false);
    expect(shouldSuppressVisitorCookie(new Headers(), { allowCollectingData: false })).toBe(true);
    expect(shouldSuppressVisitorCookie(new Headers({ "Sec-GPC": "1" }))).toBe(true);
    expect(shouldSuppressVisitorCookie(new Headers({ DNT: "1" }))).toBe(true);
    expect(shouldSuppressVisitorCookie(new Headers({ "Sec-GPC": "1", DNT: "1" }), { honorGpc: false })).toBe(false);
    expect(shouldSuppressVisitorCookie(new Headers({ Cookie: "foo=1; tc_consent=denied; bar=2" }))).toBe(true);
    expect(shouldSuppressVisitorCookie(new Headers({ Cookie: "tc_consent=granted" }))).toBe(false);
  });
});
