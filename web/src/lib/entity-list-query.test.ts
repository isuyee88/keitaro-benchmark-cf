import { describe, expect, it } from "vitest";
import { entityColumnVisible } from "./entity-columns";
import { defaultEntityListQueryParams } from "./entity-list-query";
import { queryKeys } from "./query-keys";

const storage = (value: string | null) => ({
  getItem: () => value,
  setItem: () => {},
});

describe("entity list default query contract", () => {
  it("campaigns default params match the list page defaults and keep session identity", () => {
    expect(defaultEntityListQueryParams("campaigns", { identity: "id-1", flowsColumnVisible: false })).toEqual({
      search: undefined,
      state: undefined,
      group: undefined,
      source: undefined,
      network: undefined,
      landing: undefined,
      clicks: undefined,
      favourite: undefined,
      sort: "created_at",
      order: "desc",
      sinceIso: undefined,
      untilIso: undefined,
      page: 0,
      pageSize: 25,
      flowCounts: false,
      identity: "id-1",
    });
  });

  it("offers use their 250 default page size and omit campaigns-only flowCounts", () => {
    expect(defaultEntityListQueryParams("offers", { identity: "id-1" })).toEqual({
      search: undefined,
      state: undefined,
      group: undefined,
      source: undefined,
      network: undefined,
      landing: undefined,
      clicks: undefined,
      favourite: undefined,
      sort: "created_at",
      order: "desc",
      sinceIso: undefined,
      untilIso: undefined,
      page: 0,
      pageSize: 250,
      identity: "id-1",
    });
  });

  it("reads campaigns flows visibility from the same column storage as the list page", () => {
    expect(entityColumnVisible("campaigns", "flows", storage(null))).toBe(false);
    expect(
      entityColumnVisible(
        "campaigns",
        "flows",
        storage(JSON.stringify({ order: ["name", "flows"], visible: ["name", "flows"], widths: {} })),
      ),
    ).toBe(true);
  });

  it("prefetch default params produce the exact factory key", () => {
    const params = defaultEntityListQueryParams("campaigns", { identity: "id-1", flowsColumnVisible: false });
    expect(queryKeys.entities.list("campaigns", params)).toEqual(["entities", "campaigns", "mantine", params]);
  });
});
