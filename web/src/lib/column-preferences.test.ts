import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadColumnPreferences, saveColumnPreferences, type ColumnPreferenceOptions } from "./column-preferences";

const options: ColumnPreferenceOptions = {
  storageKey: "test.columns",
  defaultColumns: ["clicks", "conversions"],
  availableColumns: ["clicks", "conversions", "payout", "bots"],
};
let values: Map<string, string>;

beforeEach(() => {
  values = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("column preferences", () => {
  it("returns independent defaults for a new page", () => {
    const loaded = loadColumnPreferences(options);
    expect(loaded).toEqual(options.defaultColumns);
    expect(loaded).not.toBe(options.defaultColumns);
    expect(values.size).toBe(0);
  });

  it("persists optional columns in selection order without duplicates or unknown keys", () => {
    const selected = ["payout", "clicks", "payout", "removed"];
    expect(saveColumnPreferences(options, selected)).toEqual(["payout", "clicks"]);
    expect(loadColumnPreferences(options)).toEqual(["payout", "clicks"]);
    expect(selected).toEqual(["payout", "clicks", "payout", "removed"]);
  });

  it("retains an intentional empty selection across reloads", () => {
    saveColumnPreferences(options, []);
    expect(loadColumnPreferences(options)).toEqual([]);
  });

  it.each(["{bad json", "null", "{}", '"clicks"', '[null, false, {}, "obsolete"]'])(
    "falls back to defaults for invalid saved content %s",
    (content) => {
      values.set(options.storageKey, content);
      expect(loadColumnPreferences(options)).toEqual(options.defaultColumns);
    },
  );

  it("filters invalid members while preserving valid saved choices", () => {
    values.set(options.storageKey, '["bots",null,13,"removed","bots","payout"]');
    expect(loadColumnPreferences(options)).toEqual(["bots", "payout"]);
  });

  it("preserves custom-only choices while the remote catalog has not loaded", () => {
    const dynamicOptions = {
      ...options,
      allowAdditionalKey: (key: string) => key.startsWith("custom:") && key.length > "custom:".length,
    };
    values.set(options.storageKey, '["custom:metric-42","custom:","unknown","custom:metric-42"]');
    expect(loadColumnPreferences(dynamicOptions)).toEqual(["custom:metric-42"]);
    expect(saveColumnPreferences(dynamicOptions, ["custom:metric-42", "bots"])).toEqual(["custom:metric-42", "bots"]);
    expect(
      loadColumnPreferences({ ...dynamicOptions, availableColumns: [...options.availableColumns, "custom:metric-42"] }),
    ).toEqual(["custom:metric-42", "bots"]);
  });

  it("isolates selections between page storage keys", () => {
    saveColumnPreferences(options, ["bots"]);
    expect(loadColumnPreferences({ ...options, storageKey: "other.columns" })).toEqual(options.defaultColumns);
  });

  it("continues with usable choices when storage is unavailable or full", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("Access denied");
      },
      setItem: () => {
        throw new Error("Quota exceeded");
      },
    });
    expect(loadColumnPreferences(options)).toEqual(options.defaultColumns);
    expect(saveColumnPreferences(options, ["payout"])).toEqual(["payout"]);
  });

  it("supports non-browser rendering without localStorage", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(loadColumnPreferences(options)).toEqual(options.defaultColumns);
    expect(saveColumnPreferences(options, ["bots"])).toEqual(["bots"]);
  });
});
