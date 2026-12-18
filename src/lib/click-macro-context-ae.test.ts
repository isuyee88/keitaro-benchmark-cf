// click-macro-context-ae.test.ts —— 出站延迟宏的 AE 点击事件兜底解析单测。
import { describe, expect, it, vi } from "vitest";

import {
  createAeMacroContextResolver,
  fetchClickMacroContextsFromAe,
  parseAeMacroContext,
} from "./click-macro-context-ae";
import type { Env } from "../types";

const AE_ROW = {
  clickId: "305128bf3b.0mxs725zkqy50c8c1km",
  subId1: "188016093",
  subId2: "f07d17cf6c152a23678e189dfc084db7",
  subId3: "1322451",
  subId4: "aliexpress.com1v2-8",
  subId5: "",
  ctx: JSON.stringify({
    // b20 只保留 subId6–10（前 5 位置 null），与 AE 写入契约一致。
    subIds: [null, null, null, null, null, "", "", "", "t10-value", ""],
    externalId: "feacd1abc8ff4554000001a28659605dd",
  }),
};

describe("parseAeMacroContext", () => {
  it("从 AE 行解析 externalId 与 subIds（b14–b18 + b20 尾部）", () => {
    const ctx = parseAeMacroContext(AE_ROW);
    expect(ctx?.externalId).toBe("feacd1abc8ff4554000001a28659605dd");
    expect(ctx?.subIds).toEqual([
      "188016093",
      "f07d17cf6c152a23678e189dfc084db7",
      "1322451",
      "aliexpress.com1v2-8",
      "",
      "",
      "",
      "",
      "t10-value",
      "",
    ]);
  });

  it("无 externalId 且无任何 subId → null（调用方延后，不发空值）", () => {
    expect(parseAeMacroContext({ clickId: "c", ctx: "not-json" })).toBeNull();
    expect(
      parseAeMacroContext({
        clickId: "c",
        ctx: JSON.stringify({ subIds: [null, null, null, null, null, "", "", "", "", ""] }),
      }),
    ).toBeNull();
  });
});

describe("fetchClickMacroContextsFromAe", () => {
  it("按 clickId 建档、跳过无宏值的行、缺 ANALYTICS_SQL 时返回空表", async () => {
    const env = {
      ANALYTICS_SQL: {
        query: vi.fn(async () => ({ data: [AE_ROW, { clickId: "other", ctx: "{}" }] })),
      },
    } as unknown as Env;
    const map = await fetchClickMacroContextsFromAe(env, ["305128bf3b.0mxs725zkqy50c8c1km", "other", null]);
    expect(map.size).toBe(1);
    expect(map.get("305128bf3b.0mxs725zkqy50c8c1km")?.externalId).toBe("feacd1abc8ff4554000001a28659605dd");
    expect(await fetchClickMacroContextsFromAe({} as unknown as Env, ["x"])).toEqual(new Map());
  });
});

describe("createAeMacroContextResolver", () => {
  it("命中返回上下文；空 clickId / AE 抛错一律收敛为 null（调用方延后）", async () => {
    const ok = createAeMacroContextResolver({
      ANALYTICS_SQL: { query: vi.fn(async () => ({ data: [AE_ROW] })) },
    } as unknown as Env);
    expect((await ok("305128bf3b.0mxs725zkqy50c8c1km"))?.externalId).toBe("feacd1abc8ff4554000001a28659605dd");
    expect(await ok("")).toBeNull();

    const boom = createAeMacroContextResolver({
      ANALYTICS_SQL: {
        query: vi.fn(async () => {
          throw new Error("ae unavailable");
        }),
      },
    } as unknown as Env);
    expect(await boom("any-click")).toBeNull();
  });
});
