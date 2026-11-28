import { describe, expect, it } from "vitest";
import { CONVERSION_COLUMNS, conversionsToCsv, type ConversionRow } from "./conversions";

const captured = {
  clickId: "original-click",
  conversionId: "conversion-event",
  campaignId: "1",
  offerId: "cta-final-offer",
  contextState: "captured",
  contextCapturedAt: "2026-11-11T01:00:00Z",
  requestContext: {
    ip: "2001:db8::1",
    asn: "64512",
    country: "US",
    city: "Test City",
    colo: "HKG",
    tlsVersion: "TLSv1.3",
  },
  context: { xRequestedWith: "browser-app", userAgent: "visitor UA", keyword: "query", searchEngine: "Google" },
  clickDimensions: { country: "US", device: "desktop", os: "Windows", browser: "Chrome", isBot: false },
  subIds: Array.from({ length: 10 }, (_, index) => `slot-${index + 1}`),
} as unknown as ConversionRow;
const column = (key: string) => {
  const result = CONVERSION_COLUMNS.find((candidate) => candidate.key === key);
  expect(result, `missing column ${key}`).toBeDefined();
  return result!;
};

describe("conversion original click columns", () => {
  it("exports the reconciliation transaction ID and trusted click time separately from context capture", () => {
    const columns = ["conversionId", "clickDatetime", "contextCapturedAt"].map(column);
    const withClickTime = { ...captured, clickDatetime: "2026-11-11T00:45:00Z" } as ConversionRow;
    expect(conversionsToCsv([withClickTime, captured], columns)).toBe(
      [
        "Transaction ID (tid),Click date and time (UTC),Click captured at (UTC)",
        "conversion-event,2026-11-11 00:45:00,2026-11-11 01:00:00",
        "conversion-event,\u2014,2026-11-11 01:00:00",
      ].join("\r\n"),
    );
  });

  it("displays and exports original visitor context without replacing final CTA attribution", () => {
    const keys = [
      "clickId",
      "offerId",
      "ip",
      "asn",
      "country",
      "city",
      "colo",
      "tlsVersion",
      "requestedWith",
      "subId1",
      "subId10",
    ];
    expect(keys.map((key) => column(key).value(captured))).toEqual([
      "original-click",
      "#cta-final-offer",
      "2001:db8::1",
      "64512",
      "US",
      "Test City",
      "HKG",
      "TLSv1.3",
      "browser-app",
      "slot-1",
      "slot-10",
    ]);
    const csv = conversionsToCsv([captured], keys.map(column));
    expect(csv).toContain(
      "original-click,#cta-final-offer,2001:db8::1,64512,US,Test City,HKG,TLSv1.3,browser-app,slot-1,slot-10",
    );
  });

  it("shows association state and never turns unavailable visitor data into false or callback values", () => {
    const pending = {
      ...captured,
      contextState: "pending",
      requestContext: { ip: "callback-host" },
      context: { userAgent: "callback UA" },
    } as unknown as ConversionRow;
    for (const key of ["ip", "userAgent", "asn", "isBot", "subId1"]) expect(column(key).value(pending)).toBe("—");
    expect(column("contextState").value(pending)).toBe("Pending");
    expect(column("contextState").value({} as ConversionRow)).toBe("Historical data unavailable");
    expect(column("ip").missing).not.toBe(true);
    expect(column("clickId").value(pending)).toBe("original-click");
  });

  it("#281 privacy off: visitor context state reads Collection disabled, never faked from callback data", () => {
    const privacy = {
      ...captured,
      contextState: "pending",
      contextStateReason: "privacy_disabled",
      contextAvailability: "not_collected",
      requestContext: { ip: "callback-host" },
      context: { userAgent: "callback UA" },
    } as unknown as ConversionRow;
    expect(column("contextState").value(privacy)).toBe("Collection disabled (privacy)");
    // 回调网络信息绝不当成原访客上下文展示。
    for (const key of ["ip", "userAgent", "asn", "isBot", "subId1"]) expect(column(key).value(privacy)).toBe("—");
    // captured 仍是有数据；缺失终态仍是不可用（都非 privacy_disabled）。
    expect(column("contextState").value(captured)).toBe("Linked to original click");
  });
});
