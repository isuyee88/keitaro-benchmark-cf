// helpers-macros.test.ts —— #1746 PR 2.4a (C3-8)：v1/v2 投递宏校验 SSOT 单测。
import { describe, expect, it } from "vitest";

import { macrosChecked, validateDeliveryMacros } from "./helpers";

describe("validateDeliveryMacros (#1746 C3-8 SSOT)", () => {
  it("接受合法入站宏与数值 cost，并原样返回浅拷贝", () => {
    const out = validateDeliveryMacros({ sub_id_1: "camp-1", cost: "1.25" }, "Invalid runtime macros");
    expect(out).toEqual({ sub_id_1: "camp-1", cost: "1.25" });
    expect(macrosChecked({ sub_id_1: "abc", cost: ".5" })).toEqual({ sub_id_1: "abc", cost: ".5" });
  });

  it("拒绝未知键、超长值、超 4096 字节载荷与非法 cost，并保留调用方错误文案", () => {
    expect(() => validateDeliveryMacros({ unknown_key: "x" }, "Invalid runtime macros")).toThrow(
      "Invalid runtime macros",
    );
    expect(() => validateDeliveryMacros({ sub_id_1: "a".repeat(513) }, "Invalid runtime macros")).toThrow(
      "Invalid runtime macros",
    );
    expect(() => validateDeliveryMacros({ cost: "-1.5" }, "Invalid runtime macros")).toThrow("Invalid runtime macros");
    expect(() => macrosChecked({ cost: "NaN" })).toThrow("Invalid Landing delivery macros");
  });
});
