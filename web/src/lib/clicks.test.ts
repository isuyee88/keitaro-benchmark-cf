// clicks.test.ts（web）—— CSV 导出纯函数：表头/转义/公式注入防护。
import { describe, it, expect, vi } from "vitest";

import { CLICK_COLUMNS, CLICK_SORTABLE_KEYS, DEFAULT_CLICK_COLUMNS, clicksToCsv, type ClickRow } from "./clicks";

const ROW: ClickRow = {
  ts: "2026-11-03T10:00:00Z",
  clickId: "c1",
  campaignId: "camp-1",
  offerId: "offer-a",
  flowId: null,
  landingId: null,
  sourceId: null,
  subId: "s1",
  country: "US",
  device: "mobile",
  os: "iOS",
  browser: "Safari",
  isBot: false,
  isUnique: true,
};

const col = (key: string) => CLICK_COLUMNS.find((c) => c.key === key)!;

describe("clicksToCsv", () => {
  it("表头与传入列一一对应，行数与数据一致", () => {
    const cols = [col("clickId"), col("subId1"), col("ts")];
    const lines = clicksToCsv([ROW, { ...ROW, clickId: "c2" }], cols).split("\r\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe("Click UUID,Sub ID 1,Date and time");
    expect(lines[1]).toBe("c1,—,2026-11-03 10:00:00");
  });

  it("逗号/引号/换行按 RFC 4180 转义", () => {
    const csv = clicksToCsv([{ ...ROW, country: 'U"S, X' }], [col("country")]);
    expect(csv.split("\r\n")[1]).toBe('"U""S, X"');
  });

  it("公式注入：= + - @ 开头的单元格加前导单引号", () => {
    const csv = clicksToCsv([{ ...ROW, clickId: "=HYPERLINK(1)" }], [col("clickId")]);
    expect(csv.split("\r\n")[1]).toBe("'=HYPERLINK(1)");
  });

  it("未采集列导出 —，不伪造空值", () => {
    expect(col("ip").missing).not.toBe(true);
    expect(col("ip").value(ROW)).toBe("—");
    expect(DEFAULT_CLICK_COLUMNS).toHaveLength(22);
  });
});

describe("bot traffic columns", () => {
  it("drops connection and postal code from the click catalog", () => {
    expect(DEFAULT_CLICK_COLUMNS).not.toContain("connection");
    expect(DEFAULT_CLICK_COLUMNS).not.toContain("postalCode");
    expect(CLICK_COLUMNS.some((c) => String(c.key) === "connection")).toBe(false);
    expect(CLICK_COLUMNS.some((c) => String(c.key) === "postalCode")).toBe(false);
  });

  it("exposes bot verdict/class/TLS/QUIC columns reading requestContext", () => {
    for (const key of ["botVerdict", "botClass", "tlsStack", "quic"]) {
      expect(CLICK_COLUMNS.some((c) => c.key === key)).toBe(true);
    }
    const row: ClickRow = {
      ...ROW,
      requestContext: { bot_verdict: "bot", bot_class: "automated", tls_stack: "TLSv1.3", quic: "1" },
    };
    expect(col("botVerdict").value(row)).toBe("bot");
    expect(col("botClass").value(row)).toBe("automated");
    expect(col("tlsStack").value(row)).toBe("TLSv1.3");
    expect(col("quic").value(row)).toBe("1");
    expect(col("botVerdict").value(ROW)).toBe("—");
  });

  it("does not register bot labels as server sortable", () => {
    for (const key of ["botVerdict", "botClass", "tlsStack", "quic"]) {
      expect((CLICK_SORTABLE_KEYS as readonly string[]).includes(key)).toBe(false);
    }
  });
});

describe("fetchClicks time bounds", () => {
  it("sends until_iso in cursor mode as well as sorted pagination", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ ok: true, rows: [], next_before: null }), { status: 200 }));
    try {
      const { fetchClicks } = await import("./clicks");
      await fetchClicks({ sinceIso: "2026-11-09T01:30:00.000Z", untilIso: "2026-11-09T02:30:00.000Z" });
      expect(new URL(String(fetchMock.mock.calls[0][0]), "https://example.test").searchParams.get("until_iso")).toBe(
        "2026-11-09T02:30:00.000Z",
      );
    } finally {
      fetchMock.mockRestore();
    }
  });
});

it("shows and exports complete IPv6, network metadata and all ten Sub IDs", () => {
  const row: ClickRow = {
    ...ROW,
    requestContext: {
      ip: "2001:db8:1234:5678:9abc:def0:1234:5678",
      asn: "1234",
      asOrganization: "Example network",
      city: "Taipei",
      region: "Taiwan",
    },
    context: {
      subIds: ["first", "", "", "", "fifth", "", "", "", "", "tenth"],
      searchEngine: "Google",
      xRequestedWith: "com.example.app",
      userAgent: "example ua",
    },
  };
  expect(col("ip").value(row)).toBe(row.requestContext!.ip);
  expect(col("asn").value(row)).toBe("1234");
  expect(col("subId1").value(row)).toBe("first");
  expect(col("subId5").value(row)).toBe("fifth");
  expect(col("subId10").value(row)).toBe("tenth");
  expect(col("searchEngine").value(row)).toBe("Google");
  expect(col("requestedWith").value(row)).toBe("com.example.app");
  expect(clicksToCsv([row], [col("ip"), col("subId10")])).toContain("2001:db8:1234:5678:9abc:def0:1234:5678,tenth");
});
