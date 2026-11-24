import { describe, expect, it } from "vitest";

import {
  loadMantineColumnState,
  nextStateAfterMove,
  nextVisibleAfterToggle,
} from "./mantine-column-state";

const all = ["id", "name", "clicks", "cost"] as const;

const memory = () => {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
  };
};

describe("loadMantineColumnState", () => {
  it("reads legacy order/widths and keeps an explicit empty visible array empty", () => {
    const storage = memory();
    storage.setItem(
      "k",
      JSON.stringify({ visible: [], order: ["cost", "name", "id"], widths: { clicks: 210, bad: 9 } }),
    );

    expect(loadMantineColumnState(storage, "k", all, ["id", "name"])).toEqual({
      order: ["cost", "name", "id", "clicks"],
      visible: [],
      widths: { clicks: 210 },
    });
  });

  it("reads the legacy array form and falls back to defaults when absent", () => {
    const storage = memory();
    storage.setItem("k", JSON.stringify(["name", "id"]));

    expect(loadMantineColumnState(storage, "k", all, ["id"])).toMatchObject({
      visible: ["name", "id"],
      order: ["name", "id", "clicks", "cost"],
    });
    expect(loadMantineColumnState(memory(), "missing", all, ["id"])).toEqual({
      order: [...all],
      visible: ["id"],
      widths: {},
    });
  });

  it("drops unknown keys from order, visible and widths", () => {
    const storage = memory();
    storage.setItem(
      "k",
      JSON.stringify({ visible: ["id", "gone"], order: ["gone", "cost"], widths: { gone: 120, cost: 90 } }),
    );

    expect(loadMantineColumnState(storage, "k", all, ["id"])).toEqual({
      order: ["cost", "id", "name", "clicks"],
      visible: ["id"],
      widths: { cost: 90 },
    });
  });
});

describe("nextVisibleAfterToggle", () => {
  it("re-adds a hidden column at its full-order position", () => {
    const order = ["id", "name", "clicks", "cost"];
    expect(nextVisibleAfterToggle(order, ["id", "cost"], "clicks", true)).toEqual(["id", "clicks", "cost"]);
    expect(nextVisibleAfterToggle(order, ["id", "clicks"], "clicks", false)).toEqual(["id"]);
  });

  it("appends a column that is absent from the full order", () => {
    expect(nextVisibleAfterToggle(["id"], ["id"], "extra", true)).toEqual(["id", "extra"]);
  });
});

describe("nextStateAfterMove", () => {
  it("moves visible columns while preserving hidden slots in the full order", () => {
    const state = { order: ["id", "name", "clicks", "cost"], visible: ["id", "clicks"], widths: {} };
    expect(nextStateAfterMove(state, "clicks", "id")).toEqual({
      order: ["clicks", "name", "id", "cost"],
      visible: ["clicks", "id"],
      widths: {},
    });
  });

  it("is a no-op when either key is not visible", () => {
    const state = { order: ["id", "name", "clicks"], visible: ["id", "clicks"], widths: { id: 80 } };
    expect(nextStateAfterMove(state, "name", "id")).toEqual(state);
    expect(nextStateAfterMove(state, "id", "id")).toEqual(state);
  });
});