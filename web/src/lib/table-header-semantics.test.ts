import { describe, expect, it } from "vitest";

import {
  applyHeaderSemantics,
  applyTableHeaderSemantics,
  ariaSortFor,
  headerColumnKey,
  type HeaderAttributeTarget,
  type HeaderLookupTarget,
} from "./table-header-semantics";

function fakeHeader() {
  const attributes = new Map<string, string>();
  const target: HeaderAttributeTarget = {
    setAttribute: (name, value) => void attributes.set(name, value),
    removeAttribute: (name) => void attributes.delete(name),
  };
  return { target, attributes };
}

describe("table header sort semantics", () => {
  it("maps the active sort column to ascending/descending and other sortable columns to none", () => {
    expect(ariaSortFor({ key: "ts", sortable: true }, { key: "ts", dir: "asc" })).toBe("ascending");
    expect(ariaSortFor({ key: "ts", sortable: true }, { key: "ts", dir: "desc" })).toBe("descending");
    expect(ariaSortFor({ key: "ts", sortable: true }, { key: "country", dir: "asc" })).toBe("none");
    expect(ariaSortFor({ key: "ts", sortable: true }, null)).toBe("none");
    expect(ariaSortFor({ key: "ip", sortable: false }, { key: "ip", dir: "asc" })).toBeNull();
    expect(ariaSortFor({ key: "ip" }, null)).toBeNull();
  });

  it("writes scope=col on every header and only sortable headers get aria-sort", () => {
    const sorted = fakeHeader();
    applyHeaderSemantics(sorted.target, { key: "ts", sortable: true }, { key: "ts", dir: "desc" });
    expect(Object.fromEntries(sorted.attributes)).toEqual({ scope: "col", "aria-sort": "descending" });

    const unsorted = fakeHeader();
    applyHeaderSemantics(unsorted.target, { key: "ts", sortable: true }, { key: "country", dir: "asc" });
    expect(Object.fromEntries(unsorted.attributes)).toEqual({ scope: "col", "aria-sort": "none" });

    const plain = fakeHeader();
    applyHeaderSemantics(plain.target, { key: "ip", sortable: false }, { key: "ts", dir: "asc" });
    expect(Object.fromEntries(plain.attributes)).toEqual({ scope: "col" });
  });

  it("removes a stale aria-sort when a column stops being sortable", () => {
    const header = fakeHeader();
    header.attributes.set("aria-sort", "ascending");
    applyHeaderSemantics(header.target, { key: "ip", sortable: false }, { key: "ip", dir: "asc" });
    expect(Object.fromEntries(header.attributes)).toEqual({ scope: "col" });
  });
});

function lookupHeader(own: Record<string, string>, nested?: Record<string, string>) {
  const attributes = new Map(Object.entries(own));
  const nestedAttributes = new Map(Object.entries(nested ?? {}));
  const target: HeaderLookupTarget = {
    setAttribute: (name, value) => void attributes.set(name, value),
    removeAttribute: (name) => void attributes.delete(name),
    getAttribute: (name) => attributes.get(name) ?? null,
    querySelector: (selector) =>
      selector === "[data-col-key]" && nested !== undefined
        ? { getAttribute: (name) => nestedAttributes.get(name) ?? null }
        : null,
  };
  return { target, attributes };
}

describe("table-level header semantics", () => {
  it("resolves a nested data-col-key first and falls back to the header data-accessor", () => {
    const nested = lookupHeader({ "data-accessor": "name" }, { "data-col-key": "clicks" });
    expect(headerColumnKey(nested.target)).toBe("clicks");
    const accessor = lookupHeader({ "data-accessor": "id" });
    expect(headerColumnKey(accessor.target)).toBe("id");
    const selection = lookupHeader({});
    expect(headerColumnKey(selection.target)).toBeNull();
  });

  it("applies scope=col to every th, aria-sort only to sortable columns and clears stale attributes", () => {
    const clicks = lookupHeader({ "data-accessor": "clicks" });
    const name = lookupHeader({}, { "data-col-key": "name" });
    const actions = lookupHeader({ "data-accessor": "__actions", "aria-sort": "ascending" });
    const selection = lookupHeader({ "aria-sort": "descending" });
    const table = { querySelectorAll: () => [clicks.target, name.target, actions.target, selection.target] };

    applyTableHeaderSemantics(
      table,
      [
        { key: "clicks", sortable: true },
        { key: "name", sortable: true },
        { key: "__actions", sortable: false },
      ],
      { key: "clicks", dir: "desc" },
    );

    expect(clicks.attributes.get("scope")).toBe("col");
    expect(clicks.attributes.get("aria-sort")).toBe("descending");
    expect(name.attributes.get("scope")).toBe("col");
    expect(name.attributes.get("aria-sort")).toBe("none");
    expect(actions.attributes.get("scope")).toBe("col");
    expect(actions.attributes.has("aria-sort")).toBe(false);
    expect(selection.attributes.get("scope")).toBe("col");
    expect(selection.attributes.has("aria-sort")).toBe(false);
  });

  it("does not throw when the table ref has not mounted yet", () => {
    expect(() =>
      applyTableHeaderSemantics(null, [{ key: "clicks", sortable: true }], { key: "clicks", dir: "asc" }),
    ).not.toThrow();
  });
});
