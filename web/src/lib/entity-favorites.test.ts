import { beforeEach, describe, expect, it } from "vitest";
import {
  addEntityFavorites,
  getEntityFavorites,
  getFilterFavorites,
  isEntityFavorite,
  removeFilterFavorite,
  saveFilterFavorite,
  toggleEntityFavorite,
} from "./entity-favorites";

describe("entity-favorites (#1685)", () => {
  beforeEach(() => {
    const map = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => {
          map.set(k, v);
        },
        removeItem: (k: string) => {
          map.delete(k);
        },
      },
    });
  });

  it("toggles, deduplicates, and checks landing/offer favorites independently", () => {
    expect(getEntityFavorites("landings")).toEqual([]);
    toggleEntityFavorite("landings", { id: "12", label: "Hero LP" });
    expect(isEntityFavorite("landings", "12")).toBe(true);
    expect(isEntityFavorite("offers", "12")).toBe(false);

    addEntityFavorites("landings", [
      { id: "12", label: "Duplicate" },
      { id: "15", label: "Quiz LP" },
    ]);
    expect(getEntityFavorites("landings")).toEqual([
      { id: "12", label: "Hero LP" },
      { id: "15", label: "Quiz LP" },
    ]);

    toggleEntityFavorite("landings", { id: "12", label: "Hero LP" });
    expect(getEntityFavorites("landings")).toEqual([{ id: "15", label: "Quiz LP" }]);
  });

  it("saves and removes flow filter favorite presets", () => {
    const saved = saveFilterFavorite("Tier1 Mobile", '{"mode":"AND","rows":[]}');
    expect(saved).toHaveLength(1);
    expect(saved[0].name).toBe("Tier1 Mobile");
    expect(getFilterFavorites()).toHaveLength(1);

    const afterRemove = removeFilterFavorite(saved[0].id);
    expect(afterRemove).toEqual([]);
  });
});
