import { describe, expect, it } from "vitest";
import { buildSparklineGeometry } from "./sparkline";

describe("buildSparklineGeometry", () => {
  it("returns null when fewer than 2 finite points are provided", () => {
    expect(buildSparklineGeometry([])).toBeNull();
    expect(buildSparklineGeometry([42])).toBeNull();
    expect(buildSparklineGeometry([Number.NaN, Number.POSITIVE_INFINITY, 10])).toBeNull();
  });

  it("renders a flat midline for constant non-empty series", () => {
    const geo = buildSparklineGeometry([5, 5, 5], 80, 20, 2);
    expect(geo).not.toBeNull();
    expect(geo!.lastX).toBe(80);
    expect(geo!.lastY).toBe(10);
    expect(geo!.polyline).toBe("0,10 40,10 80,10");
  });

  it("maps min to bottom and max to top within padding", () => {
    const geo = buildSparklineGeometry([0, 50, 100], 80, 20, 2);
    expect(geo).not.toBeNull();
    expect(geo!.polyline).toBe("0,18 40,10 80,2");
    expect(geo!.lastX).toBe(80);
    expect(geo!.lastY).toBe(2);
    expect(geo!.areaPath).toContain("M 0 18 L 0 18 L 40 10 L 80 2 L 80 18 Z");
  });

  it("normalizes negative values (profit/ROI) cleanly without clipping", () => {
    const geo = buildSparklineGeometry([-50, -10, 20], 80, 20, 2);
    expect(geo).not.toBeNull();
    expect(geo!.polyline.startsWith("0,18 ")).toBe(true);
    expect(geo!.lastX).toBe(80);
    expect(geo!.lastY).toBe(2);
  });

  it("downsamples long series to <= 48 buckets while preserving endpoints", () => {
    const longSeries = Array.from({ length: 240 }, (_, i) => i);
    const geo = buildSparklineGeometry(longSeries, 88, 20, 2);
    expect(geo).not.toBeNull();
    expect(geo!.pointCount).toBe(48);
    expect(geo!.lastX).toBe(88);
    expect(geo!.lastY).toBe(2);
  });
});
