import { afterEach, describe, expect, it, vi } from "vitest";
import { loadSourceInboundAliases, storedInboundAliases, syncSourceConfig } from "./source-config";

describe("configured Source inbound alias cache", () => {
  afterEach(() => vi.useRealTimers());
  it.each(["cache", "database"])("bounds the total %s read and cannot start late fallback work", async (stage) => {
    vi.useFakeTimers();
    let release!: (value: null) => void;
    const held = new Promise<null>((resolve) => {
      release = resolve;
    });
    const first = vi.fn().mockImplementation(() => held);
    const db = { prepare: vi.fn().mockReturnValue({ bind: () => ({ first }) }) };
    const kv = { get: vi.fn().mockImplementation(() => (stage === "cache" ? held : Promise.resolve(null))) };
    let result: unknown;
    const loading = loadSourceInboundAliases(kv as never, "7", db as never).then((value) => {
      result = value;
    });
    try {
      await vi.advanceTimersByTimeAsync(251);
      expect(result).toEqual({});
    } finally {
      release(null);
      await loading;
    }
    if (stage === "cache") expect(db.prepare).not.toHaveBeenCalled();
  });
  it("keeps inbound maps separate from outbound templates and tolerates missing historical config", () => {
    expect(storedInboundAliases(null)).toEqual({});
    expect(storedInboundAliases("")).toEqual({});
    expect(storedInboundAliases('{"keyword":["kw"]}')).toEqual({ keyword: ["kw"] });
    expect(storedInboundAliases({ external_id: "partner, external" })).toEqual({
      external_id: ["partner", "external"],
    });
    expect(storedInboundAliases("{bad")).toEqual({});
    expect(storedInboundAliases({ unknown: ["x"] })).toEqual({});
    expect(storedInboundAliases({ keyword: ["__proto__"] })).toEqual({});
  });
  it("publishes only a valid entity identity and the inbound map", async () => {
    const put = vi.fn().mockResolvedValue(undefined);
    const kv = { put } as never;
    await syncSourceConfig(undefined, { id: "7" });
    await syncSourceConfig(kv, { id: 7 });
    expect(put).not.toHaveBeenCalled();
    await syncSourceConfig(kv, {
      id: "7",
      inbound_parameters: { keyword: ["kw"] },
      api_config: '[{"name":"secret","value":"never publish"}]',
    });
    expect(JSON.parse(put.mock.calls[0][1])).toEqual({
      sourceId: "7",
      status: "active",
      inboundAliases: { keyword: ["kw"] },
    });
    expect(JSON.stringify(put.mock.calls)).not.toContain("never publish");
    await syncSourceConfig(kv, { id: "7", archived_at: "2026-11-10" });
    expect(JSON.parse(put.mock.calls[1][1]).status).toBe("archived");
  });
  it.each([
    null,
    "{bad",
    "null",
    '{"sourceId":"8","status":"active","inboundAliases":{"keyword":["kw"]}}',
    '{"sourceId":"7","status":"paused","inboundAliases":{"keyword":["kw"]}}',
  ])("never uses an unavailable, inactive or different Source snapshot: %s", async (raw) => {
    const get = vi.fn().mockResolvedValue(raw);
    expect(await loadSourceInboundAliases({ get } as never, "7")).toEqual({});
  });
  it("loads only the Campaign-configured Source key and handles cache failures", async () => {
    const get = vi.fn().mockResolvedValue('{"sourceId":"7","status":"active","inboundAliases":{"keyword":["kw"]}}');
    expect(await loadSourceInboundAliases({ get } as never)).toEqual({});
    expect(get).not.toHaveBeenCalled();
    expect(await loadSourceInboundAliases({ get } as never, "7")).toEqual({ keyword: ["kw"] });
    expect(get).toHaveBeenCalledWith("source:7");
    get.mockRejectedValue(new Error("private cache failure"));
    expect(await loadSourceInboundAliases({ get } as never, "7")).toEqual({});
  });
});
