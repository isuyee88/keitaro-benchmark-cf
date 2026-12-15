import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import * as delivery from "./landing-delivery-runtime";
import * as liveConfig from "./live-config-cache";
import * as transfers from "./campaign-transfer";
import * as historyCookie from "../../shared/visitor-history-cookie";
import { createCt3 } from "../lib/ct3";
import { resetLiveConfigCacheMemos } from "../lib/live-config-cache";
import { edgeCacheDouble, resetEdgeCache } from "../lib/testing/edge-cache-double";
import {
  VISITOR_HISTORY_COOKIE_NAME,
  decryptVisitorHistory,
  encryptVisitorHistory,
  recordVisitorHistory,
} from "../../shared/visitor-history-cookie";
import { buildClickVisitorHistorySetCookie, readClickVisitorHistory } from "./click-visitor-history";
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
});

describe("/c/:token integration with __trk_vh", () => {
  for (const denial of ["error", "partial", "privacy", "cookies", "renewal", "empty", "flow", "allowed"]) {
    it(`checks delivery permissions before decrypting history: ${denial}`, async () => {
      const allowed = { status: "ok", privacy: true, cookies: true, collectingFlowIds: ["legacy"] } as const;
      const controls = vi.spyOn(delivery, "loadDeliverySideEffectControlsCached");
      controls.mockResolvedValue(allowed);
      if (denial === "error") controls.mockRejectedValueOnce(new Error("unavailable"));
      if (denial === "partial") controls.mockResolvedValueOnce({ status: "partial", reason: "unavailable" });
      if (denial === "privacy") controls.mockResolvedValueOnce({ ...allowed, privacy: false });
      if (denial === "cookies") controls.mockResolvedValueOnce({ ...allowed, cookies: false });
      if (denial === "empty") controls.mockResolvedValueOnce({ status: "empty", privacy: true, cookies: true });
      if (denial === "renewal")
        controls.mockResolvedValueOnce(allowed).mockResolvedValueOnce({ ...allowed, cookies: false });
      const flow = {
        flowId: "legacy",
        campaignId: "camp-1",
        name: "Legacy",
        state: "active",
        type: "regular",
        position: 1,
        weight: 100,
        offerId: "offer-1",
        collectClicks: denial !== "flow",
      };
      const { env } = makeClickEnv(
        { VISITOR_COOKIE_SECRET: VH_SECRET },
        {
          campaignJson: JSON.stringify({ campaignId: "camp-1", statePolicy: "exact" }),
          flowsJson: JSON.stringify([flow, { ...flow, flowId: "other", flowDeliveryVersion: 2, position: 2 }]),
        },
      );
      const token = await ct3.sign(makePayload({ flowId: flow.flowId }), CLICK_SECRET);
      const vh = await encryptVisitorHistory(
        recordVisitorHistory(null, { campaignId: "camp-1" }),
        VH_SECRET,
        ".isuyee.com",
      );
      const decrypt = vi.spyOn(historyCookie, "decryptVisitorHistory");
      const res = await app.request(`https://p.isuyee.com/c/${token}`, { headers: { Cookie: `__trk_vh=${vh}` } }, env);
      expect(res.status).toBe(denial === "error" || denial === "partial" ? 503 : 302);
      expect(controls).toHaveBeenCalled();
      expect(decrypt).toHaveBeenCalledTimes(denial === "allowed" ? 1 : 0);
      const cookies = getSetCookies(res);
      expect(Boolean(extractCookiePair(cookies, VISITOR_HISTORY_COOKIE_NAME))).toBe(denial === "allowed");
      if (res.status === 302 && denial !== "privacy") expect(extractCookiePair(cookies, "uc")).not.toBeNull();
    });
  }

  for (const cookies of [false, true]) {
    it(`honors the destination Campaign's cookie permission after transfer: ${cookies}`, async () => {
      const transfer = transfers.followCampaignTransfers;
      const target = { id: "42", state: "active", archived_at: null };
      const db = { prepare: () => ({ bind: () => ({ first: async () => target }) }) };
      vi.spyOn(transfers, "followCampaignTransfers").mockImplementation((_, input, select) =>
        transfer(db as never, input, select),
      );
      const flow = {
        campaignId: "42",
        flowId: "destination",
        state: "active",
        type: "regular",
        position: 1,
        weight: 100,
        isDefault: 0,
        actionType: "show_text",
        actionPayload: "result",
      };
      vi.spyOn(liveConfig, "readLiveClickConfigCached").mockResolvedValue({
        campaign: target,
        campaignConfig: { campaignId: "42", state: "active" },
        flows: [flow, { ...flow, flowId: "other", state: "disabled", flowDeliveryVersion: 2 }],
      } as never);
      const controls = vi.spyOn(delivery, "loadDeliverySideEffectControlsCached").mockResolvedValue({
        status: "ok",
        privacy: true,
        cookies,
        collectingFlowIds: [flow.flowId],
      });
      const { env } = makeClickEnv(
        { VISITOR_COOKIE_SECRET: VH_SECRET },
        {
          campaignJson: JSON.stringify({ campaignId: "camp-1", statePolicy: "exact" }),
          flowsJson: JSON.stringify([
            { ...flow, campaignId: "camp-1", flowId: "send", actionType: "send_to_campaign", actionPayload: "42" },
          ]),
        },
      );
      const token = await ct3.sign(makePayload({ flowId: "send" }), CLICK_SECRET);
      const vh = await encryptVisitorHistory(
        recordVisitorHistory(null, { campaignId: "camp-1" }),
        VH_SECRET,
        ".isuyee.com",
      );
      const decrypt = vi.spyOn(historyCookie, "decryptVisitorHistory");
      const res = await app.request(`https://p.isuyee.com/c/${token}`, { headers: { Cookie: `__trk_vh=${vh}` } }, env);
      expect(res.status).toBe(200);
      expect(controls.mock.calls[0]?.[1]).toBe("42");
      expect(decrypt).toHaveBeenCalledTimes(cookies ? 1 : 0);
      expect(Boolean(extractCookiePair(getSetCookies(res), VISITOR_HISTORY_COOKIE_NAME))).toBe(cookies);
      expect(extractCookiePair(getSetCookies(res), "uc")).not.toBeNull();
    });
  }

  it("uses DO for history alone but skips both DOs on a full uc hit", async () => {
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
    expect(uniqueStub.isUniqueBatch).toHaveBeenCalledTimes(1);
    expect(globalUniqueStub.isUnique).toHaveBeenCalledTimes(1);
    const uc = extractCookiePair(setCookies1, "uc");
    expect(uc).not.toBeNull();
    const repeat = await app.request(
      `https://p.isuyee.com/c/${token}`,
      { headers: { Cookie: [uc, vhCookiePair].join("; ") } },
      env,
    );
    expect(repeat.headers.get("Server-Timing")).toContain("unique-src:cookie");
    expect(uniqueStub.isUniqueBatch).toHaveBeenCalledTimes(1);
    expect(uniqueStub.isUnique).not.toHaveBeenCalled();
    expect(globalUniqueStub.isUnique).toHaveBeenCalledTimes(1);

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

  it("uses the new Flow's first-seen result even for a repeat campaign", async () => {
    const history = recordVisitorHistory(null, { campaignId: "camp-1", offerId: "offer-1" });
    const vh = await encryptVisitorHistory(history, VH_SECRET, ".isuyee.com");
    const { env, uniqueStub, writeDataPoint } = makeClickEnv(
      { VISITOR_COOKIE_SECRET: VH_SECRET },
      {
        campaignJson: JSON.stringify({ campaignId: "camp-1", statePolicy: "exact" }),
        flowsJson: JSON.stringify([
          {
            flowId: "new-flow",
            campaignId: "camp-1",
            name: "New",
            type: "regular",
            state: "active",
            position: 1,
            weight: 100,
            offerId: "offer-1",
          },
        ]),
      },
    );
    uniqueStub.isUniqueBatch.mockResolvedValue({ isUnique: false, dupe: "ip_ua", perFlow: { "new-flow": true } });
    const token = await ct3.sign(makePayload(), CLICK_SECRET);
    const res = await app.request(`https://p.isuyee.com/c/${token}`, { headers: { Cookie: `__trk_vh=${vh}` } }, env);
    expect(res.status).toBe(302);
    expect(uniqueStub.isUniqueBatch.mock.calls[0]?.[2].flows).toEqual(["new-flow"]);
    expect(writeDataPoint.mock.calls[0]?.[0].doubles[4]).toBe(1);
  });

  it("does not extend a fixed window when a repeat refreshes history just before expiry", async () => {
    const { env, uniqueStub } = makeClickEnv(
      { VISITOR_COOKIE_SECRET: VH_SECRET },
      { campaignJson: JSON.stringify({ campaignId: "camp-1", statePolicy: "exact", cookiesTtl: 600 }) },
    );
    const token = await ct3.sign(makePayload(), CLICK_SECRET);
    const url = `https://p.isuyee.com/c/${token}`;
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    const first = getSetCookies(await app.request(url, {}, env));
    const uc = extractCookiePair(first, "uc");
    expect(uc).not.toBeNull();
    clock.mockReturnValue(start + 590_000);
    const repeat = await app.request(url, { headers: { Cookie: uc! } }, env);
    expect(uniqueStub.isUniqueBatch).toHaveBeenCalledTimes(1);
    const recent = extractCookiePair(getSetCookies(repeat), VISITOR_HISTORY_COOKIE_NAME);
    expect(recent).not.toBeNull();
    clock.mockReturnValue(start + 601_000);
    const next = await app.request(url, { headers: { Cookie: [uc, recent].join("; ") } }, env);
    expect(next.status).toBe(302);
    expect(uniqueStub.isUniqueBatch).toHaveBeenCalledTimes(2);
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

  for (const consentMode of ["off", "enforce"]) {
    it(`suppresses history on GPC with consentMode=${consentMode}`, async () => {
      const runtimeSettings = JSON.stringify({
        version: 1,
        privacy: {
          allowCollectingData: true,
          consentMode,
          honorGpc: true,
          ipMode: "full",
        },
      });
      const { env, uniqueStub, globalUniqueStub } = makeClickEnv(
        { VISITOR_COOKIE_SECRET: VH_SECRET },
        {
          campaignJson: JSON.stringify({ campaignId: "camp-1", statePolicy: "exact" }),
          extraKv: { "settings:runtime:v1:test": runtimeSettings },
        },
      );
      const token = await ct3.sign(makePayload(), CLICK_SECRET);

      const res = await app.request(
        `https://p.isuyee.com/c/${token}`,
        {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
            "Sec-GPC": "1",
            Cookie: `__trk_vh=${await encryptVisitorHistory(recordVisitorHistory(null, { campaignId: "camp-1" }), VH_SECRET, ".isuyee.com")}`,
          },
        },
        env,
      );
      expect(res.status).toBe(302);
      if (consentMode === "enforce") {
        expect(uniqueStub.isUniqueBatch).not.toHaveBeenCalled();
        expect(uniqueStub.isUnique).not.toHaveBeenCalled();
        expect(globalUniqueStub.isUnique).not.toHaveBeenCalled();
        expect(extractCookiePair(getSetCookies(res), "uc")).toBeNull();
      }
      const setCookies = getSetCookies(res);
      expect(setCookies.some((entry) => entry.startsWith(`${VISITOR_HISTORY_COOKIE_NAME}=`))).toBe(false);
    });
  }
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
