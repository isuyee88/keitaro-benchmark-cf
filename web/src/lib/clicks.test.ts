// clicks.test.ts（web）—— CSV 导出纯函数：表头/转义/公式注入防护。
import { describe, it, expect, vi } from "vitest";

import {
  CLICK_COLUMNS,
  DEFAULT_CLICK_COLUMNS,
  clicksToCsv,
  loadVisibleColumns,
  COLUMNS_STORAGE_KEY,
  type ClickRow,
} from "./clicks";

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
    expect(DEFAULT_CLICK_COLUMNS).toHaveLength(19);
  });
});

describe("click log default columns (B1/A4)", () => {
  it("swaps the two placeholder columns for Sub ID 1 and Cost, keeping the count", () => {
    expect(DEFAULT_CLICK_COLUMNS).toHaveLength(19);
    expect(DEFAULT_CLICK_COLUMNS).toContain("subId1");
    expect(DEFAULT_CLICK_COLUMNS).toContain("cost");
    expect(DEFAULT_CLICK_COLUMNS).not.toContain("networkId");
    expect(DEFAULT_CLICK_COLUMNS).not.toContain("connection");
  });

  it("migrates v2 selections additively into v3 without resetting them", () => {
    const values = new Map<string, string>();
    values.set("clicklog.columns.v2", JSON.stringify(["clickId", "ts"]));
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    expect(loadVisibleColumns()).toEqual(["clickId", "ts", "subId1", "cost"]);
    expect(JSON.parse(values.get(COLUMNS_STORAGE_KEY)!)).toEqual(["clickId", "ts", "subId1", "cost"]);
    vi.unstubAllGlobals();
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
      secFetchMode: "navigate",
      secFetchDest: "document",
      secFetchSite: "cross-site",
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
  expect(col("secFetchMode").value(row)).toBe("navigate");
  expect(col("secFetchDest").value(row)).toBe("document");
  expect(col("secFetchSite").value(row)).toBe("cross-site");
  expect(clicksToCsv([row], [col("ip"), col("subId10")])).toContain("2001:db8:1234:5678:9abc:def0:1234:5678,tenth");
});

it("prefers outbound behavior fields in secFetch slots and exposes newly surfaced backend fields", () => {
  const row: ClickRow = {
    ...ROW,
    requestContext: {
      cfRay: "a647689f483334b7",
      ipSource: "cloudflare_header",
      ip_class: "clean",
      ip_score: 0,
      bot_score: 0,
      isEuCountry: false,
      secFetchMode: "navigate",
    },
    context: {
      inboundUrl: "https://p.isuyee.com/c/61?external_id=ext-1&keyword=kw",
      outboundAction: "redirect",
      offerUrl: "https://offer.example/base?a=1",
      destinationUrl: "https://offer.example/base?a=1&subid=abc",
      creativeId: "cr-42",
      currency: "USD",
      workerVersion: "v123",
    },
  };
  expect(col("inboundUrl").value(row)).toBe("https://p.isuyee.com/c/61?external_id=ext-1&keyword=kw");
  expect(col("domain").value(row)).toBe("p.isuyee.com");
  expect(col("secFetchMode").value(row)).toBe("redirect");
  expect(col("secFetchDest").value(row)).toBe("https://offer.example/base?a=1");
  expect(col("secFetchSite").value(row)).toBe("https://offer.example/base?a=1&subid=abc");
  expect(col("creativeId").value(row)).toBe("cr-42");
  expect(col("currency").value(row)).toBe("USD");
  expect(col("cfRay").value(row)).toBe("a647689f483334b7");
  expect(col("ipSource").value(row)).toBe("cloudflare_header");
  expect(col("ipClass").value(row)).toBe("clean");
  expect(col("ipScore").value(row)).toBe("0");
  expect(col("botScore").value(row)).toBe("0");
  expect(col("isEuCountry").value(row)).toBe("No");
  expect(col("workerVersion").value(row)).toBe("v123");
});
