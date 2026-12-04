// groups-occupancy.test.ts —— #552：Group 占用展示与批量下拉标注辅助的单元测试。
import { describe, expect, it } from "vitest";
import {
  groupOccupancyDetail,
  groupOptionLabel,
  occupancyTotal,
  occupiedEntities,
  type GroupOccupancy,
} from "./groups-occupancy";

const occupied: GroupOccupancy = {
  total: 3,
  byEntity: { campaigns: 2, offers: 1, landings: 0, domains: 0, sources: 0, networks: 0 },
};

describe("#552 groups-occupancy helpers", () => {
  it("occupiedEntities returns only non-zero refs in canonical order", () => {
    expect(occupiedEntities(occupied)).toEqual([
      { entity: "campaigns", count: 2 },
      { entity: "offers", count: 1 },
    ]);
  });

  it("treats empty / missing occupancy as empty entities and zero total", () => {
    expect(occupiedEntities(null)).toEqual([]);
    expect(occupiedEntities(undefined)).toEqual([]);
    expect(occupiedEntities({ total: 0, byEntity: { campaigns: 0 } })).toEqual([]);
    expect(occupancyTotal(null)).toBe(0);
    expect(occupancyTotal(undefined)).toBe(0);
  });

  it("falls back to total=0 when total is absent or malformed", () => {
    expect(occupancyTotal({})).toBe(0);
    expect(occupancyTotal({ total: Number.NaN })).toBe(0);
  });

  it("keeps unknown entity keys when they carry positive counts", () => {
    expect(occupiedEntities({ byEntity: { fl_unknown: 4 } })).toEqual([{ entity: "fl_unknown", count: 4 }]);
  });

  it("groupOccupancyDetail builds a per-type string and applies the label fn", () => {
    expect(groupOccupancyDetail(occupied)).toBe("2 campaigns, 1 offers");
    expect(groupOccupancyDetail(occupied, (entity) => entity.toUpperCase())).toBe("2 CAMPAIGNS, 1 OFFERS");
    expect(groupOccupancyDetail(null)).toBe("");
  });

  it("groupOptionLabel annotates only when the group is in use", () => {
    expect(groupOptionLabel("Group A", occupied)).toBe("Group A (2 campaigns, 1 offers)");
    expect(groupOptionLabel("Group B", { total: 0, byEntity: {} })).toBe("Group B");
    expect(groupOptionLabel("Group C", null)).toBe("Group C");
  });
});
