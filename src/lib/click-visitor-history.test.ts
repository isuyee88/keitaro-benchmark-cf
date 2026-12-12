import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { createCt3 } from "../lib/ct3";
import { resetLiveConfigCacheMemos } from "../lib/live-config-cache";
import { edgeCacheDouble, resetEdgeCache } from "../lib/testing/edge-cache-double";
import {
  VISITOR_HISTORY_COOKIE_NAME,
  decryptVisitorHistory,
  encryptVisitorHistory,
  recordVisitorHistory,
} from "../../shared/visitor-history-cookie";
import {
  buildClickVisitorHistorySetCookie,
  canShortCircuitWithVisitorHistory,
  readClickVisitorHistory,
} from "./click-visitor-history";
import type { Ct3TokenPayload } from "../types";

vi.mock("../lib/edge-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/edge-cache")>()),
  edgeCache: () => edgeCacheDouble.kv,
}));

const CLICK_SECRET = "secret-test-A";
const CLICK_PREV = "secret-test-B";
const VH_SECRET = "visitor-cookie-secret-current-32chars-min-0001";
const VH_PREV_SECRET = "visitor-cookie-secret-previous-32chars-min-0002";
const ct3 = createCt3();

const OFFER_JSON = JSON.stringify({
  offerId: "offer-1",
  alias: "o1",
  url: "https://offer.example/landing",
  campaignId: "camp-1",
});

function makePayload(over: Partial<Ct3TokenPayload> = {}): Ct3TokenPayload {
  return {
    clickId: `click-${Math.random().toString(36).slice(2)}`,
    campaignId: "camp-1",
    offerId: "offer-1",
    flowId: "",
    landingId: "landing-1",
    variant: "v1",
    issuedAt: new Date().toISOString(),
    ...over,
  };
}

function makeClickEnv(
  over: Record<string, unknown> = {},
  opts: {
    offerJson?: string | null;
    campaignJson?: string | null;
    flowsJson?: string | null;
    extraKv?: Record<string, string>;
  } = {},
) {
  const writeDataPoint = vi.fn();
  const extraKv = opts.extraKv ?? {};
  const offerJson = opts.offerJson === undefined ? OFFER_JSON : opts.offerJson;
  const kvGet = vi.fn(async (key: string) => {
    if (key in extraKv) return extraKv[key];
    if (key.startsWith("offer:")) return offerJson;
    if (key.startsWith("campaign:")) return opts.campaignJson ?? null;
    if (key.startsWith("flows:")) return opts.flowsJson ?? null;
    return null;
  });
  const uniqueStub = {
    isUnique: vi.fn().mockResolvedValue({ isUnique: true, dupe: "ip_ua" }),
    isUniqueBatch: vi.fn().mockResolvedValue({ isUnique: true, dupe: "ip_ua", perFlow: {} }),
  };
  const globalUniqueStub = {
    isUnique: vi.fn().mockResolvedValue({ isUnique: true }),
  };
  const env: Record<string, unknown> = {
    ENVIRONMENT: "test",
    CLICK_TOKEN_SECRET: CLICK_SECRET,
    CLICK_TOKEN_SECRET_PREVIOUS: CLICK_PREV,
    POSTBACK_KEY: "postback-test",
    CLICK_AE: { writeDataPoint } as unknown as AnalyticsEngineDataset,
    DOMAIN_CONFIG_CACHE: { get: kvGet } as unknown as KVNamespace,
    LANDING_PAGE_CACHE: { get: vi.fn() } as unknown as KVNamespace,
    UNIQUE_DO: {
      idFromName: vi.fn(() => ({}) as never),
      get: vi.fn(() => uniqueStub),
    } as unknown as DurableObjectNamespace,
    GLOBAL_UNIQUE_DO: {
      idFromName: vi.fn(() => ({}) as never),
      get: vi.fn(() => globalUniqueStub),
    } as unknown as DurableObjectNamespace,
    DB: null as never,
    ...over,
  };
  return { env, uniqueStub, globalUniqueStub, writeDataPoint, kvGet };
}

function getSetCookies(res: Response): string[] {
  const headers = res.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === "function") {
    return headers.getSetCookie();
  }
  const single = res.headers.get("set-cookie");
  return single ? [single] : [];
}

function extractCookiePair(setCookies: string[], name: string): string | null {
  const prefix = `${name}=`;
  const match = setCookies.find((entry) => entry.startsWith(prefix));
  if (!match) return null;
  const end = match.indexOf(";");
  return end === -1 ? match : match.slice(0, end);
}

beforeEach(() => {
  vi.restoreAllMocks();
  resetLiveConfigCacheMemos();
});

afterEach(resetEdgeCache);

describe("click-visitor-history pure adapter", () => {
  it("disables cleanly when VISITOR_COOKIE_SECRET is absent or shorter than 32 chars", async () => {
    const headers = new Headers();
    const url = new URL("https://p.isuyee.com/c/tok");

    const absent = await readClickVisitorHistory({}, url, headers, { allowCollectingData: true });
    expect(absent).toEqual({ enabled: false, sharedDomain: null, domainScope: "", state: null });

    const tooShort = await readClickVisitorHistory({ VISITOR_COOKIE_SECRET: "short-secret-under-32" }, url, headers, {
      allowCollectingData: true,
    });
    expect(tooShort).toEqual({ enabled: false, sharedDomain: null, domainScope: "", state: null });

    const setCookie = await buildClickVisitorHistorySetCookie(
      { VISITOR_COOKIE_SECRET: "short-secret-under-32" },
      tooShort,
      { campaignId: "camp-1" },
      true,
    );
    expect(setCookie).toBeNull();
  });

  it("disables cleanly on allowCollectingData=false, tc_consent=denied, and Sec-GPC: 1 when honorGpc is enabled", async () => {
    const url = new URL("https://p.isuyee.com/c/tok");
    const env = { VISITOR_COOKIE_SECRET: VH_SECRET };

    const disallowed = await readClickVisitorHistory(env, url, new Headers(), { allowCollectingData: false });
    expect(disallowed.enabled).toBe(false);

    const deniedConsent = await readClickVisitorHistory(env, url, new Headers({ Cookie: "tc_consent=denied" }), {
      allowCollectingData: true,
      honorGpc: false,
    });
    expect(deniedConsent.enabled).toBe(false);

    const gpcHonored = await readClickVisitorHistory(env, url, new Headers({ "Sec-GPC": "1" }), {
      allowCollectingData: true,
      honorGpc: true,
    });
    expect(gpcHonored.enabled).toBe(false);

    const gpcIgnored = await readClickVisitorHistory(env, url, new Headers({ "Sec-GPC": "1" }), {
      allowCollectingData: true,
      honorGpc: false,
    });
    expect(gpcIgnored.enabled).toBe(true);
    expect(gpcIgnored.sharedDomain).toBe(".isuyee.com");
    expect(gpcIgnored.domainScope).toBe(".isuyee.com");
  });

  it("decrypts with current or previous secret and fails open on invalid/tampered cookie", async () => {
    const url = new URL("https://p.isuyee.com/c/tok");
    const seeded = recordVisitorHistory(null, {
      campaignId: "camp-1",
      offerId: "offer-1",
      landingId: "landing-1",
      ts: 1_700_000_000,
    });
    const oldToken = await encryptVisitorHistory(seeded, VH_PREV_SECRET, ".isuyee.com");

    const rotated = await readClickVisitorHistory(
      { VISITOR_COOKIE_SECRET: VH_SECRET, VISITOR_COOKIE_SECRET_PREVIOUS: VH_PREV_SECRET },
      url,
      new Headers({ Cookie: `${VISITOR_HISTORY_COOKIE_NAME}=${oldToken}` }),
      { allowCollectingData: true },
    );
    expect(rotated.enabled).toBe(true);
    expect(rotated.state?.vid).toBe(seeded.vid);
    expect(rotated.state?.history).toEqual(seeded.history);

    const tampered = await readClickVisitorHistory(
      { VISITOR_COOKIE_SECRET: VH_SECRET },
      url,
      new Headers({ Cookie: `${VISITOR_HISTORY_COOKIE_NAME}=vh1.tampered.token` }),
      { allowCollectingData: true },
    );
    expect(tampered.enabled).toBe(true);
    expect(tampered.state).toBeNull();
  });

  it("never short-circuits when bindVisitors is set or flow-level uniqueness filter is active", async () => {
    const state = recordVisitorHistory(null, {
      campaignId: "camp-1",
      offerId: "offer-1",
      landingId: "landing-1",
      ts: 1_700_000_000,
    });
    const ctx = {
      enabled: true,
      sharedDomain: ".isuyee.com",
      domainScope: ".isuyee.com",
      state,
    };

    expect(
      canShortCircuitWithVisitorHistory(ctx, {
        bindVisitors: undefined,
        hasFlowUniqueFilter: false,
        campaignId: "camp-1",
        ttlSeconds: 86_400,
        nowSec: 1_700_000_100,
      }),
    ).toBe(true);

    expect(
      canShortCircuitWithVisitorHistory(ctx, {
        bindVisitors: "s",
        hasFlowUniqueFilter: false,
        campaignId: "camp-1",
        ttlSeconds: 86_400,
        nowSec: 1_700_000_100,
      }),
    ).toBe(false);

    expect(
      canShortCircuitWithVisitorHistory(ctx, {
        bindVisitors: "sl",
        hasFlowUniqueFilter: false,
        campaignId: "camp-1",
        ttlSeconds: 86_400,
        nowSec: 1_700_000_100,
      }),
    ).toBe(false);

    expect(
      canShortCircuitWithVisitorHistory(ctx, {
        bindVisitors: undefined,
        hasFlowUniqueFilter: true,
        campaignId: "camp-1",
        ttlSeconds: 86_400,
        nowSec: 1_700_000_100,
      }),
    ).toBe(false);
  });
});

describe("/c/:token integration with __trk_vh", () => {
  it("emits __trk_vh on first click and hits 0-DO fast dedup on second click carrying only __trk_vh", async () => {
    const campaignJson = JSON.stringify({
      campaignId: "camp-1",
      statePolicy: "exact",
      cookiesTtl: 86_400,
    });
    const { env, uniqueStub, globalUniqueStub } = makeClickEnv({ VISITOR_COOKIE_SECRET: VH_SECRET }, { campaignJson });
    const token = await ct3.sign(makePayload(), CLICK_SECRET);

    // 1st click: no cookie -> calls UNIQUE_DO and emits __trk_vh on shared root .isuyee.com
    const res1 = await app.request(
      `https://p.isuyee.com/c/${token}`,
      { headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" } },
      env,
    );
    expect(res1.status).toBe(302);
    expect(uniqueStub.isUniqueBatch).toHaveBeenCalledTimes(1);

    const setCookies1 = getSetCookies(res1);
    const vhSetCookie = setCookies1.find((entry) => entry.startsWith(`${VISITOR_HISTORY_COOKIE_NAME}=`));
    expect(vhSetCookie).toBeDefined();
    expect(vhSetCookie).toContain("Domain=.isuyee.com");
    expect(vhSetCookie).toContain("HttpOnly");
    expect(vhSetCookie).toContain("Secure");
    expect(vhSetCookie).toContain("SameSite=Lax");

    const vhCookiePair = extractCookiePair(setCookies1, VISITOR_HISTORY_COOKIE_NAME);
    expect(vhCookiePair).not.toBeNull();
    const vhToken = vhCookiePair!.slice(`${VISITOR_HISTORY_COOKIE_NAME}=`.length);
    expect(vhToken.startsWith("vh1.")).toBe(true);

    const decrypted1 = await decryptVisitorHistory(vhToken, VH_SECRET, undefined, ".isuyee.com");
    expect(decrypted1).not.toBeNull();
    expect(decrypted1?.history).toHaveLength(1);
    expect(decrypted1?.history[0]).toMatchObject({
      campaignId: "camp-1",
      offerId: "offer-1",
      landingId: "landing-1",
    });

    // Reset DO call counters before 2nd click
    uniqueStub.isUnique.mockClear();
    uniqueStub.isUniqueBatch.mockClear();
    globalUniqueStub.isUnique.mockClear();

    // 2nd click: carries ONLY Cookie: __trk_vh=... (no `uc` cookie) -> 0 DO calls + unique-src:trk-vh
    const res2 = await app.request(
      `https://p.isuyee.com/c/${token}`,
      {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
          Cookie: vhCookiePair!,
        },
      },
      env,
    );
    expect(res2.status).toBe(302);
    expect(uniqueStub.isUnique).toHaveBeenCalledTimes(0);
    expect(uniqueStub.isUniqueBatch).toHaveBeenCalledTimes(0);
    expect(globalUniqueStub.isUnique).toHaveBeenCalledTimes(0);
    expect(res2.headers.get("Server-Timing")).toContain("unique-src:trk-vh");

    const vhCookiePair2 = extractCookiePair(getSetCookies(res2), VISITOR_HISTORY_COOKIE_NAME);
    expect(vhCookiePair2).not.toBeNull();
    const decrypted2 = await decryptVisitorHistory(
      vhCookiePair2!.slice(`${VISITOR_HISTORY_COOKIE_NAME}=`.length),
      VH_SECRET,
      undefined,
      ".isuyee.com",
    );
    expect(decrypted2?.vid).toBe(decrypted1?.vid);
    expect(decrypted2?.history[0]).toMatchObject({
      campaignId: "camp-1",
      offerId: "offer-1",
      landingId: "landing-1",
    });
  });

  it("does NOT short-circuit when bindVisitors is active or when an active flow uses a uniqueness filter", async () => {
    const seeded = recordVisitorHistory(null, {
      campaignId: "camp-1",
      offerId: "offer-1",
      landingId: "landing-1",
    });
    const vhToken = await encryptVisitorHistory(seeded, VH_SECRET, ".isuyee.com");
    const token = await ct3.sign(makePayload(), CLICK_SECRET);

    // Case 1: bindVisitors = "sl"
    const bindEnv = makeClickEnv(
      { VISITOR_COOKIE_SECRET: VH_SECRET },
      {
        campaignJson: JSON.stringify({
          campaignId: "camp-1",
          bindVisitors: "sl",
          cookiesTtl: 86_400,
        }),
      },
    );
    const bindRes = await app.request(
      `https://p.isuyee.com/c/${token}`,
      {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
          Cookie: `${VISITOR_HISTORY_COOKIE_NAME}=${vhToken}`,
        },
      },
      bindEnv.env,
    );
    expect(bindRes.status).toBe(302);
    expect(bindEnv.uniqueStub.isUniqueBatch).toHaveBeenCalledTimes(1);
    expect(bindRes.headers.get("Server-Timing") ?? "").not.toContain("unique-src:trk-vh");

    // Case 2: active flow with uniqueness filter
    const flowFilterEnv = makeClickEnv(
      { VISITOR_COOKIE_SECRET: VH_SECRET },
      {
        campaignJson: JSON.stringify({
          campaignId: "camp-1",
          cookiesTtl: 86_400,
        }),
        flowsJson: JSON.stringify([
          {
            flowId: "flow-uniq-1",
            campaignId: "camp-1",
            name: "Unique Flow",
            type: "regular",
            state: "active",
            position: 1,
            weight: 100,
            offerId: "offer-1",
            filters: JSON.stringify({
              version: 2,
              mode: "AND",
              rows: [{ type: "uniqueness", mode: "IS", match: "exact", values: ["true"] }],
            }),
          },
        ]),
      },
    );
    const flowRes = await app.request(
      `https://p.isuyee.com/c/${token}`,
      {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
          Cookie: `${VISITOR_HISTORY_COOKIE_NAME}=${vhToken}`,
        },
      },
      flowFilterEnv.env,
    );
    expect(flowRes.status).toBe(302);
    expect(flowFilterEnv.uniqueStub.isUniqueBatch).toHaveBeenCalledTimes(1);
    expect(flowRes.headers.get("Server-Timing") ?? "").not.toContain("unique-src:trk-vh");
  });

  it("suppresses __trk_vh Set-Cookie on Sec-GPC: 1 when honorGpc=true while still returning 302", async () => {
    const runtimeSettings = JSON.stringify({
      version: 1,
      privacy: {
        allowCollectingData: true,
        consentMode: "off",
        honorGpc: true,
        ipMode: "full",
      },
    });
    const { env } = makeClickEnv(
      { VISITOR_COOKIE_SECRET: VH_SECRET },
      { extraKv: { "settings:runtime:v1:test": runtimeSettings } },
    );
    const token = await ct3.sign(makePayload(), CLICK_SECRET);

    const res = await app.request(
      `https://p.isuyee.com/c/${token}`,
      {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
          "Sec-GPC": "1",
        },
      },
      env,
    );
    expect(res.status).toBe(302);
    const setCookies = getSetCookies(res);
    expect(setCookies.some((entry) => entry.startsWith(`${VISITOR_HISTORY_COOKIE_NAME}=`))).toBe(false);
  });

  it("emits zero __trk_vh Set-Cookie headers when VISITOR_COOKIE_SECRET is unset", async () => {
    const { env } = makeClickEnv({});
    const token = await ct3.sign(makePayload(), CLICK_SECRET);

    const res = await app.request(
      `https://p.isuyee.com/c/${token}`,
      { headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" } },
      env,
    );
    expect(res.status).toBe(302);
    const setCookies = getSetCookies(res);
    expect(setCookies.some((entry) => entry.startsWith(`${VISITOR_HISTORY_COOKIE_NAME}=`))).toBe(false);
  });
});
