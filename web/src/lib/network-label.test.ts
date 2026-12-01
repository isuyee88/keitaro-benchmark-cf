import { describe, expect, it } from "vitest";

import { networkCellText } from "./network-label";

const names = new Map([
  ["3", "Clickbank"],
  ["4", "MaxBounty"],
]);

describe("networkCellText (#678)", () => {
  it("shows the network name for a known id (cell and CSV share this text)", () => {
    expect(networkCellText("3", names, true)).toBe("Clickbank");
    expect(networkCellText(3, names, true)).toBe("Clickbank");
  });

  it("falls back to the id with an archived hint once the catalog has loaded", () => {
    expect(networkCellText("99", names, true)).toBe("99 (archived)");
  });

  it("shows the bare id while the catalog is still loading or failed", () => {
    expect(networkCellText("99", new Map(), false)).toBe("99");
  });

  it("renders a dash for an Offer without a network", () => {
    expect(networkCellText(null, names, true)).toBe("—");
    expect(networkCellText(undefined, names, true)).toBe("—");
    expect(networkCellText("", names, true)).toBe("—");
  });
});
