// entity-ui.test.ts —— #1539 导出可信度：指标源未成功时不得开始 CSV 导出。
// 纯函数注入式测试（不触达 DOM / React Query），组件只负责按结论 await 对应查询。
import { describe, expect, it } from "vitest";

import { entityExportMetricGap } from "./entity-ui";

describe("#1539 entity export metric readiness", () => {
  it("needs no metric source when no metric column is visible", () => {
    expect(
      entityExportMetricGap({
        metricColumnsVisible: false,
        stats: { isSuccess: false },
        landingProgression: { isSuccess: false },
      }),
    ).toBeNull();
  });

  it("blocks on the dimension/network stats query while it has not succeeded", () => {
    expect(entityExportMetricGap({ metricColumnsVisible: true, stats: { isSuccess: false } })).toBe("stats");
  });

  it("is satisfied once stats succeeded", () => {
    expect(entityExportMetricGap({ metricColumnsVisible: true, stats: { isSuccess: true } })).toBeNull();
  });

  it("blocks on landing progression only when LP metric columns are visible", () => {
    expect(
      entityExportMetricGap({
        metricColumnsVisible: true,
        lpMetricColumnsVisible: true,
        stats: { isSuccess: true },
        landingProgression: { isSuccess: false },
      }),
    ).toBe("landing-progression");
    expect(
      entityExportMetricGap({
        metricColumnsVisible: true,
        lpMetricColumnsVisible: false,
        stats: { isSuccess: true },
        landingProgression: { isSuccess: false },
      }),
    ).toBeNull();
  });

  it("prefers stats over landing progression when both are missing", () => {
    expect(
      entityExportMetricGap({
        metricColumnsVisible: true,
        lpMetricColumnsVisible: true,
        stats: { isSuccess: false },
        landingProgression: { isSuccess: false },
      }),
    ).toBe("stats");
  });
});
