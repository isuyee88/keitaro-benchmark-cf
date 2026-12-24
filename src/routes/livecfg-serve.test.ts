import { beforeEach, describe, expect, it, vi } from "vitest";

import { app } from "../app";
import { liveConfigServeToken } from "./livecfg-serve";
import type { Env } from "../types";

// mock 掉外部依赖：只测端点自身（token 校验 + 返回 JSON + 缓存头）。
vi.mock("../lib/live-config-cache", () => ({
  readLiveClickConfigCached: vi.fn(),
  readLiveClickConfigSnapshot: vi.fn(),
}));
import { readLiveClickConfigCached, readLiveClickConfigSnapshot } from "../lib/live-config-cache";

const SECRET = "test-livecfg-secret-0123456789";

beforeEach(() => {
  vi.mocked(readLiveClickConfigCached).mockReset();
  vi.mocked(readLiveClickConfigSnapshot).mockReset();
});

function env(): Env {
  return { CLICK_TOKEN_SECRET: SECRET } as unknown as Env;
}

describe("livecfg-serve CDN 投递端点", () => {
  it("派生 token 对同一 campaign 确定且随 campaign 变化", async () => {
    const a1 = await liveConfigServeToken(SECRET, "143");
    const a2 = await liveConfigServeToken(SECRET, "143");
    const b = await liveConfigServeToken(SECRET, "146");
    expect(a1).toBe(a2);
    expect(a1).not.toBe(b);
    expect(a1).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("无 token / 错误 token → 403，且不触达缓存读取", async () => {
    const res = await app.request("https://tracker.test/__livecfg/serve/143", {}, env());
    expect(res.status).toBe(403);
    expect(readLiveClickConfigCached).not.toHaveBeenCalled();

    const valid = await liveConfigServeToken(SECRET, "143");
    const tampered = `${valid.slice(0, -1)}${valid.endsWith("A") ? "B" : "A"}`;
    const resTampered = await app.request(`https://tracker.test/__livecfg/serve/143?t=${tampered}`, {}, env());
    expect(resTampered.status).toBe(403);
    expect(readLiveClickConfigCached).not.toHaveBeenCalled();
  });

  it("合法 token 返回 JSON 与长 TTL 缓存头（供 CDN Cache Everything）", async () => {
    vi.mocked(readLiveClickConfigCached).mockResolvedValue({ flows: [], campaignConfig: null } as never);
    const t = await liveConfigServeToken(SECRET, "143");
    const res = await app.request(`https://tracker.test/__livecfg/serve/143?t=${t}`, {}, env());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("s-maxage=86400");
    expect(await res.json()).toEqual({ flows: [], campaignConfig: null });
  });

  it("合法 token + format=snapshot 返回带 version/token 的快照信封", async () => {
    vi.mocked(readLiveClickConfigSnapshot).mockResolvedValue({
      version: "v1",
      token: "ep1",
      config: { flows: [], campaignConfig: null },
    } as never);
    const t = await liveConfigServeToken(SECRET, "143");
    const res = await app.request(`https://tracker.test/__livecfg/serve/143?t=${t}&format=snapshot`, {}, env());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("s-maxage=86400");
    expect(res.headers.get("x-livecfg-format")).toBe("snapshot");
    expect(await res.json()).toEqual({ version: "v1", token: "ep1", config: { flows: [], campaignConfig: null } });
  });

  it("非法 campaignId → 400", async () => {
    const res = await app.request("https://tracker.test/__livecfg/serve/%2e%2e%2fetc%2fpasswd", {}, env());
    expect(res.status).toBe(400);
  });
});
