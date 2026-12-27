import { describe, expect, it, vi } from "vitest";
import { fetchPartnerBoostOffers } from "./partnerboost";

describe("fetchPartnerBoostOffers (official api.php & legacy JSON)", () => {
  it("POSTs JSON token to official PartnerBoost api.php monetization_api and parses data.list", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: { code: 0, msg: "Success" },
          data: {
            total_mcid: "1",
            total_page: 1,
            limit: 100,
            list: [
              {
                brand_id: "66303",
                mcid: "roborock",
                merchant_name: "Roborock Official",
                comm_rate: "Revshare 12.5%",
                avg_payout: "8%",
                logo: "https://cdn.partnerboost.com/data/mc_logo/roborock.png",
                categories: "Appliances & Electrical",
                avg_payment_cycle: "30",
                country: "DE",
                support_region: "US",
                post_area_list: ["US"],
                merchant_status: "Online",
                relationship: "Joined",
                tracking_url: "https://app.partnerboost.com/track/real_hash_123?url=https%3A%2F%2Fus.roborock.com",
                RD: "15",
                currency_name: "USD",
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const offers = await fetchPartnerBoostOffers({
      apiUrl: "https://app.partnerboost.com/api.php?mod=medium&op=monetization_api",
      apiKey: "test-pb-token-123",
      fetchImpl: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [reqUrl, reqInit] = fetchMock.mock.calls[0];
    expect(reqUrl).toBe("https://app.partnerboost.com/api.php?mod=medium&op=monetization_api");
    expect(reqInit?.method).toBe("POST");
    expect(JSON.parse(String(reqInit?.body))).toEqual({
      token: "test-pb-token-123",
      relationship: "Joined",
      page: 1,
      limit: 50,
    });

    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({
      externalOfferId: "66303",
      name: "Roborock Official",
      url: "https://app.partnerboost.com/track/real_hash_123?url=https%3A%2F%2Fus.roborock.com",
      currency: "USD",
      status: "active",
      country: "US",
      commissionRate: 12.5,
      relationship: "approved",
      cookieDays: 15,
      holdDays: 30,
      category: "Appliances & Electrical",
      merchantName: "Roborock Official",
    });
  });

  it("throws when PartnerBoost api.php returns non-zero status.code", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: { code: 9999, msg: "API limit" }, data: {} }), { status: 200 }),
      );

    await expect(
      fetchPartnerBoostOffers({
        apiUrl: "https://app.partnerboost.com/api.php?mod=medium&op=monetization_api",
        apiKey: "test-pb-token",
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow("PartnerBoost API error 9999: API limit");
  });
});
