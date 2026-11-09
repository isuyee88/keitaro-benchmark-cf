import { describe, expect, it } from "vitest";
import { normalizeReportRow } from "./report";
import { ENTITY_UI } from "./entity-ui";

describe("#140 object metric presentation contract", () => {
  it("preserves explicit sale, lead, rejected and CPC values", () => {
    expect(
      normalizeReportRow(
        { sourceId: "s1", conversions: 7, sales: "2", leads: "3", rejected: "4", cpc: "0.25" },
        "sourceId",
      ),
    ).toMatchObject({ conversions: 7, sales: 2, leads: 3, rejected: 4, cpc: 0.25 });
  });
  it("binds real type counters and confirmed ratios on sources and networks", () => {
    for (const name of ["sources", "networks"] as const) {
      const columns = ENTITY_UI[name].columns;
      for (const key of ["sales", "leads", "rejected", "roi", "epc", "cpc"])
        expect(columns.find((c) => c.key === key)?.metric).toBe(key);
      expect(columns.find((c) => c.key === "roi")?.label).toBe("ROI (confirmed)");
      expect(columns.find((c) => c.key === "epc")?.label).toBe("EPC (confirmed)");
    }
    expect(ENTITY_UI.networks.columns.find((c) => c.key === "offers")?.metric).toBe("offers");
  });
});
