import { afterEach, describe, expect, it } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { refreshEntityCache } from "./entity-cache";

const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, gcTime: Infinity } } });
afterEach(() => client.clear());

describe("entity mutation cache contract", () => {
  it("keeps mounted detail data stale without requesting an archived record", async () => {
    const key = ["entity", "offers", "mounted"];
    const detail = { id: "mounted", name: "Offer" };
    client.setQueryData(key, detail);
    let requests = 0;
    const observer = new QueryObserver(client, {
      queryKey: key,
      queryFn: async () => {
        requests += 1;
        throw new Error("archived");
      },
    });
    const unsubscribe = observer.subscribe(() => {});
    try {
      await refreshEntityCache(client, "offers", ["mounted"]);
      expect(client.getQueryData(key)).toEqual(detail);
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
      expect(requests).toBe(0);
    } finally {
      unsubscribe();
    }
  });

  it("evicts only successful details and refreshes lists, catalogs and archive counts", async () => {
    const keys = [
      ["entity", "offers", "saved"],
      ["entity", "offers", "failed"],
      ["entity", "sources", "saved"],
      ["entities", "offers"],
      ["entities", "offers", "page", 1],
      ["entities", "sources"],
      ["archive", "campaigns"],
      ["archive", "offers"],
    ];
    for (const key of keys) client.setQueryData(key, { value: "old" });
    await refreshEntityCache(client, "offers", ["saved"]);
    expect(client.getQueryState(keys[0])).toBeUndefined();
    for (const key of [keys[1], keys[2], keys[5]]) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    for (const key of [keys[3], keys[4], keys[6], keys[7]]) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it("refreshes the Campaign chooser and every scoped Flow list", async () => {
    client.setQueryData(["dash", "campaigns"], []);
    client.setQueryData(["entities", "flows", "campaign", "c1"], []);
    client.setQueryData(["entities", "flows", "campaign", "c2"], []);
    await refreshEntityCache(client, "campaigns", ["c1"]);
    expect(client.getQueryState(["dash", "campaigns"])?.isInvalidated).toBe(true);
    await refreshEntityCache(client, "flows", ["f1"]);
    for (const id of ["c1", "c2"]) {
      expect(client.getQueryState(["entities", "flows", "campaign", id])?.isInvalidated).toBe(true);
    }
  });

  it("discards cascading Group references and all details after purge-all", async () => {
    for (const name of ["campaigns", "offers", "groups"]) {
      client.setQueryData(["entity", name, "1"], {});
      client.setQueryData(["entities", name], []);
    }
    await refreshEntityCache(client, "groups", ["1"]);
    expect(client.getQueriesData({ queryKey: ["entity"] })).toEqual([]);
    expect(client.getQueryState(["entities", "offers"])?.isInvalidated).toBe(true);
    client.setQueryData(["entity", "offers", "2"], {});
    await refreshEntityCache(client);
    expect(client.getQueriesData({ queryKey: ["entity"] })).toEqual([]);
  });
});
