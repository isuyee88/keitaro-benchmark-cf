import { describe, expect, it } from "vitest";

import { applyHeaderSemantics, ariaSortFor, type HeaderAttributeTarget } from "./table-header-semantics";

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
