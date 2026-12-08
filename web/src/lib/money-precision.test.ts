// money-precision.test.ts —— 金额精度契约：表驱动 + 属性测试。
// 核心不变量（对应验收 A1）：任何非零金额都不得被渲染成 0 / 0.00。
import { describe, it, expect } from "vitest";

import { MONEY_BASE_DIGITS, MONEY_MAX_DIGITS, moneyDigits, nonZeroDigits, roundsToZero } from "./money-precision";
import { fmtMoney, fmtMetricMoney } from "./report";
import { setDisplayCurrency, setDisplayMoneyDecimals } from "./display-currency";

const METRICS = Object.keys(MONEY_BASE_DIGITS) as Array<keyof typeof MONEY_BASE_DIGITS>;

/** 覆盖 1e-9 … 1e6 的量级、负值与边界值。 */
const MAGNITUDES = [
  1e-9, 1e-8, 1e-7, 1e-6, 1e-5, 1e-4, 1.92e-4, 9.99e-4, 1e-3, 0.0042, 0.016955, 0.01, 0.5, 1, 12.5, 30, 1234.5678, 1e6,
];
const SIGNS = [1, -1];

function formattedNumber(text: string): number {
  return Number(text.replace(/^[^0-9-]*/, "").replace(/^[A-Z]{3}\s/, ""));
}

describe("nonZeroDigits / roundsToZero", () => {
  it("0 与非有限值不抬位（0 显示成 0.00 是正确的）", () => {
    expect(nonZeroDigits(0, 2)).toBe(2);
    expect(nonZeroDigits(Number.NaN, 2)).toBe(2);
    expect(nonZeroDigits(Number.POSITIVE_INFINITY, 2)).toBe(2);
    expect(roundsToZero(0, 2)).toBe(false);
  });

  it("已能在基础位显示的非零值不抬位", () => {
    expect(nonZeroDigits(12.5, 2)).toBe(2);
    expect(nonZeroDigits(-12.5, 2)).toBe(2);
    expect(nonZeroDigits(0.016955, 4)).toBe(4);
  });

  it("基础位会归零的非零值抬到「刚好不归零」（最小位数，不是完整精度）", () => {
    // 0.000192 在 4 位下是 0.0002（非零）→ 停在 4 位，不继续抬到 6 位。
    // 语义是「绝不谎报 0」，不是「无损显示」；常规舍入仍然发生。
    expect(nonZeroDigits(0.000192, 2)).toBe(4);
    expect(nonZeroDigits(0.0001, 2)).toBe(4);
    expect(nonZeroDigits(0.00004, 2)).toBe(5);
    expect(nonZeroDigits(1e-6, 2)).toBe(6);
  });

  it("抬到上限仍归零时停在上限并由 roundsToZero 标记（交由科学计数法处理）", () => {
    expect(nonZeroDigits(1e-12, 2)).toBe(MONEY_MAX_DIGITS);
    expect(roundsToZero(1e-12, MONEY_MAX_DIGITS)).toBe(true);
    expect(roundsToZero(1e-6, MONEY_MAX_DIGITS)).toBe(false);
  });

  it("基础位非法（负数/小数/NaN）时收敛到 [0, max] 内的整数", () => {
    expect(nonZeroDigits(1, -5)).toBe(0);
    expect(nonZeroDigits(1, 2.7)).toBe(2);
    expect(nonZeroDigits(1, Number.NaN)).toBe(0);
    expect(nonZeroDigits(1, 999)).toBe(MONEY_MAX_DIGITS);
  });
});

describe("moneyDigits（按指标契约）", () => {
  it("契约内指标用契约基础位，契约外回退全局设置", () => {
    expect(moneyDigits(1, "cost", 2)).toBe(4);
    expect(moneyDigits(1, "cpc", 2)).toBe(4);
    expect(moneyDigits(1, "epc", 2)).toBe(4);
    expect(moneyDigits(1, "revenue", 2)).toBe(2);
    expect(moneyDigits(1, "payout", 2)).toBe(2);
    expect(moneyDigits(1, "profit", 2)).toBe(2);
    // 契约外的指标走 fallback
    expect(moneyDigits(1, "unknown" as never, 3)).toBe(3);
  });

  it("契约基础位同样套非零保底", () => {
    expect(moneyDigits(0.000192, "revenue", 2)).toBe(4);
    expect(moneyDigits(1e-6, "cost", 2)).toBe(6);
  });
});

describe("fmtMoney / fmtMetricMoney", () => {
  it("非零值绝不渲染成 0（属性测试：全量级 × 正负 × 全指标）", () => {
    setDisplayCurrency("USD");
    setDisplayMoneyDecimals(2);
    for (const metric of METRICS) {
      for (const mag of MAGNITUDES) {
        for (const sign of SIGNS) {
          const v = mag * sign;
          const text = fmtMetricMoney(v, metric);
          expect(formattedNumber(text), `${metric} ${v} -> ${text}`).not.toBe(0);
        }
      }
    }
  });

  it("显式传 digits 的旧调用方同样受非零保底保护", () => {
    setDisplayCurrency("USD");
    expect(formattedNumber(fmtMoney(0.000192, 2))).not.toBe(0);
    expect(fmtMoney(0.000192, 2)).toBe("$0.0002");
  });

  it("超出 8 位小数仍归零时改用科学计数法，绝不谎报 0", () => {
    setDisplayCurrency("USD");
    const text = fmtMoney(1e-12, 2);
    expect(text).toContain("e-");
    expect(formattedNumber(text)).not.toBe(0);
  });

  it("0 仍显示为 0.00（不抬位、不科学计数法）", () => {
    setDisplayCurrency("USD");
    setDisplayMoneyDecimals(2);
    expect(fmtMoney(0)).toBe("$0.00");
    expect(fmtMetricMoney(0, "cost")).toBe("$0.0000");
  });

  it("生产实测样本：成本 0.016955 / 收入 0.000192 不再归零", () => {
    setDisplayCurrency("USD");
    setDisplayMoneyDecimals(2);
    expect(fmtMetricMoney(0.016955, "cost")).toBe("$0.0170");
    // 收入基础 2 位会归零 → 保底抬到 4 位，舍入成 0.0002（非零，信息不再丢失）
    expect(fmtMetricMoney(0.000192, "revenue")).toBe("$0.0002");
  });

  it("大额收入保持 2 位可读（不因契约变成 $12.500000）", () => {
    setDisplayCurrency("USD");
    setDisplayMoneyDecimals(2);
    expect(fmtMetricMoney(12.5, "revenue")).toBe("$12.50");
    expect(fmtMetricMoney(1234.5678, "payout")).toBe("$1234.57");
  });

  it("未知币种回退到 ISO 代码前缀，数值仍不归零", () => {
    setDisplayCurrency("CHF");
    const text = fmtMetricMoney(0.000192, "revenue");
    expect(text.startsWith("CHF ")).toBe(true);
    expect(formattedNumber(text)).not.toBe(0);
  });

  it("全局 moneyDecimals 仍是契约外指标的兜底", () => {
    setDisplayCurrency("USD");
    setDisplayMoneyDecimals(3);
    expect(fmtMetricMoney(1, "unknown" as never)).toBe("$1.000");
    // 契约内指标不受全局设置影响
    expect(fmtMetricMoney(1, "cost")).toBe("$1.0000");
  });
});
