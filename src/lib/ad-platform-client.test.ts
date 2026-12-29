import { describe, expect, it, vi } from "vitest";
import { executePlatformPlacementAction } from "./ad-platform-client";
import { parseCompactOddbytesAuth } from "./ad-platform-executors";

describe("executePlatformPlacementAction (oddbytes)", () => {
  const creds = {
    oddbytesAccountId: "30569",
    oddbytesUsername: "tester",
    oddbytesPassword: "secret",
  };

  it("parses compact single-var oddbytesAuth including passwords with colons", () => {
    expect(parseCompactOddbytesAuth("30569:tester:pa:ss:123")).toEqual({
      accountId: "30569",
      username: "tester",
      password: "pa:ss:123",
    });
    expect(parseCompactOddbytesAuth("invalid-only-one")).toBeNull();
  });

  it("returns missing_credentials when OddBytes credentials are incomplete", async () => {
    const res = await executePlatformPlacementAction(
      { platform: "oddbytes", campaignId: "1608079", siteId: "bad.com", action: "blacklist" },
      { oddbytesAccountId: "30569" },
    );
    expect(res).toEqual({ ok: false, status: "missing_credentials", platform: "oddbytes" });
  });

  it("excludes a direct domain name using compact oddbytesAuth in 1 request via placementTargeting APPEND", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown>; auth: string }> = [];
    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({
        url: String(url),
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
        auth: headers.authorization ?? "",
      });
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    });

    const res = await executePlatformPlacementAction(
      { platform: "oddbytes", campaignId: "1608079", siteId: "spam-site.com", action: "blacklist" },
      { oddbytesAuth: "30569:tester:secret" },
      mockFetch as unknown as typeof fetch,
    );

    expect(res).toEqual({ ok: true, status: "executed", platform: "oddbytes", httpStatus: 200 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://platform.oddbytes.com/api/v1/30569/placementTargeting");
    expect(calls[0]!.auth).toBe(`Basic ${btoa("tester:secret")}`);
    expect(calls[0]!.body).toEqual({
      itemLevel: "campaigns",
      itemId: 1608079,
      placementMatchType: "DOMAIN",
      placementMatchingPattern: "EXACT",
      placementMatchingPatterns: ["spam-site.com"],
      placementTargeting: "EXCLUDED",
      placementAdunitTypes: "ANY",
      actionType: "APPEND",
    });
  });

  it("resolves hashed targetingDomainId via DomainMapping before excluding", async () => {
    const calls: string[] = [];
    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      calls.push(u);
      if (u.endsWith("/DomainMapping")) {
        return new Response(
          JSON.stringify({ success: true, data: [{ domain_id: "79fe83c7e827", domain: "resolved-bad.com" }] }),
          { status: 200 },
        );
      }
      const body = JSON.parse(String(init?.body ?? "{}")) as { placementMatchingPatterns?: string[] };
      expect(body.placementMatchingPatterns).toEqual(["resolved-bad.com"]);
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    });

    const res = await executePlatformPlacementAction(
      { platform: "oddbytes", campaignId: "*", siteId: "79fe83c7e827", action: "blacklist" },
      creds,
      mockFetch as unknown as typeof fetch,
    );

    expect(res.ok).toBe(true);
    expect(calls).toEqual([
      "https://platform.oddbytes.com/api/v1/30569/DomainMapping",
      "https://platform.oddbytes.com/api/v1/30569/placementTargeting",
    ]);
  });

  it("rejects unsupported lower_bid action and invalid/zero campaignId instead of escalating to account-wide", async () => {
    const mockFetch = vi.fn();
    expect(
      await executePlatformPlacementAction(
        { platform: "oddbytes", campaignId: "1608079", siteId: "bad.com", action: "lower_bid" },
        creds,
        mockFetch as unknown as typeof fetch,
      ),
    ).toMatchObject({ ok: false, status: "unsupported_action", platform: "oddbytes" });

    for (const badCamp of ["0", "abc-not-numeric", ""]) {
      expect(
        await executePlatformPlacementAction(
          { platform: "oddbytes", campaignId: badCamp, siteId: "bad.com", action: "blacklist" },
          creds,
          mockFetch as unknown as typeof fetch,
        ),
      ).toMatchObject({ ok: false, status: "invalid_campaign_id", platform: "oddbytes" });
    }
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("surfaces api_rejected when OddBytes returns HTTP 200 with success: false", async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(JSON.stringify({ success: false, messages: [{ message: "API access disabled" }] }), {
        status: 200,
      });
    });

    const res = await executePlatformPlacementAction(
      { platform: "oddbytes", campaignId: "1608079", siteId: "bad.com", action: "blacklist" },
      creds,
      mockFetch as unknown as typeof fetch,
    );

    expect(res.ok).toBe(false);
    expect(res.status).toBe("api_rejected");
    expect(res.error).toContain("API access disabled");
  });
});

describe("executePlatformPlacementAction (trillion)", () => {
  const creds = { trillionApiKey: "tril-live-key" };

  it("validates credentials, action, and numeric SubID before calling Trillion", async () => {
    const mockFetch = vi.fn();
    expect(
      await executePlatformPlacementAction(
        { platform: "trillion", campaignId: "aliexpress|all|us", siteId: "729789103", action: "blacklist" },
        {},
        mockFetch as unknown as typeof fetch,
      ),
    ).toEqual({ ok: false, status: "missing_credentials", platform: "trillion" });

    expect(
      await executePlatformPlacementAction(
        { platform: "trillion", campaignId: "aliexpress|all|us", siteId: "729789103", action: "lower_bid" },
        creds,
        mockFetch as unknown as typeof fetch,
      ),
    ).toMatchObject({ ok: false, status: "unsupported_action", platform: "trillion" });

    expect(
      await executePlatformPlacementAction(
        { platform: "trillion", campaignId: "aliexpress|all|us", siteId: "not-numeric.com", action: "blacklist" },
        creds,
        mockFetch as unknown as typeof fetch,
      ),
    ).toMatchObject({ ok: false, status: "invalid_site_id", platform: "trillion" });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("executes update_keyword directly when campaignId uses keyword|traffic|geo format", async () => {
    const calls: Array<{ url: string; auth: string }> = [];
    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), auth: ((init?.headers ?? {}) as Record<string, string>).authorization ?? "" });
      return new Response(JSON.stringify({ results: [{ status: "ok" }] }), { status: 200 });
    });

    const res = await executePlatformPlacementAction(
      { platform: "trillion", campaignId: "aliexpress|all|US", siteId: "729789103", action: "blacklist" },
      creds,
      mockFetch as unknown as typeof fetch,
    );

    expect(res).toEqual({ ok: true, status: "executed", platform: "trillion", httpStatus: 200 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.auth).toBe("Bearer tril-live-key");
    expect(calls[0]!.url).toContain("https://www.trillion.com/api.html?");
    expect(calls[0]!.url).toContain("mode=update_keyword");
    expect(calls[0]!.url).toContain("keyword=aliexpress");
    expect(calls[0]!.url).toContain("traffic_type=all");
    expect(calls[0]!.url).toContain("geo_target=us");
    expect(calls[0]!.url).toContain("bl_subid=729789103");
  });

  it("executes update_ron directly for dot-prefixed RON names", async () => {
    const calls: string[] = [];
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      calls.push(String(url));
      return new Response(JSON.stringify({ results: [{ status: "ok" }] }), { status: 200 });
    });

    const res = await executePlatformPlacementAction(
      { platform: "trillion", campaignId: ".us.subp.desktop.windows.chrome", siteId: "123456", action: "blacklist" },
      creds,
      mockFetch as unknown as typeof fetch,
    );

    expect(res.ok).toBe(true);
    expect(calls[0]).toContain("mode=update_ron");
    expect(calls[0]).toContain("ron=.us.subp.desktop.windows.chrome");
    expect(calls[0]).toContain("bl_subid=123456");
  });

  it("auto-resolves plain keyword campaign via serial list_campaigns before blacklisting", async () => {
    const calls: string[] = [];
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      calls.push(u);
      if (u.includes("mode=list_campaigns")) {
        return new Response(
          JSON.stringify({
            results: [
              { Campaign: "aliexpress", Type: "Keyword", Traffic_Type: "all", Geo_Target: "ES", Status: "Stopped" },
              { Campaign: "aliexpress", Type: "Keyword", Traffic_Type: "all", Geo_Target: "US", Status: "Paused" },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ results: [{ status: "ok" }] }), { status: 200 });
    });

    const res = await executePlatformPlacementAction(
      { platform: "trillion", campaignId: "aliexpress", siteId: "729789103", action: "blacklist" },
      creds,
      mockFetch as unknown as typeof fetch,
    );

    expect(res.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("mode=list_campaigns");
    expect(calls[1]).toContain("mode=update_keyword");
    expect(calls[1]).toContain("geo_target=us");
  });

  it("surfaces api_rejected when Trillion returns HTTP 200 with errors payload", async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(JSON.stringify({ errors: [{ error: "Subid limit reached", code: "401" }] }), { status: 200 });
    });

    const res = await executePlatformPlacementAction(
      { platform: "trillion", campaignId: "ron:.us.ron", siteId: "999", action: "blacklist" },
      creds,
      mockFetch as unknown as typeof fetch,
    );

    expect(res).toMatchObject({
      ok: false,
      status: "api_rejected",
      platform: "trillion",
      error: "Subid limit reached",
    });
  });
});
