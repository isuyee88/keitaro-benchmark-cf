import { describe, expect, it } from "vitest";

import { requestFilterValues } from "./request-filter-values";

describe("requestFilterValues", () => {
  it("maps numeric and text request evidence", () => {
    expect(
      requestFilterValues({
        clientTcpRtt: 320,
        edgeDeliveryRate: "4800",
        asn: "64512",
        bot_score: 91,
        score: 12,
        asOrganization: "Example ISP",
        verifiedBotCategory: "automated",
        isEuCountry: true,
      }),
    ).toEqual({
      client_tcp_rtt: { state: "available", value: "320" },
      edge_delivery_rate: { state: "available", value: "4800" },
      asn_number: { state: "available", value: "64512" },
      bot_score: { state: "available", value: "91" },
      bot_management_score: { state: "available", value: "12" },
      as_organization: { state: "available", value: "Example ISP" },
      verified_bot_category: { state: "available", value: "automated" },
      is_eu_country: { state: "available", value: "true" },
    });
  });

  it("omits missing and non-numeric values instead of inventing defaults", () => {
    expect(requestFilterValues({ clientTcpRtt: "not-a-number", asn: "" })).toEqual({});
  });
});
