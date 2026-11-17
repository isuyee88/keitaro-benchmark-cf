// source-traffic-loss.test.ts —— #145 来源 traffic_loss 消费（纯函数 + D1 读取 + 行应用）。
import { describe, expect, it } from "vitest";

import {
  applyTrafficLoss,
  applyTrafficLossToRows,
  clampTrafficLoss,
  loadSourceTrafficLoss,
} from "./source-traffic-loss";

describe("#145 clampTrafficLoss", () => {
  it("超界钳制 [0,100]；非法值按 0", () => {
    expect(clampTrafficLoss(12.5)).toBe(12.5);
    expect(clampTrafficLoss(0)).toBe(0);
    expect(clampTrafficLoss(100)).toBe(100);
    expect(clampTrafficLoss(-5)).toBe(0);
    expect(clampTrafficLoss(150)).toBe(100);
    expect(clampTrafficLoss(NaN)).toBe(0);
    expect(clampTrafficLoss(Infinity)).toBe(0);
  });
});

describe("#145 applyTrafficLoss：traffic_loss 改变来源维度成本（ROI/成本侧）", () => {
  it("loss=0 恒原值；loss>0 按 (100-loss)/100 降低有效成本（舍入 6 位）", () => {
    expect(applyTrafficLoss(100, 0)).toBe(100);
    expect(applyTrafficLoss(100, 12.5)).toBe(87.5);
    expect(applyTrafficLoss(101, 12.5)).toBe(88.375);
    expect(applyTrafficLoss(100, 100)).toBe(0);
    expect(applyTrafficLoss(100, 1)).toBe(99);
  });
});

describe("#145 applyTrafficLossToRows", () => {
  const rows = [
    { sourceId: "A", cost: 100, clicks: 10 },
    { sourceId: "B", cost: 100, clicks: 10 },
    { sourceId: "C", cost: 0, clicks: 5 },
  ];
  it("命中 map 的来源成本被 traffic_loss 剔除，其余原样（含 cost=0 不触碰）", () => {
    const out = applyTrafficLossToRows(rows, { A: 12.5 }, (r) => r.sourceId);
    expect(out[0]).toMatchObject({ sourceId: "A", cost: 87.5 });
    expect(out[1]).toEqual(rows[1]);
    expect(out[2]).toEqual(rows[2]);
  });
  it("空 map / 未定义来源 → 返回原数组", () => {
    expect(applyTrafficLossToRows(rows, {}, (r) => r.sourceId)).toEqual(rows);
    expect(applyTrafficLossToRows(rows, { NOPE: 50 }, (r) => r.sourceId)).toEqual(rows);
  });
});

describe("#145 loadSourceTrafficLoss（D1）", () => {
  it("只返回 traffic_loss>0 的来源，id 序列化为字符串", async () => {
    const out = await loadSourceTrafficLoss({
      prepare: () => ({
        bind: () => ({
          all: async () => ({
            results: [
              { id: "1", traffic_loss: 12.5 },
              { id: "2", traffic_loss: 0 },
              { id: "3", traffic_loss: null },
            ],
          }),
        }),
        all: async () => ({
          results: [
            { id: "1", traffic_loss: 12.5 },
            { id: "2", traffic_loss: 0 },
            { id: "3", traffic_loss: null },
          ],
        }),
      }),
    } as unknown as any);
    expect(out).toEqual({ "1": 12.5 });
  });

  it("空表 → 空 map", async () => {
    const out = await loadSourceTrafficLoss({
      prepare: () => ({
        bind: () => ({ all: async () => ({ results: [] }) }),
        all: async () => ({ results: [] }),
      }),
    } as unknown as any);
    expect(out).toEqual({});
  });
});
