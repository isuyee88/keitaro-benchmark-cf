// simulate.test.ts（web）—— #530 模拟器参数文本域解析（与服务端边界一致）。
import { describe, expect, it } from "vitest";

import { parseParameters } from "./simulate";

describe("parseParameters", () => {
  it("解析每行 key=value，键与值两侧 trim、保留内部空格与内部 '=',空行忽略", () => {
    const r = parseParameters("utm_campaign=x\ncost=1.5\n\n sub_id_1 = s1 \nk =  a b  \nq=y=z");
    expect(r).toEqual({
      ok: true,
      value: {
        utm_campaign: "x",
        cost: "1.5",
        sub_id_1: "s1",
        k: "a b",
        q: "y=z",
      },
    });
  });

  it("拒绝超过 100 项、非法键名与超长值", () => {
    const many = Array.from({ length: 101 }, (_, i) => `k${i}=v`).join("\n");
    expect(parseParameters(many)).toMatchObject({ ok: false });
    expect(parseParameters("a b=v")).toMatchObject({ ok: false });
    expect(parseParameters("=v")).toMatchObject({ ok: false });
    expect(parseParameters(`k=${"x".repeat(2049)}`)).toMatchObject({ ok: false });
  });
});
