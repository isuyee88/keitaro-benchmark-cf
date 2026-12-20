// import-conversions-p27.test.ts —— #1746 PR 2.7：批量导入预取/FX 换汇 + 无 tid 复购策略单测。
import { describe, expect, it } from "vitest";

import { resetFxRatesCache } from "./fx-rates";
import { importConversions } from "./import-conversions";
import { createTestD1 } from "./testing/sqlite-d1";
import { resolveConversionId } from "../routes/postback/handler";
import type { Env } from "../types";

describe("importConversions FX settlement & batch prefetch (#1746 PR 2.7)", () => {
  it("按账户币种一次性换算 revenue_account / payout_account（与 postback 同口径）", async () => {
    resetFxRatesCache();
    const db = await createTestD1();
    const env = {
      DB: db,
      FX_RATES_JSON: JSON.stringify({ "EUR->USD": 2 }),
    } as unknown as Env;

    const result = await importConversions(
      db,
      [
        { conversionId: "fx-1", clickId: "clk-1", revenue: 10, payout: 5, currency: "EUR" },
        { conversionId: "fx-2", clickId: "clk-2", revenue: 12, payout: 4, currency: "USD" },
      ],
      false,
      [],
      undefined,
      undefined,
      { env, accountCurrency: "USD" },
    );

    expect(result).toMatchObject({ inserted: 2, failed: 0 });
    const eurRow = (await db
      .prepare(
        "SELECT revenue, revenue_account, payout_account, account_currency FROM conversions WHERE conversion_id=?",
      )
      .bind("fx-1")
      .first()) as Record<string, unknown>;
    expect(eurRow).toMatchObject({
      revenue: 10,
      revenue_account: 20,
      payout_account: 10,
      account_currency: "USD",
    });

    const usdRow = (await db
      .prepare(
        "SELECT revenue, revenue_account, payout_account, account_currency FROM conversions WHERE conversion_id=?",
      )
      .bind("fx-2")
      .first()) as Record<string, unknown>;
    expect(usdRow).toMatchObject({
      revenue: 12,
      revenue_account: 12,
      payout_account: 4,
      account_currency: "USD",
    });
  });
});

describe("resolveConversionId missing-tid policy (#1746 C2-7)", () => {
  it("一次性转化（sale）保持确定性键；复购/续费/充值（rebill/deposit）生成唯一随机键防覆盖", async () => {
    const s1 = await resolveConversionId("clk-abc", undefined, "sale");
    const s2 = await resolveConversionId("clk-abc", undefined, "sale");
    expect(s1).toBe("auto:clk-abc:sale");
    expect(s2).toBe(s1);

    const r1 = await resolveConversionId("clk-abc", undefined, "sale", "rebill");
    const r2 = await resolveConversionId("clk-abc", undefined, "sale", "rebill");
    expect(r1).toMatch(/^auto:clk-abc:sale:/);
    expect(r2).not.toBe(r1);

    const d1 = await resolveConversionId("clk-abc", undefined, "deposit");
    const d2 = await resolveConversionId("clk-abc", undefined, "deposit");
    expect(d1).toMatch(/^auto:clk-abc:deposit:/);
    expect(d2).not.toBe(d1);
  });
});
