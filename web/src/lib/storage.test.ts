import { describe, expect, it, vi } from "vitest";
import { readStorageJson, readStorageText, removeStorageKey, writeStorageJson, writeStorageText } from "./storage";

describe("storage unified localStorage helper", () => {
  it("reads/writes JSON safely and falls back on corrupt data or throwing storage", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    });

    expect(writeStorageJson("prefs", { cols: ["a"] })).toBe(true);
    expect(readStorageJson("prefs", { cols: [] })).toEqual({ cols: ["a"] });

    writeStorageText("corrupt", "{invalid");
    expect(readStorageJson("corrupt", { fallback: true })).toEqual({ fallback: true });
    expect(removeStorageKey("corrupt")).toBe(true);
    expect(readStorageText("corrupt")).toBeNull();

    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    });
    expect(readStorageText("prefs")).toBeNull();
    expect(writeStorageText("prefs", "1")).toBe(false);
    expect(removeStorageKey("prefs")).toBe(false);
    vi.unstubAllGlobals();
  });
});
