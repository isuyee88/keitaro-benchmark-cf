import { describe, expect, it, vi } from "vitest";
import { buildOfferDeadLinkCard, probeOfferLink } from "./offer-link-probe";

describe("src/lib/offer-link-probe", () => {
  it("follows redirects, records hop count, intermediate domains, and final merchant domain", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("https://go.partnerboost.com/")) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://clk.impact.com/c/123" },
        });
      }
      if (url === "https://clk.impact.com/c/123") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://shop.brand.com/product?utm_source=pb" },
        });
      }
      return new Response(null, { status: 200 });
    });

    const result = await probeOfferLink("https://go.partnerboost.com/track?subid={click_id}", {
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => new Date("2026-12-16T12:00:00Z"),
    });

    expect(result.ok).toBe(true);
    expect(result.statusCode).toBe(200);
    expect(result.hopCount).toBe(2);
    expect(result.domains).toEqual(["go.partnerboost.com", "clk.impact.com", "shop.brand.com"]);
    expect(result.firstHopDomain).toBe("go.partnerboost.com");
    expect(result.lastHopDomain).toBe("shop.brand.com");
    expect(result.finalUrl).toBe("https://shop.brand.com/product?utm_source=pb");
  });

  it("falls back from HEAD 405 to GET and detects 404 dead links", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "HEAD") {
        return new Response(null, { status: 405 });
      }
      return new Response("Not Found", { status: 404 });
    });

    const result = await probeOfferLink("https://broken.affiliate.com/offer", {
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => new Date("2026-12-16T12:00:00Z"),
    });

    expect(result.ok).toBe(false);
    expect(result.statusCode).toBe(404);
    expect(result.error).toBe("HTTP 404");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("blocks localhost and private IP SSRF targets", async () => {
    const result = await probeOfferLink("http://127.0.0.1:8787/internal");
    expect(result.ok).toBe(false);
    expect(result.error).toContain("Blocked");
  });

  it("builds a Feishu interactive alarm card for dead links", () => {
    const card = buildOfferDeadLinkCard(
      { id: "42", name: "Chair Pro", url: "https://go.pb.com/42" },
      {
        ok: false,
        statusCode: 502,
        hopCount: 1,
        domains: ["go.pb.com", "shop.brand.com"],
        firstHopDomain: "go.pb.com",
        lastHopDomain: "shop.brand.com",
        finalUrl: "https://shop.brand.com/42",
        error: "HTTP 502",
        checkedAt: "2026-12-16T12:00:00Z",
      },
      "已自动暂停当前 Offer",
    );
    expect(card.msg_type).toBe("interactive");
    expect(card.card.header.template).toBe("red");
    expect(card.card.elements[0]?.text.content).toContain("Chair Pro");
    expect(card.card.elements[0]?.text.content).toContain("HTTP 502");
  });
});
