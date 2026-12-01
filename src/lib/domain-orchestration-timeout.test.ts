// #679：域名编排 4 处 Cloudflare API 出站 fetch 必须带超时，超时返回可区分错误，不得悬挂。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createCloudflareClient } from "./domain-orchestration";

const ENV = { CF_API_TOKEN: "tok", CF_ACCOUNT_ID: "acct", CF_WORKER_NAME: "keitaro-benchmark-cf" } as never;

type Call = { url: string; method: string; signal?: AbortSignal };

/** 未被 respond 接管的请求永不返回，除非调用方传入的 signal 触发 abort。 */
function hangingFetch(respond?: (url: string, method: string) => Response | null): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, opts: { method?: string; signal?: AbortSignal }) => {
      const method = opts?.method ?? "GET";
      calls.push({ url: String(url), method, signal: opts?.signal });
      const ready = respond?.(String(url), method);
      if (ready) return Promise.resolve(ready);
      return new Promise<Response>((_resolve, reject) => {
        opts?.signal?.addEventListener("abort", () => reject(opts.signal?.reason));
      });
    }),
  );
  return calls;
}

const zonesOk = () => Response.json({ success: true, result: [{ id: "z1", name: "example.com" }] });
const listWithDomain = () =>
  Response.json({
    success: true,
    result: [{ id: "dom-7", hostname: "qa.example.com", service: "keitaro-benchmark-cf" }],
  });

let timeoutSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  // 超时立即触发，避免真实等待 8s。
  timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
    const controller = new AbortController();
    queueMicrotask(() => controller.abort(new DOMException("The operation timed out", "TimeoutError")));
    return controller.signal;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("#679 Cloudflare 编排出站调用超时", () => {
  it("GET /zones 超时 → ensureAttached 返回超时错误，且请求带 signal", async () => {
    const calls = hangingFetch();
    const out = await createCloudflareClient(ENV).ensureAttached("qa.example.com");
    expect(out.ok).toBe(false);
    expect(out.ok ? "" : out.error).toMatch(/timeout after 8000ms/);
    expect(calls[0].url).toContain("/zones");
    expect(calls[0].signal).toBeInstanceOf(AbortSignal);
    expect(timeoutSpy).toHaveBeenCalledWith(8000);
  });

  it("PUT /workers/domains 超时 → 错误提示远端状态未知，不自动重试写入", async () => {
    const calls = hangingFetch((url) => (url.includes("/zones") ? zonesOk() : null));
    const out = await createCloudflareClient(ENV).ensureAttached("qa.example.com");
    expect(out.ok).toBe(false);
    expect(out.ok ? "" : out.error).toMatch(/timeout after 8000ms \(result unknown; verify remote state\)/);
    const puts = calls.filter((c) => c.method === "PUT");
    expect(puts).toHaveLength(1);
    expect(puts[0].signal).toBeInstanceOf(AbortSignal);
  });

  it("GET /workers/domains 列表超时 → ensureDetached 返回超时错误，不发 DELETE", async () => {
    const calls = hangingFetch();
    const out = await createCloudflareClient(ENV).ensureDetached("qa.example.com");
    expect(out.ok).toBe(false);
    expect(out.ok ? "" : out.error).toMatch(/timeout after 8000ms/);
    expect(calls[0].signal).toBeInstanceOf(AbortSignal);
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
  });

  it("DELETE /workers/domains 超时 → 错误提示远端状态未知，只发一次 DELETE", async () => {
    const calls = hangingFetch((_url, method) => (method === "GET" ? listWithDomain() : null));
    const out = await createCloudflareClient(ENV).ensureDetached("qa.example.com");
    expect(out.ok).toBe(false);
    expect(out.ok ? "" : out.error).toMatch(/timeout after 8000ms \(result unknown; verify remote state\)/);
    const deletes = calls.filter((c) => c.method === "DELETE");
    expect(deletes).toHaveLength(1);
    expect(deletes[0].signal).toBeInstanceOf(AbortSignal);
  });
});
