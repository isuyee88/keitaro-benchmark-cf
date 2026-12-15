import { describe, expect, it, vi } from "vitest";
import { CachedReader, type CachedReadState } from "./read-cached";

function makeReader<V>(opts: { ttlMs: number; swrMs?: number }) {
  let now = 0;
  const startingAt = now;
  const reader = new CachedReader<V>({ ...opts, layer: "read-cached", now: () => startingAt + now });
  const advance = (ms: number): void => {
    now += ms;
  };
  return { reader, advance };
}

describe("CachedReader（统一 L0 读 port）", () => {
  it("hit：memo 命中返回旧 loader 值，不再次回源，onSource=memo", async () => {
    const { reader } = makeReader<{ v: number }>({ ttlMs: 100, swrMs: 50 });
    const sources: string[] = [];
    const states: CachedReadState[] = [];
    const loader = vi.fn(async () => ({ v: 1 }));
    const first = await reader.read({
      key: "a",
      loader,
      onSource: (s) => sources.push(s),
      onRead: (s) => states.push(s),
    });
    expect(first).toEqual({ v: 1 });
    const second = await reader.read({
      key: "a",
      loader,
      onSource: (s) => sources.push(s),
      onRead: (s) => states.push(s),
    });
    expect(second).toEqual({ v: 1 });
    expect(loader).toHaveBeenCalledTimes(1);
    expect(sources).toEqual(["memo_miss", "memo"]);
    expect(states).toEqual(["miss", "hit"]);
  });

  it("SWR：过期且窗口内返回旧值 + 后台刷新，状态=memo_swr，刷新后命中新值", async () => {
    const { reader, advance } = makeReader<number>({ ttlMs: 100, swrMs: 50 });
    const loader = vi
      .fn()
      .mockImplementationOnce(async () => 1)
      .mockImplementation(async () => 777);
    const sources: string[] = [];
    expect(await reader.read({ key: "s", loader })).toBe(1);
    advance(120); // 100 < age ≤ 150 → SWR
    expect(await reader.read({ key: "s", loader, onSource: (s) => sources.push(s) })).toBe(1);
    expect(sources).toEqual(["memo_swr"]);
    expect(loader).toHaveBeenCalledTimes(2); // 后台刷新已触发
    await vi.waitFor(async () => expect(await reader.read({ key: "s", loader })).toBe(777));
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("miss 超过 SWR 窗口：不返回旧值，重新单飞回源", async () => {
    const { reader, advance } = makeReader<number>({ ttlMs: 100, swrMs: 50 });
    const loader = vi
      .fn()
      .mockImplementationOnce(async () => 1)
      .mockImplementation(async () => 9);
    expect(await reader.read({ key: "m", loader })).toBe(1);
    advance(160); // > 100+50
    expect(await reader.read({ key: "m", loader })).toBe(9);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("invalidateWhere 定向失效：只删满足谓词的键，其余保留", async () => {
    const { reader } = makeReader<number>({ ttlMs: 1000 });
    const loader = vi.fn(async () => 1);
    await reader.read({ key: "v1:c1", loader });
    await reader.read({ key: "v1:c2", loader });
    await reader.read({ key: "v2:c1", loader });
    expect(loader).toHaveBeenCalledTimes(3);
    reader.invalidateWhere((k) => k.startsWith("v1:") && k.endsWith(":c1"));
    expect(await reader.read({ key: "v1:c1", loader })).toBe(1); // 被定向失效 → 重走 loader
    expect(await reader.read({ key: "v1:c2", loader })).toBe(1); // 未命中谓词 → memo 保留
    expect(await reader.read({ key: "v2:c1", loader })).toBe(1); // 未命中谓词 → memo 保留
    expect(loader).toHaveBeenCalledTimes(4);
  });

  it("set/invalidate 支持写端失效：失效后重走 loader", async () => {
    const { reader } = makeReader<number>({ ttlMs: 1000 });
    const loader = vi.fn(async () => 1);
    await reader.read({ key: "w", loader });
    reader.set("w", 42);
    expect(await reader.read({ key: "w", loader })).toBe(42);
    reader.invalidate("w");
    expect(await reader.read({ key: "w", loader })).toBe(1);
    expect(loader).toHaveBeenCalledTimes(2);
  });
});
