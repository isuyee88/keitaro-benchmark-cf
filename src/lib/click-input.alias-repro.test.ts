/**
 * 参数别名端到端回归（防功能降级护栏）。
 *
 * 契约：campaign 级、source 级、global 级别名都必须能把「任意查询参数名」映射到规范槽位，
 * 且 campaign 级优先于 source 级优先于 canonical 名优先于 global 级。
 *
 * 由生产回归事件驱动：别名一度整体失效。任何清理/重构都不得让本文件变红。
 */
import { describe, expect, it } from "vitest";

import { normalizeClickInput } from "./click-input";

const url = (qs: string) => new URL(`https://t.example/?${qs}`);

describe("inbound parameter aliases (anti-regression)", () => {
  it("campaign-level alias maps an arbitrary query param onto the canonical slot", () => {
    const out = normalizeClickInput({
      url: url("camp_kw=hello"),
      campaignAliases: { keyword: ["camp_kw"] },
    });
    expect(out.canonical.keyword).toBe("hello");
  });

  it("global-level alias maps an arbitrary query param onto the canonical slot", () => {
    const out = normalizeClickInput({
      url: url("g_kw=world"),
      globalAliases: { keyword: "g_kw" },
    });
    expect(out.canonical.keyword).toBe("world");
  });

  it("source-level alias maps an arbitrary query param onto the canonical slot", () => {
    const out = normalizeClickInput({
      url: url("src_kw=txt"),
      sourceAliases: { keyword: ["src_kw"] },
    });
    expect(out.canonical.keyword).toBe("txt");
  });

  it("campaign alias wins over source alias for the same slot", () => {
    const out = normalizeClickInput({
      url: url("camp_kw=A&src_kw=B"),
      campaignAliases: { keyword: ["camp_kw"] },
      sourceAliases: { keyword: ["src_kw"] },
    });
    expect(out.canonical.keyword).toBe("A");
  });

  it("campaign alias wins over the canonical parameter name", () => {
    const out = normalizeClickInput({
      url: url("keyword=canonical&camp_kw=aliased"),
      campaignAliases: { keyword: ["camp_kw"] },
    });
    expect(out.canonical.keyword).toBe("aliased");
  });

  it("falls back to the canonical parameter name when no alias is configured", () => {
    const out = normalizeClickInput({ url: url("sub_id_1=seven") });
    expect(out.canonical.sub_id_1).toBe("seven");
  });

  it("global aliases built the way click.ts builds them (every key, empty string when unset) still work", () => {
    // click.ts 用 INBOUND_PARAMETER_KEYS 全量映射 + 未配置填空串；必须不破坏已配置的项。
    const out = normalizeClickInput({
      url: url("g_sub=five"),
      globalAliases: {
        keyword: "",
        cost: "",
        currency: "",
        source: "",
        external_id: "",
        ad_campaign_id: "",
        creative_id: "",
        sub_id_1: "g_sub",
      },
    });
    expect(out.canonical.sub_id_1).toBe("five");
  });
});
