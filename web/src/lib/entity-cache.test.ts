import { afterEach, describe, expect, it } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { readEntityDetail, refreshEntityCache, writeEntityDetail } from "./entity-cache";

const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, gcTime: Infinity } } });
afterEach(() => client.clear());

describe("entity mutation cache contract", () => {
  it("retires an old detail read before marking a mounted snapshot stale", async () => {
    const key = ["entity", "offers", "racing"];
    const original = { id: "racing", name: "Original" };
    client.setQueryData(key, original);
    let finishRead!: (value: typeof original) => void;
    const observer = new QueryObserver(client, {
      queryKey: key,
      queryFn: () => new Promise<typeof original>((resolve) => (finishRead = resolve)),
    });
    const unsubscribe = observer.subscribe(() => {});
    try {
      const oldRead = observer.refetch();
      await refreshEntityCache(client, "offers", ["racing"]);
      finishRead(original);
      await oldRead;
      expect(client.getQueryData(key)).toEqual(original);
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
      expect(client.getQueryState(key)?.fetchStatus).toBe("idle");
    } finally {
      unsubscribe();
    }
  });

  it("#209 evicts identity-keyed editor details so a reopen refetches the refreshed row", async () => {
    // 编辑器详情键带会话身份（["entity",name,id,identity]）：按 id 失效必须前缀匹配（非 exact），
    // 否则 60s 新鲜期内重开会读到改组前的旧值（Group 为空——#209 根因）。
    client.setQueryData(["entities", "offers"], [{ id: "saved" }]); // 先 seed 两个列表缓存（断言其失效状态）
    client.setQueryData(["entities", "campaigns"], [{ id: "c1" }]);
    const withIdentity = ["entity", "offers", "saved", "session-x"];
    const plain = ["entity", "offers", "saved"];
    client.setQueryData(withIdentity, { id: "saved", group_name: null });
    client.setQueryData(plain, { id: "saved", group_name: "old" });
    await refreshEntityCache(client, "offers", ["saved"]);
    // 带身份键的详情被移除（重新挂载会重新拉取），无身份的历史键也被移除。
    expect(client.getQueryData(withIdentity)).toBeUndefined();
    expect(client.getQueryData(plain)).toBeUndefined();
    // 列表前缀同时失效，其他实体不受影响（两列表已 seed，断言不是 undefined）。
    expect(client.getQueryState(["entities", "offers"])?.isInvalidated).toBe(true);
    expect(client.getQueryState(["entities", "campaigns"])?.isInvalidated).toBe(false);
  });

  it("invalidates only the Mantine option catalogs affected by a mutation", async () => {
    const catalogs = [["mantine-sources"], ["mantine-groups"], ["mantine-network-options"]] as const;

    for (const key of catalogs) client.setQueryData(key, []);
    await refreshEntityCache(client, "sources", ["source-1"]);
    expect(client.getQueryState(catalogs[0])?.isInvalidated).toBe(true);
    expect(client.getQueryState(catalogs[1])?.isInvalidated).toBe(false);
    expect(client.getQueryState(catalogs[2])?.isInvalidated).toBe(false);

    for (const key of catalogs) client.setQueryData(key, []);
    await refreshEntityCache(client, "groups", ["group-1"]);
    expect(client.getQueryState(catalogs[0])?.isInvalidated).toBe(false);
    expect(client.getQueryState(catalogs[1])?.isInvalidated).toBe(true);
    expect(client.getQueryState(catalogs[2])?.isInvalidated).toBe(false);

    for (const key of catalogs) client.setQueryData(key, []);
    await refreshEntityCache(client, "networks", ["network-1"]);
    expect(client.getQueryState(catalogs[0])?.isInvalidated).toBe(false);
    expect(client.getQueryState(catalogs[1])?.isInvalidated).toBe(false);
    expect(client.getQueryState(catalogs[2])?.isInvalidated).toBe(true);

    for (const key of catalogs) client.setQueryData(key, []);
    await refreshEntityCache(client);
    for (const key of catalogs) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it("invalidates matching aggregate reports after entity writes", async () => {
    const sources = ["entity-stats", "sources", "sourceId", "today", { state: "active" }];
    const networks = ["entity-stats", "networks", "today"];
    client.setQueryData(sources, []);
    client.setQueryData(networks, []);
    await refreshEntityCache(client, "sources", ["source-1"]);
    expect(client.getQueryState(sources)?.isInvalidated).toBe(true);
    expect(client.getQueryState(networks)?.isInvalidated).toBe(false);
    await refreshEntityCache(client, "offers", ["offer-1"]);
    expect(client.getQueryState(networks)?.isInvalidated).toBe(true);
  });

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

  it("#486 confirmed Flow writes retire both Campaign workbench list variants (count projection)", async () => {
    const mantine = ["entities", "campaigns", "mantine", { flowCounts: true, page: 0 }];
    const legacy = ["entities", "campaigns", 0, 25, "", "", "", "", "", "", "created_at", "desc"];
    const others = ["entities", "offers", "mantine", { flowCounts: true, page: 0 }];
    for (const key of [mantine, legacy, others]) client.setQueryData(key, []);
    // attach/detach/Flow 编辑（flows 写入）完成后：Campaigns 两个变体的列表缓存全部失效。
    await refreshEntityCache(client, "flows", ["f1"]);
    expect(client.getQueryState(mantine)?.isInvalidated).toBe(true);
    expect(client.getQueryState(legacy)?.isInvalidated).toBe(true);
    // 其他实体的工作台列表不受 Flow 写入影响。
    expect(client.getQueryState(others)?.isInvalidated).toBe(false);
    // 不带 ids 的全局失效也覆盖（如 Flow 归档路径）。
    client.clear();
    client.setQueryData(mantine, []);
    await refreshEntityCache(client, "flows");
    expect(client.getQueryState(mantine)?.isInvalidated).toBe(true);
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

  it("requires an offers session identity and never writes an identity-less offers detail", () => {
    const row = { id: "o1", name: "Offer" };
    expect(() => writeEntityDetail(client, "offers", row)).toThrow(/session identity/);
    expect(() => readEntityDetail(client, "offers", "o1")).toThrow(/session identity/);
    writeEntityDetail(client, "offers", row, "session-a");
    expect(client.getQueryData(["entity", "offers", "o1", "session-a"])).toEqual(row);
    expect(client.getQueryData(["entity", "offers", "o1"])).toBeUndefined();
    expect(readEntityDetail(client, "offers", "o1", "session-b")).toBeUndefined();
    expect(readEntityDetail(client, "offers", "o1", "session-a")).toEqual(row);
  });

  it("reads and writes non-offers detail without an identity suffix", () => {
    const row = { id: "s1", name: "Source" };
    writeEntityDetail(client, "sources", row);
    expect(client.getQueryData(["entity", "sources", "s1"])).toEqual(row);
    expect(readEntityDetail(client, "sources", "s1")).toEqual(row);
  });

  it("Campaign refresh invalidates tracking-link-base reads without a direct key literal", async () => {
    // 生产键为 5 元素（CampaignTrackingLink 带 source/domain），按 ["campaign"] 前缀失效覆盖。
    client.setQueryData(["campaign", "c1", "tracking-link-base", "s1", "d1"], { url: "old" });
    await refreshEntityCache(client, "campaigns", ["c1"]);
    expect(client.getQueryState(["campaign", "c1", "tracking-link-base", "s1", "d1"])?.isInvalidated).toBe(true);
  });

  it("Source refresh retires the edited source detail so a reopen refetches", async () => {
    client.setQueryData(["entity", "sources", "s1"], { id: "s1", name: "old" });
    await refreshEntityCache(client, "sources", ["s1"]);
    expect(client.getQueryData(["entity", "sources", "s1"])).toBeUndefined();
  });
});
