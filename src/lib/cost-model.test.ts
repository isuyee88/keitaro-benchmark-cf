// cost-model.test.ts —— #135 成本分辨率单一算法（TDD）。
// 覆盖：显式覆写优先级、skipBotCost bot 排除、唯一点击成本、重复执行幂等。
// 语义沿用现有 resolveClickCost（src/routes/click.ts:268）：auto 参数优先、静态值、
// cpm /1000 折算；并新增显式覆写与 bot 排除。
import { describe, it, expect } from "vitest";

import { resolveClickCost, costWritebackFingerprint, type ClickCostBasis, type ClickCostContext } from "./cost-model";

const CPC: ClickCostBasis = { model: "cpc", staticCost: 2, costAuto: false };
const CPM: ClickCostBasis = { model: "cpm", staticCost: 2000, costAuto: false };

const ctx = (over: ClickCostContext = {}): ClickCostContext => over;

describe("#135 resolveClickCost 单一算法：保 CPC/CPM/CPA/fixed 现有行为", () => {
  it("cpc/cpv/cpa/fixed = 静态原值；cpm = 原值 /1000", () => {
    expect(resolveClickCost({ model: "cpc", staticCost: 2, costAuto: false }, ctx())).toBe(2);
    expect(resolveClickCost({ model: "cpv", staticCost: 0.015, costAuto: false }, ctx())).toBe(0.015);
    expect(resolveClickCost({ model: "cpa", staticCost: 5, costAuto: false }, ctx())).toBe(5);
    expect(resolveClickCost({ model: "fixed", staticCost: 12.5, costAuto: false }, ctx())).toBe(12.5);
    expect(resolveClickCost(CPM, ctx())).toBe(2);
  });

  it("costAuto=1 且出站 cost 参数命中 → 参数值优先（per-click）", () => {
    const basis: ClickCostBasis = { model: "cpm", staticCost: 2000, costAuto: true };
    expect(resolveClickCost(basis, ctx({ paramCost: "0.5" }))).toBe(0.5);
  });

  it("costAuto 参数为空/非法/负 → 回落静态口径", () => {
    const basis: ClickCostBasis = { model: "cpc", staticCost: 3, costAuto: true };
    for (const bad of ["", " ", "abc", "-1", "Infinity"]) {
      expect(resolveClickCost(basis, ctx({ paramCost: bad }))).toBe(3);
    }
  });

  it("静态缺失/非法 → 0（回归不破）", () => {
    expect(resolveClickCost({ model: "cpc", staticCost: -5, costAuto: false }, ctx())).toBe(0);
    expect(resolveClickCost({ model: "cpm", staticCost: NaN, costAuto: false }, ctx())).toBe(0);
    // 缺省（undefined）＝ cpc + 0
    expect(resolveClickCost({ costAuto: false } as ClickCostBasis, ctx())).toBe(0);
  });
});

describe("#135 skipBotCost 消费：机器人点击成本排除", () => {
  it("skipBotCost=on 且 isBot → 0（其余口径一致）", () => {
    expect(resolveClickCost(CPC, ctx({ isBot: true, skipBotCost: true }))).toBe(0);
    expect(resolveClickCost(CPM, ctx({ isBot: true, skipBotCost: true }))).toBe(0);
  });

  it("skipBotCost=off／未判定 bot → 按原口径记成本（回归不破）", () => {
    expect(resolveClickCost(CPC, ctx({ isBot: true, skipBotCost: false }))).toBe(2);
    expect(resolveClickCost(CPC, ctx({ isBot: false, skipBotCost: true }))).toBe(2);
    // 未判定（undefined isBot / undefined skipBotCost）＝ 无机器人口径
    expect(resolveClickCost(CPC, ctx({}))).toBe(2);
  });

  it("默认 skipBotCost=off：不设值即视为当前全局开关关闭（现有行为不变）", () => {
    expect(resolveClickCost(CPC, ctx({ isBot: true }))).toBe(2);
  });
});

describe("#135 显式覆写优先级（自定义契约）", () => {
  it("explicitCost 最高优先：压过 auto 参数/静态/bot 排除", () => {
    const basis: ClickCostBasis = { model: "cpm", staticCost: 2000, costAuto: true };
    expect(resolveClickCost(basis, ctx({ paramCost: "0.5", explicitCost: 9 }))).toBe(9);
    expect(resolveClickCost(basis, ctx({ paramCost: "0.5", explicitCost: 0 }))).toBe(0);
    expect(resolveClickCost(CPC, ctx({ isBot: true, skipBotCost: true, explicitCost: 1.25 }))).toBe(1.25);
  });

  it("explicitCost 非法（负/NaN/Infinity）→ 忽略并按显式无效回落主口径", () => {
    for (const bad of [-1, NaN, Infinity]) {
      expect(resolveClickCost(CPC, ctx({ explicitCost: bad }))).toBe(2);
    }
  });
});

describe("#135 唯一点击成本与幂等", () => {
  it("同一 (basis, ctx) → 恒同结果（纯函数幂等、无状态累加）", () => {
    const basis: ClickCostBasis = { model: "cpm", staticCost: 1500, costAuto: false };
    const c = ctx({ isBot: true, skipBotCost: true });
    for (let i = 0; i < 5; i++) expect(resolveClickCost(basis, c)).toBe(0);
    const c2 = { basis: { ...basis, costAuto: true } as ClickCostBasis, ctx: ctx({ paramCost: "0.75" }) };
    for (let i = 0; i < 5; i++) expect(resolveClickCost(c2.basis, c2.ctx)).toBe(0.75);
  });

  it("单次点击只产生一个确定成本（不因重复执行累加）", () => {
    // 语义断言：resolveClickCost 是「绝对设值」而非增量；连续调用结果不变即不重复累加。
    const first = resolveClickCost(CPC, ctx({ explicitCost: 2 }));
    expect(first).toBe(2);
    expect(resolveClickCost(CPC, ctx({ explicitCost: 2 }))).toBe(first);
  });
});

describe("#135 成本回写指纹（审计/幂等键）", () => {
  it("同 scope 同配置 → 同指纹；不同配置/非空方 → 不同指纹", () => {
    const scope = {
      fromISO: "2026-11-01T00:00:00Z",
      untilISO: "2026-11-02T00:00:00Z",
      basis: { model: "cpm", staticCost: 2000, costAuto: false } as ClickCostBasis,
      skipBotCost: true,
      operator: "admin",
      source: "static" as const,
    };
    const a = costWritebackFingerprint(scope);
    const b = costWritebackFingerprint({ ...scope, untilISO: "2026-11-03T00:00:00Z" });
    expect(a).toBe(costWritebackFingerprint(scope));
    expect(a).not.toBe(b);
    // 校验：换 operator 不改变成本口径，只影响审计主体 → 不同指纹（记录谁回写）。
    expect(costWritebackFingerprint({ ...scope, operator: "other" })).not.toBe(a);
  });
});
