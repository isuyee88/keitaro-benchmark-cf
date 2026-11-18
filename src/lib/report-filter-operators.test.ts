import { describe, expect, it } from "vitest";
import { groupedDimensionQuery } from "./report";

describe("#170 report filter operators", () => {
  it("keeps plain values as equality and flows to bound params", () => {
    const q = groupedDimensionQuery(["country"], "2026-11-01T00:00:00Z", { country: "US" });
    expect(q.sql).toContain(" = $f_country");
    expect(q.params.f_country).toBe("US");
  });

  it("supports not-equals", () => {
    const q = groupedDimensionQuery(["country"], "2026-11-01T00:00:00Z", { country: "neq:US" });
    expect(q.sql).toContain(" != $f_country");
    expect(q.params.f_country).toBe("US");
  });

  it("supports IN lists with per-item bindings", () => {
    const q = groupedDimensionQuery(["country"], "2026-11-01T00:00:00Z", { country: "in:US,CA,DE" });
    expect(q.sql).toMatch(/IN \(\$f_country_0,\$f_country_1,\$f_country_2\)/);
    expect(q.params.f_country_0).toBe("US");
    expect(q.params.f_country_2).toBe("DE");
  });

  it("supports NOT IN and fails closed on an empty set", () => {
    const q = groupedDimensionQuery(["country"], "2026-11-01T00:00:00Z", { country: "not_in:US,CA" });
    expect(q.sql).toMatch(/NOT IN \(\$f_country_0,\$f_country_1\)/);
    const empty = groupedDimensionQuery(["country"], "2026-11-01T00:00:00Z", { country: "in:" });
    expect(empty.sql).toContain("0 = 1");
  });

  it("ignores unknown operator prefixes by treating them as literal equality", () => {
    const q = groupedDimensionQuery(["country"], "2026-11-01T00:00:00Z", { country: "contains:US" });
    expect(q.sql).toContain(" = $f_country");
    expect(q.params.f_country).toBe("contains:US");
  });
});
