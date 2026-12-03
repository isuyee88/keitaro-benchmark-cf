import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { createCt3 } from "../lib/ct3";
import { decodeOutboundSubIdToUuid } from "../lib/crockford-base32";

const SECRET = "offer-response-test-secret";
const ct3 = createCt3();

afterEach(() => {
  vi.unstubAllGlobals();
});

async function requestOffer(
  redirectType: unknown,
  options: { landingHtml?: string; directUrl?: string; rowOffer?: boolean; offerUrl?: string } = {},
) {
  const offer = {
    offerId: "offer",
    alias: "offer",
    campaignId: "campaign",
    url: options.offerUrl ?? "https://offer.example/path?a=1#fragment",
    redirectType,
  };
  const writeDataPoint = vi.fn();
  const putAttribution = vi.fn().mockResolvedValue({ status: "captured" });
  const kvGet = vi.fn(async (key: string) => {
    if (key === "offer:offer" || key === "offer:row-offer") return JSON.stringify({ ...offer, offerId: key.slice(6) });
    if (key === "landing:landing") return options.landingHtml ?? null;
    if (key === "flows:campaign" && (options.directUrl || options.rowOffer))
      return JSON.stringify([
        {
          flowId: "flow",
          campaignId: "campaign",
          state: "active",
          isDefault: 0,
          weight: 100,
          position: 0,
          offerId: null,
          landingId: null,
          directUrl: options.directUrl ?? null,
          rows: options.rowOffer ? [{ offerId: "row-offer", landingId: null, weight: 100, position: 0 }] : undefined,
        },
      ]);
    return null;
  });
  const inbound = await ct3.sign(
    {
      clickId: "issuance-placeholder",
      campaignId: "campaign",
      offerId: "offer",
      flowId: options.directUrl || options.rowOffer ? "flow" : "",
      landingId: options.landingHtml ? "landing" : "",
      variant: "v1",
      issuedAt: new Date().toISOString(),
    },
    SECRET,
  );
  const response = await app.request(
    `/c/${inbound}?unforwarded=1`,
    { headers: { "user-agent": "Browser", "cf-connecting-ip": "1.2.3.4" } },
    {
      ENVIRONMENT: "test",
      CLICK_TOKEN_SECRET: SECRET,
      CLICK_TOKEN_SECRET_PREVIOUS: "",
      DB: null,
      DOMAIN_CONFIG_CACHE: { get: kvGet },
      CLICK_AE: { writeDataPoint },
      UNIQUE_DO: {
        idFromName: () => "campaign",
        get: () => ({ isUnique: async () => ({ isUnique: true, dupe: "ip_ua" }) }),
      },
      CLICK_CONTEXT_DO: { idFromName: () => "attribution", get: () => ({ putAttribution }) },
    } as never,
  );
  return { response, writeDataPoint, kvGet, putAttribution };
}

describe("GET /c Offer redirect_type", () => {
  it.each(["301", "302", "meta", "js", undefined, "unknown"])(
    "serves %j without changing attribution or cookie",
    async (type) => {
      const { response, writeDataPoint, kvGet, putAttribution } = await requestOffer(type);
      expect(response.status).toBe(type === "301" ? 301 : type === "meta" || type === "js" ? 200 : 302);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("set-cookie")).toMatch(/(?:^|,\s*)ct=/);
      expect(response.headers.get("server-timing")).toContain("worker;dur=");
      expect(writeDataPoint).toHaveBeenCalledOnce();
      const body = await response.text();
      let target = response.headers.get("location");
      if (type === "meta") target = body.match(/content="0;url=([^"]+)"/)?.[1].replaceAll("&amp;", "&") ?? null;
      if (type === "js") target = JSON.parse(body.match(/window.location.replace\((.*?)\);/s)?.[1] ?? "null");
      expect(target).toBeTruthy();
      const url = new URL(target!);
      expect(url.origin + url.pathname).toBe("https://offer.example/path");
      expect(url.searchParams.get("a")).toBe("1");
      expect(url.hash).toBe("#fragment");
      expect(url.searchParams.getAll("subid")).toHaveLength(1);
      expect(putAttribution).toHaveBeenCalledOnce();
      const attribution = putAttribution.mock.calls[0][0];
      expect(decodeOutboundSubIdToUuid(url.searchParams.get("subid")!)).toBe(writeDataPoint.mock.calls[0][0].blobs[0]);
      expect(attribution).toMatchObject({ clickId: writeDataPoint.mock.calls[0][0].blobs[0], offerId: "offer" });
      expect(kvGet.mock.calls.filter(([key]) => key === "offer:offer")).toHaveLength(1);
    },
  );

  it.each(["301", "meta", "js"])("serves Landing HTML before the Offer's %s response", async (type) => {
    const { response, writeDataPoint } = await requestOffer(type, { landingHtml: "<h1>Landing</h1>" });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("<h1>Landing</h1>");
    expect(response.headers.get("location")).toBeNull();
    expect(writeDataPoint).toHaveBeenCalledOnce();
  });

  it("does not apply an unrelated Offer redirect_type to Direct Flow", async () => {
    const { response, writeDataPoint } = await requestOffer("meta", { directUrl: "https://direct.example/path" });
    expect(response.status).toBe(302);
    expect(new URL(response.headers.get("location")!).origin).toBe("https://direct.example");
    expect(writeDataPoint).toHaveBeenCalledOnce();
  });

  it("uses the selected schema row Offer's response and attribution", async () => {
    const { response, writeDataPoint, putAttribution } = await requestOffer("301", { rowOffer: true });
    expect(response.status).toBe(301);
    const target = new URL(response.headers.get("location")!);
    const attribution = putAttribution.mock.calls[0][0];
    expect(decodeOutboundSubIdToUuid(target.searchParams.get("subid")!)).toBe(attribution.clickId);
    expect(attribution.offerId).toBe("row-offer");
    expect(writeDataPoint.mock.calls[0][0].blobs[1]).toBe("row-offer");
    expect(writeDataPoint).toHaveBeenCalledOnce();
  });

  // #348：新 redirect 类型经 /c 全链路——FormSubmit 输出自动提交 POST 表单（无 Location）。
  it("serves FormSubmit as an auto-submitting POST form without dropping attribution", async () => {
    const { response, writeDataPoint } = await requestOffer("formsubmit");
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    const body = await response.text();
    expect(body).toContain('<form method="POST" action="https://offer.example/path">');
    expect(body).toContain('<input type="hidden" name="a" value="1">');
    expect(body).toContain("document.forms[0].submit()");
    expect(writeDataPoint).toHaveBeenCalledOnce();
  });

  // #108：REMOTE/CURL 已接入点击主链（createOfferResponseAsync）——服务端真实抓取，
  // 不再回落 302 直跳。覆盖成功、失败、SSRF 拒绝，以及它们与普通 302 的响应差异。
  it.each([
    ["remote", "https://final.example/next", 302, "https://final.example/next", false],
    ["curl", "<html><body>landing</body></html>", 200, null, true],
  ] as const)(
    "#108 serves %s with the real server-side fetch path (not a plain 302)",
    async (type, upstreamBody, status, location, html) => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue(
          new Response(upstreamBody, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }),
        );
      vi.stubGlobal("fetch", fetchMock);
      const { response, writeDataPoint } = await requestOffer(type);
      expect(response.status).toBe(status);
      if (location === null) expect(response.headers.get("location")).toBeNull();
      else expect(response.headers.get("location")).toBe(location);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(writeDataPoint).toHaveBeenCalledOnce();
      if (html) expect(await response.text()).toBe(upstreamBody);
    },
  );

  it.each(["remote", "curl"])("#108 falls back safely when the upstream %s fetch fails", async (type) => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("upstream down"));
    vi.stubGlobal("fetch", fetchMock);
    const { response, writeDataPoint } = await requestOffer(type);
    if (type === "remote") {
      expect(response.status).toBe(302);
      const target = new URL(response.headers.get("location")!);
      expect(target.origin + target.pathname).toBe("https://offer.example/path");
      expect(target.searchParams.get("a")).toBe("1");
      expect(target.searchParams.getAll("subid")).toHaveLength(1);
    } else {
      expect(response.status).toBe(404);
      expect(response.headers.get("location")).toBeNull();
    }
    // remote 失败回落仍是一次成功 302（记 AE）；curl 失败 404 在响应前终止（不记 AE）。
    expect(writeDataPoint).toHaveBeenCalledTimes(type === "remote" ? 1 : 0);
  });

  it.each(["remote", "curl"])(
    "#108 rejects an internal server-fetch target with 404 and no click write",
    async (type) => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const { response, writeDataPoint } = await requestOffer(type, { offerUrl: "http://127.0.0.1/secret" });
      expect(response.status).toBe(404);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(writeDataPoint).not.toHaveBeenCalled();
    },
  );
});
