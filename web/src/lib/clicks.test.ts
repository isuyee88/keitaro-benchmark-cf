// clicks.test.ts（web）—— CSV 导出纯函数：表头/转义/公式注入防护。
import { describe, it, expect } from "vitest";

import { CLICK_COLUMNS, clicksToCsv, type ClickRow } from "./clicks";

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
    const cols = [col("clickId"), col("subId"), col("ts")];
    const lines = clicksToCsv([ROW, { ...ROW, clickId: "c2" }], cols).split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe("Event id,Subid,Date and time");
    expect(lines[1]).toBe("c1,s1,2026-11-03 10:00:00");
  });

  it("逗号/引号/换行按 RFC 4180 转义", () => {
    const csv = clicksToCsv([{ ...ROW, country: 'U"S, X' }], [col("country")]);
    expect(csv.split("\n")[1]).toBe('"U""S, X"');
  });

  it("公式注入：= + - @ 开头的单元格加前导单引号", () => {
    const csv = clicksToCsv([{ ...ROW, clickId: "=HYPERLINK(1)" }], [col("clickId")]);
    expect(csv.split("\n")[1]).toBe("'=HYPERLINK(1)");
  });

  it("未采集列导出 —，不伪造空值", () => {
    expect(col("ip").missing).toBe(true);
    expect(col("ip").value(ROW)).toBe("—");
    expect(CLICK_COLUMNS).toHaveLength(20);
  });
});
