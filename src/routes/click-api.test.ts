import { Hono, type Context } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Env } from "../types";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { mutateCampaignClickApiToken } from "../lib/click-api-token";
import type { ClickDecisionInfo, ClickExecutionOptions } from "./click";
import type { Ct3TokenPayload } from "../types";
import { createClickApiRouter } from "./click-api";
import { createOfferResponse } from "../lib/click-response";

type ClickRunner = (
  context: Context<{ Bindings: Env }>,
  payload: Ct3TokenPayload,
  options?: ClickExecutionOptions,
) => Promise<Response>;

interface ClickApiResponse {
  headers: string[];
  status: string;
  body: string;
  contentType: string;
  uniqueness_cookie?: string;
  cookies_ttl: number;
  info?: {
    sub_id: string;
    campaign_id: number;
    stream_id: number;
    landing_id: number;
    origin_landing_id?: number;
    offer_id: number[];
    type: string;
    url?: string;
    token?: string;
    uniqueness?: { campaign: boolean | null; stream: boolean | null; global: boolean | null };
    is_bot: boolean;
  };
  log?: string[];
}

const DECISION: ClickDecisionInfo = {
  campaignId: "1",
  flowId: "3",
  landingId: "4",
  offerId: "5",
  clickId: "click-123",
  token: "ct3-token-not-the-api-credential",
  unique: true,
  streamUnique: true,
  globalUnique: true,
  isBot: false,
  cookiesTtlSeconds: 3600,
  type: "redirect",
  url: "https://offer.example/path?subid=ct3-token-not-the-api-credential",
};

describe("Click API v3", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let token: string;
  let authorization: string;
  let runClick: ClickRunner;
  let app: Hono<{ Bindings: Env }>;

  beforeEach(async () => {
    DB = await createTestD1();
    DB.withSession = vi.fn(() => ({ prepare: DB.prepare }));
    await DB.prepare(
      "INSERT INTO campaigns (id, name, state, cookies_ttl) VALUES (1, 'Campaign', 'active', 3600)",
    ).run();
    token = (await mutateCampaignClickApiToken(DB, "1", "rotate"))!.token!;
    authorization = `Bearer ${token}`;
    runClick = vi.fn<ClickRunner>(async (context, _payload, options) => {
      context.header("location", DECISION.url!);
      context.header("set-cookie", "__Host-cvb=v1.identity.signature; Path=/; Secure; HttpOnly; SameSite=Lax", {
        append: true,
      });
      options?.onDecision?.(DECISION);
      return new Response("original response body", {
        status: 302,
        headers: {
          location: DECISION.url!,
          "content-type": "text/plain; charset=utf-8",
          "set-cookie": "__Host-cvb=v1.identity.signature; Path=/; Secure; HttpOnly; SameSite=Lax",
        },
      });
    });
    app = new Hono<{ Bindings: Env }>();
    app.route(
      "/click_api",
      createClickApiRouter((context, payload, options) => runClick(context, payload, options)),
    );
  });

  afterEach(() => DB?.close());

  const request = (query = "", headers: HeadersInit = {}) =>
    app.request(`/click_api/v3${query ? `?${query}` : ""}`, { headers }, { DB } as Env);

  it("authenticates once, strips API controls, passes documented visitor inputs and wraps the actual response", async () => {
    const response = await request(
      `token=${encodeURIComponent(token)}&info=1&log=1&version=3&ip=198.51.100.8&user_agent=Mozilla%2F5.0&language=fr&landing_id=4&uniqueness_cookie=${encodeURIComponent("__Host-cvb=v1.old.signature")}&x_requested_with=XMLHttpRequest&campaign_source=partner&force_redirect_offer=1`,
      { referer: "https://landing.example/page", authorization },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(runClick).toHaveBeenCalledTimes(1);
    const [context, payload, options] = vi.mocked(runClick).mock.calls[0];
    if (!options?.input) throw new Error("Click API did not pass an execution input");
    expect(payload).toMatchObject({ campaignId: "1", offerId: "", landingId: "" });
    expect(options.input).toMatchObject({
      ip: "198.51.100.8",
      headers: expect.any(Headers),
    });
    expect(options.input.headers.get("user-agent")).toBe("Mozilla/5.0");
    expect(options.input.headers.get("accept-language")).toBe("fr");
    expect(options.input.headers.get("x-requested-with")).toBe("XMLHttpRequest");
    expect(options.input.headers.get("cookie")).toBe("__Host-cvb=v1.old.signature");
    expect(options.input.headers.get("authorization")).toBeNull();
    expect(options.input.url.searchParams.get("campaign_source")).toBe("partner");
    for (const key of [
      "token",
      "info",
      "log",
      "version",
      "ip",
      "user_agent",
      "language",
      "landing_id",
      "uniqueness_cookie",
      "x_requested_with",
      "force_redirect_offer",
    ]) {
      expect(options.input.url.searchParams.has(key)).toBe(false);
    }
    expect(options.onDecision).toBeTypeOf("function");
    expect(context.req.path).toBe("/click_api/v3");

    const body = (await response.json()) as ClickApiResponse;
    expect(body).toMatchObject({
      status: "302",
      body: DECISION.url,
      contentType: "text/plain; charset=utf-8",
      uniqueness_cookie: "__Host-cvb=v1.identity.signature",
      cookies_ttl: 1,
      info: {
        sub_id: "click-123",
        campaign_id: 1,
        stream_id: 3,
        landing_id: 4,
        origin_landing_id: 4,
        offer_id: [5],
        type: "location",
        url: DECISION.url,
        token: DECISION.token,
        uniqueness: { campaign: true, stream: true, global: true },
        is_bot: false,
      },
    });
    expect(body.headers).toContain(`location: ${DECISION.url}`);
    expect(body.log).toEqual(
      expect.arrayContaining([expect.stringContaining("campaign=1"), expect.stringContaining("flow=3")]),
    );
    expect(JSON.stringify(body)).not.toContain(token);
    expect(JSON.stringify(body)).not.toContain(`Bearer ${token}`);
  });

  it("does not include info or log unless explicitly requested", async () => {
    const response = await request(`token=${encodeURIComponent(token)}`);
    const body = (await response.json()) as ClickApiResponse;
    expect(body).not.toHaveProperty("info");
    expect(body).not.toHaveProperty("log");
    expect(body.body).toBe("original response body");
  });

  it.each([false, true])("keeps edge metadata only without an explicit visitor IP (override=%s)", async (override) => {
    const cf = { country: "US", city: "Chicago", asn: 64500 };
    const input = new Request(`https://tracker.example/click_api/v3${override ? "?ip=198.51.100.8" : ""}`, {
      headers: { authorization, "cf-connecting-ip": "203.0.113.10" },
    });
    Object.defineProperty(input, "cf", { value: cf });
    expect((await app.request(input, undefined, { DB } as Env)).status).toBe(200);
    const options = vi.mocked(runClick).mock.calls[0][2];
    expect(options?.input?.cf).toEqual(override ? undefined : cf);
    expect(options?.input?.ip).toBe(override ? "198.51.100.8" : undefined);
  });

  it("marks authenticated Click API calls api:true so a no-ip Node/script caller is never judged bot", async () => {
    const response = await request(`token=${encodeURIComponent(token)}&user_agent=node`, { authorization });
    expect(response.status).toBe(200);
    expect(runClick).toHaveBeenCalledTimes(1);
    const options = vi.mocked(runClick).mock.calls[0][2];
    expect(options?.api).toBe(true);
    expect(options?.input?.ip).toBeUndefined();
    expect(options?.input?.headers.get("user-agent")).toBe("node");
  });

  it("omits an origin landing declaration when the caller did not supply it", async () => {
    const body = (await (await request("info=1", { authorization })).json()) as ClickApiResponse;
    expect(body.info).not.toHaveProperty("origin_landing_id");
  });

  it("#347 Phase 2: uniqueness stream/global each collapse to null when that layer is unavailable", async () => {
    runClick = vi.fn<ClickRunner>(async (_context, _payload, options) => {
      options?.onDecision?.({ ...DECISION, streamUnique: null, globalUnique: null });
      return new Response("x", { status: 200, headers: { "content-type": "text/plain" } });
    });
    const body = (await (await request("info=1", { authorization })).json()) as ClickApiResponse;
    expect(body.info?.uniqueness).toEqual({ campaign: true, stream: null, global: null });
  });

  it("#347 Phase 2: privacy suppression collapses the whole uniqueness object to nulls (never false)", async () => {
    runClick = vi.fn<ClickRunner>(async (_context, _payload, options) => {
      options?.onDecision?.({ ...DECISION, unique: null, streamUnique: null, globalUnique: null });
      return new Response("x", { status: 200, headers: { "content-type": "text/plain" } });
    });
    const body = (await (await request("info=1", { authorization })).json()) as ClickApiResponse;
    expect(body.info?.uniqueness).toEqual({ campaign: null, stream: null, global: null });
  });

  it.each(["meta", "js"])(
    "returns the selected Offer URL for force_redirect_offer with a %s response",
    async (kind) => {
      runClick = vi.fn<ClickRunner>(async (_context, _payload, options) => {
        options?.onDecision?.(DECISION);
        return createOfferResponse(DECISION.url!, kind);
      });

      const response = await request(`token=${encodeURIComponent(token)}&info=1&force_redirect_offer=1`);
      const body = (await response.json()) as ClickApiResponse;
      expect(body.body).toBe(DECISION.url);
      expect(body.info?.url).toBe(DECISION.url);
    },
  );

  it("preserves a Landing response when force_redirect_offer is set", async () => {
    runClick = vi.fn<ClickRunner>(async (_context, _payload, options) => {
      options?.onDecision?.({ ...DECISION, type: "landing", url: undefined });
      return new Response("<h1>Landing</h1>", { headers: { "content-type": "text/html" } });
    });
    const body = (await (await request("info=1&force_redirect_offer=1", { authorization })).json()) as ClickApiResponse;
    expect(body.body).toBe("<h1>Landing</h1>");
    expect(body.info).toMatchObject({ type: "landing" });
    expect(body.info).not.toHaveProperty("url");
  });

  it("does not expose a rejected non-HTTP Offer URL from an error response", async () => {
    runClick = vi.fn<ClickRunner>(async (_context, _payload, options) => {
      options?.onDecision?.({ ...DECISION, url: "javascript:alert(1)" });
      return new Response(null, { status: 404 });
    });
    const body = (await (
      await request(`token=${encodeURIComponent(token)}&info=1&force_redirect_offer=1`)
    ).json()) as ClickApiResponse;
    expect(body.status).toBe("404");
    expect(body.body).toBe("");
    expect(body.info).not.toHaveProperty("url");
    expect(JSON.stringify(body)).not.toContain("javascript:");
  });

  it("accepts Authorization when token is not in the query", async () => {
    expect((await request("", { authorization })).status).toBe(200);
    expect(runClick).toHaveBeenCalledTimes(1);
  });

  it("returns 401 for missing or invalid credentials and 409 when disabled", async () => {
    expect((await request()).status).toBe(401);
    expect((await request("token=invalid")).status).toBe(401);
    await mutateCampaignClickApiToken(DB, "1", "disable");
    expect((await request(`token=${encodeURIComponent(token)}`)).status).toBe(409);
    expect(runClick).not.toHaveBeenCalled();
  });

  it.each([
    "token=one&token=two",
    "version=2",
    "ip=999.1.1.1",
    "language=contains%0d%0aheader",
    "landing_id=not-an-id",
    "uniqueness_cookie=%0d%0aheader",
  ])("rejects ambiguous or invalid request inputs (%s)", async (query) => {
    const response = await request(`${query}&token=${encodeURIComponent(token)}`);
    expect(response.status).toBe(400);
    expect(runClick).not.toHaveBeenCalled();
  });
});
