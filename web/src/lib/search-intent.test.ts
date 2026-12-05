import { describe, expect, it } from "vitest";
import { parseSearchIntent } from "./search-intent";

describe("parseSearchIntent (#881)", () => {
  it("忽略普通实体关键词检索，不干扰原有动作与对象搜索", () => {
    expect(parseSearchIntent("camp")).toEqual([]);
    expect(parseSearchIntent("Offers")).toEqual([]);
  });

  it("将自然语言时间+国家意图解析为 Clicks log 路由", () => {
    const res = parseSearchIntent("yesterday clicks US");
    expect(res).toHaveLength(1);
    expect(res[0].path).toContain("/reports/clicks?");
    expect(res[0].path).toContain("range=yesterday");
    expect(res[0].path).toContain("US");
  });

  it("将拒绝转化意图解析为 Conversions log 路由", () => {
    const res = parseSearchIntent("7d rejected conversions");
    expect(res).toHaveLength(1);
    expect(res[0].path).toContain("/reports/conversions?");
    expect(res[0].path).toContain("range=7d");
    expect(res[0].path).toContain("rejected");
  });
});
