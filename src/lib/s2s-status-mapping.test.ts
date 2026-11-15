// s2s-status-mapping.test.ts —— #348 S2S 状态字典映射解析器（A1 差异表 #26）。
// 映射来源 = Traffic Source 配置的 JSON 行（如 {"sale":"converted","lead":"pending"}）；
// 校验：对象、键 ∈ POSTBACK_STATUSES、值 ≤64 字符且字符集安全、≤50 条。
import { describe, expect, it } from "vitest";
import { parseS2SStatusMapping } from "../../shared/s2s-status-mapping";

describe("parseS2SStatusMapping", () => {
  it("accepts a valid JSON string and returns the mapping", () => {
    expect(parseS2SStatusMapping('{"sale":"converted","lead":"pending"}')).toEqual({
      ok: true,
      mapping: { sale: "converted", lead: "pending" },
    });
  });

  it("accepts an already-parsed object", () => {
    expect(parseS2SStatusMapping({ sale: "converted" })).toEqual({ ok: true, mapping: { sale: "converted" } });
  });

  it.each([undefined, null, ""])("treats %j as an empty unrestricted mapping", (raw) => {
    expect(parseS2SStatusMapping(raw)).toEqual({ ok: true, mapping: {} });
  });

  it.each([
    "{bad",
    "[]",
    '"sale"',
    "null",
    "1",
    { sale: 1 },
    { sale: "" },
    { sale: "has space" },
    { sale: "<script>" },
    { sale: "a&b" },
    { sale: `${"x".repeat(65)}` },
    { unknown: "converted" },
    { SALE: "converted" },
    {
      sale: "converted",
      lead: "pending",
      rejected: "r",
      trash: "t",
      registration: "g",
      deposit: "d",
      new: "n",
      rebill: "b",
      custom: "c",
    },
  ])("rejects invalid mapping %j", (raw) => {
    expect(parseS2SStatusMapping(raw).ok).toBe(false);
  });

  it("accepts a mapping over all eight enum keys", () => {
    const entries = Object.fromEntries(
      ["new", "sale", "lead", "rejected", "trash", "registration", "deposit", "rebill"].map((key) => [key, "x"]),
    );
    expect(parseS2SStatusMapping(entries)).toEqual({ ok: true, mapping: entries });
    // 键域受枚举封闭约束：任何枚举外键（含第 9 个）即拒——50 条上限是防御性常量，
    // 在当前 8 项枚举下不可达（键域封闭优先）。
    expect(parseS2SStatusMapping({ ...entries, extra: "x" }).ok).toBe(false);
  });

  it("accepts the maximum value length of 64 chars", () => {
    expect(parseS2SStatusMapping({ sale: "x".repeat(64) }).ok).toBe(true);
  });
});
