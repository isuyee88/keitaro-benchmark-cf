import { describe, expect, it } from "vitest";
import { decodeLandingProgression } from "./report";
import { metricText, totalsText } from "./entity-metrics";
import type { MetricKey } from "./entity-ui";
import type { ReportRow } from "./report";

describe("#465 landings LP progression frontend contract", () => {
  it("decodes per-landing LP rows and indexes by landingId", () => {
    const decoded = decodeLandingProgression({
      ok: true,
      rows: [
        { landingId: "7", lpViews: 4, lpClicks: 2, lpCtr: 50 },
        { landingId: "8", lpViews: 0, lpClicks: 0, lpCtr: null },
      ],
    });
    expect(decoded).toEqual({
      rows: [
        { landingId: "7", lpViews: 4, lpClicks: 2, lpCtr: 50 },
        { landingId: "8", lpViews: 0, lpClicks: 0, lpCtr: null },
      ],
      unavailable: false,
    });
  });

  it("drops malformed rows without fabricating zeros", () => {
    const decoded = decodeLandingProgression({
      rows: [
        { landingId: "1", lpViews: 2, lpClicks: 1, lpCtr: 50 },
        { landingId: "", lpViews: 2, lpClicks: 1, lpCtr: 50 },
        { landingId: "2", lpViews: "junk", lpClicks: 1, lpCtr: null },
        { landingId: "3", lpViews: -1, lpClicks: 1, lpCtr: null },
        { landingId: "4", lpViews: 2, lpClicks: 1, lpCtr: "bad" },
        "not-a-row",
        null,
      ],
    });
    expect(decoded.rows).toEqual([{ landingId: "1", lpViews: 2, lpClicks: 1, lpCtr: 50 }]);
  });

  it("returns empty for non-row envelopes", () => {
    expect(decodeLandingProgression(null)).toEqual({ rows: [], unavailable: false });
    expect(decodeLandingProgression({})).toEqual({ rows: [], unavailable: false });
    expect(decodeLandingProgression({ rows: "nope" })).toEqual({ rows: [], unavailable: false });
  });
});

describe("#465 landings LP metric formatting", () => {
  const row: ReportRow = {
    name: "7",
    clicks: 1,
    uniques: 1,
    cost: 0,
    sales: 0,
    leads: 0,
    rejected: 0,
    cpc: 0,
    offers: 0,
    conversions: 0,
    revenue: 0,
    payout: 0,
    profit: 0,
    cr: 0,
    epc: 0,
    roi: 0,
    lpViews: 4,
    lpClicks: 2,
    lpCtr: 50,
  };
  it("renders lpClicks as integer and lpCtr as percent", () => {
    expect(metricText("lpClicks", row)).toBe("2");
    expect(metricText("lpViews", row)).toBe("4");
    expect(metricText("lpCtr", row)).toBe("50%");
  });
  it("renders missing lpCtr as missing, not 0", () => {
    expect(metricText("lpCtr", { ...row, lpCtr: undefined })).toBe("—");
    expect(metricText("lpCtr", undefined)).toBe("0");
  });
  it("computes LP CTR total from summed operands, only when LP data present", () => {
    const second: ReportRow = { ...row, name: "8", lpViews: 6, lpClicks: 3, lpCtr: 50 };
    expect(totalsText("lpClicks" as MetricKey, [row, second])).toBe("5");
    expect(totalsText("lpCtr" as MetricKey, [row, second])).toBe("50%");
    // No LP data on any row → totals suppressed (null), not a misleading 0%.
    expect(
      totalsText("lpCtr" as MetricKey, [{ ...row, lpViews: undefined, lpClicks: undefined, lpCtr: undefined }]),
    ).toBe(null);
  });
});
