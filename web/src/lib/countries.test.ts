// countries.test.ts —— #293 国家目录与往返序列化契约。
import { describe, expect, it } from "vitest";

import { COUNTRIES, countryCodesToJson, countryLabel, parseCountryCodes } from "./countries";

describe("#293 countries 目录", () => {
  it("全量为 ISO alpha-2：码大写 2 字母且唯一，均有展示名", () => {
    expect(COUNTRIES.length).toBeGreaterThanOrEqual(240);
    const codes = COUNTRIES.map((c) => c.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of COUNTRIES) {
      expect(c.code).toMatch(/^[A-Z]{2}$/);
      expect(c.name.length).toBeGreaterThan(0);
      expect(countryLabel(c.code)).toBe(c.name);
    }
  });

  it("常用码存在（美/德/英/中）", () => {
    for (const code of ["US", "DE", "GB", "CN"]) {
      expect(COUNTRIES.some((c) => c.code === code)).toBe(true);
    }
  });
});

describe("#293 parseCountryCodes / countryCodesToJson 往返", () => {
  it("合法 JSON 往返一致（排序去重、大写归一）", () => {
    expect(parseCountryCodes('["US","DE"]')).toEqual(["DE", "US"]);
    expect(parseCountryCodes('["us","DE","US"]')).toEqual(["DE", "US"]); // 旧数据小写兼容、排序去重
    expect(countryCodesToJson(["DE", "US"])).toBe('["DE","US"]');
    expect(countryCodesToJson(parseCountryCodes('["US","DE"]'))).toBe('["DE","US"]');
  });

  it("空/NULL/非法 JSON → 未选择（服务端「空=不限」语义）", () => {
    for (const v of [null, undefined, "", "  ", "{not-json", '{"US":1}', '["USA"]']) {
      expect(parseCountryCodes(v as string)).toEqual([]);
    }
    expect(countryCodesToJson([])).toBe("");
  });
});
