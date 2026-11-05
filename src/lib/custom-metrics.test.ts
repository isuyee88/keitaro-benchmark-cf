// custom-metrics.test.ts —— #14 自定义指标公式白名单解析器（服务端 PUT 校验与前端求值共用）。
import { describe, it, expect } from "vitest";

import {
  CUSTOM_METRIC_FIELDS,
  evaluateFormula,
  formulaError,
  formatMetricValue,
  parseFormula,
} from "../../shared/custom-metrics";

function ast(src: string) {
  const r = parseFormula(src);
  if (!r.ok) throw new Error(`expected valid formula: ${src} — ${r.error}`);
  return r.ast;
}

describe("parseFormula —— 合法公式", () => {
  it("接受 e2e/settings.spec.ts 使用的带空格写法", () => {
    const r = parseFormula("revenue / clicks");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.fields).toEqual(["revenue", "clicks"]);
  });

  it("四则运算与括号遵循优先级", () => {
    const values = { revenue: 100, cost: 40, clicks: 10 };
    expect(evaluateFormula(ast("(revenue - cost) / clicks"), values)).toBe(6);
    expect(evaluateFormula(ast("revenue - cost / clicks"), values)).toBe(96);
    expect(evaluateFormula(ast("revenue / 2 + cost"), values)).toBe(90);
    expect(evaluateFormula(ast("clicks * 0.1"), values)).toBeCloseTo(1, 10);
  });

  it("一元正负号可叠加", () => {
    expect(evaluateFormula(ast("-clicks"), { clicks: 7 })).toBe(-7);
    expect(evaluateFormula(ast("--clicks"), { clicks: 7 })).toBe(7);
    expect(evaluateFormula(ast("clicks - -2"), { clicks: 7 })).toBe(9);
  });

  it("fields 去重且只含基础指标白名单", () => {
    const r = parseFormula("clicks + clicks + roi");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.fields).toEqual(["clicks", "roi"]);
      for (const f of r.fields) expect(CUSTOM_METRIC_FIELDS).toContain(f);
    }
  });
});

describe("parseFormula —— 非法公式一律拒绝", () => {
  const cases: Array<[string, string]> = [
    ["", "公式不能为空"],
    ["   ", "公式不能为空"],
    ["clicks**2", "公式不完整"],
    ["foo / clicks", "未知指标"],
    ["clicks; DROP TABLE offers", "不支持的字符"],
    ["1 +", "公式不完整"],
    ["1 + 2", "至少要引用一个指标"],
    ["(clicks + 1", "括号不匹配"],
    ["clicks + 1)", "公式有多余内容"],
    ["clicks 1", "公式有多余内容"],
    ["1.", "小数点后缺数字"],
    ["1.2.3", "不支持的字符"],
    ["revenue.clicks", "不支持的字符"],
    ["max(clicks, 1)", "不支持的字符"],
    ["clicks > 1", "不支持的字符"],
    ["clicks = 1", "不支持的字符"],
    ["* clicks", "公式不完整"],
  ];

  for (const [src, expected] of cases) {
    it(`拒绝 ${JSON.stringify(src)}`, () => {
      const err = formulaError(src);
      expect(err, src).not.toBeNull();
      expect(err).toContain(expected);
    });
  }

  it("超长公式被拒绝", () => {
    const long = `clicks${" + 1".repeat(200)}`;
    expect(long.length).toBeGreaterThan(500);
    expect(formulaError(long)).toContain("公式过长");
  });
});

describe("evaluateFormula —— 数值稳定性", () => {
  it("缺失字段按 0，除零返回 0 而非 Infinity", () => {
    expect(evaluateFormula(ast("revenue / clicks"), {})).toBe(0);
    expect(evaluateFormula(ast("revenue / clicks"), { revenue: 5, clicks: 0 })).toBe(0);
    expect(evaluateFormula(ast("cost + revenue"), { revenue: 3 })).toBe(3);
  });

  it("非有限输入按 0 处理", () => {
    expect(evaluateFormula(ast("clicks * 2"), { clicks: Number.POSITIVE_INFINITY })).toBe(0);
    expect(evaluateFormula(ast("clicks * 2"), { clicks: Number.NaN })).toBe(0);
  });

  it("溢出量级回落 0", () => {
    expect(evaluateFormula(ast("clicks * clicks"), { clicks: 1e10 })).toBe(0);
  });
});

describe("formatMetricValue", () => {
  it("按 format 与 decimals 渲染", () => {
    expect(formatMetricValue(1.2345, "number", 2)).toBe("1.23");
    expect(formatMetricValue(1.23456, "money", 3)).toBe("1.235");
    expect(formatMetricValue(0.1234, "percent", 1)).toBe("12.3%");
  });

  it("decimals 越界被夹到 0..6，非有限值渲染 0", () => {
    expect(formatMetricValue(1.5, "number", -3)).toBe("2");
    expect(formatMetricValue(1.5, "number", 99)).toBe("1.500000");
    expect(formatMetricValue(Number.NaN, "money", 2)).toBe("0.00");
  });
});
