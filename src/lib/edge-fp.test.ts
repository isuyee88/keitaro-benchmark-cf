// edge-fp.test.ts —— #881 Phase 3：验证非敏感公共配置的安全序列化、注入脚本与 env 回退开关。
import { describe, expect, it } from "vitest";
import {
  collectEdgeFp,
  edgeFpInlineScript,
  isEdgeFpInjectionEnabled,
  safeSerializeEdgeFp,
  type EdgeFpPayload,
} from "./edge-fp";
import { defaultRuntimeSettings } from "./runtime-settings";

describe("safeSerializeEdgeFp (#881 Phase 3)", () => {
  it("转义 < 防止内联内容提前闭合 </script>（HTML 注入抵御）", () => {
    const payload: EdgeFpPayload = { currency: "<EUR>", timezone: "</script><script>alert(1)" };
    const json = safeSerializeEdgeFp(payload);
    expect(json).not.toContain("<");
    expect(json).toContain("\\u003c");
  });

  it("edgeFpInlineScript 写入 window.__DSH_INITIAL__ 且数据侧不含第二个闭合标签", () => {
    const script = edgeFpInlineScript({ currency: "USD", timezone: "UTC", moneyDecimals: 0 });
    expect(script).toContain("window.__DSH_INITIAL__");
    expect(script).toContain('"currency":"USD"');
    // 数据侧所有 "<" 被转义，故唯一 "</script>" 是结尾闭合标签。
    expect(script.split("</script>").length - 1).toBe(1);
  });
});

describe("isEdgeFpInjectionEnabled (#881 Phase 3)", () => {
  it("默认开（缺失/空串）", () => {
    expect(isEdgeFpInjectionEnabled({})).toBe(true);
    expect(isEdgeFpInjectionEnabled({ EDGE_FP_INJECTION: "" })).toBe(true);
    expect(isEdgeFpInjectionEnabled({ EDGE_FP_INJECTION: "true" })).toBe(true);
  });
  it("false/0/off/no 回退关闭", () => {
    for (const v of ["false", "0", "off", "no", "FALSE", "Off"]) {
      expect(isEdgeFpInjectionEnabled({ EDGE_FP_INJECTION: v })).toBe(false);
    }
  });
});

describe("collectEdgeFp (#881 Phase 3)", () => {
  it("映射运行时展示配置 + 品牌元数据到载荷，且只含非敏感字段", async () => {
    const settings = defaultRuntimeSettings();
    settings.main.currency = "JPY";
    settings.main.reportTimezone = "Asia/Tokyo";
    settings.main.moneyDecimals = 0;
    const store = new Map<string, string>([
      [
        "branding:logo",
        JSON.stringify({
          kind: "logo",
          mime: "image/png",
          data: "AAAA", // 4 base64 字符 = 3 字节，与 size 匹配，通过 parseAsset 校验
          size: 3,
          etag: '"abc"',
          updatedAt: "2026-12-11T00:00:00.000Z",
        }),
      ],
    ]);
    const env = {
      LANDING_PAGE_CACHE: {
        async get(key: string) {
          return store.get(key) ?? null;
        },
      },
    } as any;

    const payload = await collectEdgeFp(env, settings);
    expect(payload.currency).toBe("JPY");
    expect(payload.timezone).toBe("Asia/Tokyo");
    expect(payload.moneyDecimals).toBe(0);
    expect(payload.branding?.logo).toMatchObject({ url: "/api/branding/logo", mime: "image/png", etag: '"abc"' });
    expect(payload.branding?.favicon).toBeUndefined();
    // 绝不外泄资产 data 本体。
    expect(JSON.stringify(payload)).not.toContain("AAAA");
  });
});
