// rum-grade.test.ts —— #1547：Monitoring 达标率按真实数据分级，不再恒绿。
import { describe, expect, it } from "vitest";

import { gradeRumGoodRatio, rumGradeClass, rumGradeLabel } from "./rum-grade";

describe("gradeRumGoodRatio", () => {
  it("grades real ratios instead of always reporting positive", () => {
    expect(gradeRumGoodRatio(0.96)).toBe("ok");
    expect(gradeRumGoodRatio(0.9)).toBe("ok");
    expect(gradeRumGoodRatio(0.89)).toBe("warn");
    expect(gradeRumGoodRatio(0.75)).toBe("warn");
    expect(gradeRumGoodRatio(0.74)).toBe("bad");
    expect(gradeRumGoodRatio(0)).toBe("bad");
  });

  it("treats missing data as unknown, not green", () => {
    expect(gradeRumGoodRatio(null)).toBe("unknown");
    expect(gradeRumGoodRatio(Number.NaN)).toBe("unknown");
    expect(rumGradeLabel("unknown")).not.toContain("target");
  });

  it("gives bad and warn ratios their own non-positive styling", () => {
    expect(rumGradeClass("ok")).toContain("--tc-pos");
    expect(rumGradeClass("warn")).toContain("--tc-warning-text");
    expect(rumGradeClass("bad")).toContain("--tc-neg");
    expect(rumGradeLabel("bad")).toContain("Below");
  });
});
