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
  country: "US",
  device: "mobile",
  os: "iOS",
  browser: "Safari",
  isBot: false,
  isUnique: true,
};

describe("clicksToCsv", () => {
  it("表头与传入列一一对应，行数与数据一致", () => {
    const cols = CLICK_COLUMNS.slice(0, 3);
    const lines = clicksToCsv([ROW, { ...ROW, clickId: "c2" }], cols).split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe("时间,Click ID,Campaign");
    expect(lines[1].startsWith("2026-11-03T10:00:00Z,c1,camp-1")).toBe(true);
  });

  it("逗号/引号/换行按 RFC 4180 转义", () => {
    const csv = clicksToCsv([{ ...ROW, country: 'U"S, X' }], [CLICK_COLUMNS[7]]);
    expect(csv.split("\n")[1]).toBe('"U""S, X"');
  });

  it("公式注入：= + - @ 开头的单元格加前导单引号", () => {
    const csv = clicksToCsv([{ ...ROW, clickId: "=HYPERLINK(1)" }], [CLICK_COLUMNS[1]]);
    expect(csv.split("\n")[1]).toBe("'=HYPERLINK(1)");
  });
});
