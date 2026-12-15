// #1549: UI log labels follow the active locale, while CSV headers stay canonical English
// (stable machine-readable contract shared with the server-side streaming export).
import { afterEach, describe, expect, it } from "vitest";

import { CLICK_COLUMNS, clicksToCsv, type ClickRow } from "./clicks";
import { CONVERSION_COLUMNS, conversionsToCsv, type ConversionRow } from "./conversions";
import i18n from "./i18n";
import { logColumnLabel, logGroupLabel } from "./log-columns";
import zhCN from "../locales/zh-CN.json";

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

const CONVERSION: ConversionRow = {
  id: 1,
  conversionId: "cv-1",
  clickId: "c1",
  campaignId: "camp-1",
  offerId: null,
  flowId: null,
  landingId: null,
  sourceId: null,
  createdAt: "2026-11-03T10:00:00Z",
  status: "approved",
  statusRaw: "approved",
  conversionType: "sale",
  revenue: 1,
  payout: 0,
  cost: 0,
  currency: "USD",
  isUnique: true,
  attributed: true,
};

describe("#1549 log label localization", () => {
  afterEach(async () => {
    await i18n.changeLanguage("en-US");
  });

  it("renders localized labels for zh-CN and falls back to the source label", async () => {
    i18n.addResourceBundle("zh-CN", "translation", zhCN, true, true);
    await i18n.changeLanguage("zh-CN");
    expect(logColumnLabel("clickId", "Click UUID")).toBe("点击 UUID");
    expect(logColumnLabel("ts", "Date and time")).toBe("日期与时间");
    expect(logColumnLabel("campaignId", "Camp. ID")).toBe("活动 ID");
    expect(logColumnLabel("conversionId", "Transaction ID (tid)")).toBe("交易 ID（tid）");
    // Schema identifiers are not translated; unknown keys keep the source label.
    expect(logColumnLabel("requestedWith", "X-Requested-With")).toBe("X-Requested-With");
    expect(logColumnLabel("futureField", "Future field")).toBe("Future field");
    expect(logGroupLabel("geo", "GEO")).toBe("地理");
    expect(logGroupLabel("other", "Other details")).toBe("其他详情");
  });

  it("keeps CSV headers canonical English regardless of the UI locale", async () => {
    i18n.addResourceBundle("zh-CN", "translation", zhCN, true, true);
    await i18n.changeLanguage("zh-CN");
    const clickCols = CLICK_COLUMNS.filter((c) => ["clickId", "ts"].includes(String(c.key)));
    expect(clicksToCsv([ROW], clickCols).split("\r\n")[0]).toBe("Click UUID,Date and time");
    const conversionCols = CONVERSION_COLUMNS.filter((c) => ["conversionId", "clickDatetime"].includes(String(c.key)));
    expect(conversionsToCsv([CONVERSION], conversionCols).split("\r\n")[0]).toBe(
      "Transaction ID (tid),Click date and time",
    );
  });

  it("provides a localized label key for every catalog column", async () => {
    i18n.addResourceBundle("zh-CN", "translation", zhCN, true, true);
    await i18n.changeLanguage("zh-CN");
    const zhLocale = zhCN as Record<string, string>;
    for (const column of [...CLICK_COLUMNS, ...CONVERSION_COLUMNS]) {
      expect(zhLocale[`log.col.${column.key}`], `zh label for ${column.key}`).toBeTruthy();
      expect(logColumnLabel(column.key, column.label), `column ${column.key}`).toBe(zhLocale[`log.col.${column.key}`]);
    }
  });
});
