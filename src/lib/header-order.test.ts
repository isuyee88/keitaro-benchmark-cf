import { describe, expect, it } from "vitest";
import { headerNamesSummary } from "./header-order";

describe("headerNamesSummary", () => {
  it("derives count, sec-fetch, priority and stable order hash", () => {
    const a = headerNamesSummary(["Host", "sec-ch-ua", "sec-fetch-site", "priority", "accept"]);
    expect(a.count).toBe(5);
    expect(a.hasSecFetch).toBe(true);
    expect(a.hasPriorityHeader).toBe(true);
    expect(a.orderHash).toMatch(/^[0-9a-z]{8}$/);
    expect(headerNamesSummary(["Host", "sec-ch-ua", "sec-fetch-site", "priority", "accept"])).toEqual(a);
  });
  it("returns zeroes for unknown shapes", () => {
    expect(headerNamesSummary(undefined)).toEqual({
      count: 0,
      hasSecFetch: false,
      hasPriorityHeader: false,
      orderHash: "",
    });
  });
});
