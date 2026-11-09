import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyProgressionProbeBody } from "./progression-probe-body";

function request(chunks?: Uint8Array[], headers?: HeadersInit) {
  const body =
    chunks === undefined
      ? undefined
      : new ReadableStream<Uint8Array>({
          start(controller) {
            for (const chunk of chunks) controller.enqueue(chunk);
            controller.close();
          },
        });
  return new Request("http://localhost/probe", {
    method: "POST",
    headers,
    ...(body ? { body, duplex: "half" } : {}),
  } as RequestInit);
}

afterEach(() => vi.useRealTimers());

describe("bounded empty progression probe payload", () => {
  it.each([
    ["null", undefined, undefined],
    ["closed stream", [], undefined],
    ["empty chunk then EOF", [new Uint8Array()], undefined],
    ["declared zero", [], { "content-length": "0" }],
    ["chunked empty", [], { "transfer-encoding": "chunked" }],
  ] as const)("accepts only verified zero bytes: %s", async (_name, chunks, headers) => {
    expect(await emptyProgressionProbeBody(request(chunks ? [...chunks] : undefined, headers))).toBe(true);
  });

  it.each([
    ["JSON", [new TextEncoder().encode("{}")], undefined],
    ["whitespace", [new TextEncoder().encode(" ")], undefined],
    ["zero-valued byte", [new Uint8Array([0])], undefined],
    ["misleading length zero", [new Uint8Array([1])], { "content-length": "0" }],
    ["chunked empty then content", [new Uint8Array(), new Uint8Array([1])], { "transfer-encoding": "chunked" }],
  ] as const)("rejects actual nonempty bytes: %s", async (_name, chunks, headers) => {
    expect(await emptyProgressionProbeBody(request([...chunks], headers))).toBe(false);
  });

  it.each(["1", "999999999999999999999", "-1", "invalid", "0, 0"])(
    "rejects positive or invalid Content-Length %s before body access",
    async (value) => {
      const r = request(undefined, { "content-length": value });
      const body = vi.spyOn(r, "body", "get");
      expect(await emptyProgressionProbeBody(r)).toBe(false);
      expect(body).not.toHaveBeenCalled();
    },
  );

  it("fails closed on a read error and releases its reader", async () => {
    const body = new ReadableStream<Uint8Array>({
      pull() {
        throw new Error("private transport error");
      },
    });
    const r = new Request("http://localhost/probe", { method: "POST", body, duplex: "half" } as RequestInit);
    expect(await emptyProgressionProbeBody(r)).toBe(false);
    expect(body.locked).toBe(false);
  });

  it("does not acquire or release a reader owned by another consumer", async () => {
    const r = request([]);
    const reader = r.body!.getReader();
    expect(await emptyProgressionProbeBody(r)).toBe(false);
    expect(r.body!.locked).toBe(true);
    reader.releaseLock();
  });

  it("rejects invalid non-byte chunks", async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue("");
        controller.close();
      },
    });
    const r = new Request("http://localhost/probe", { method: "POST", body, duplex: "half" } as RequestInit);
    expect(await emptyProgressionProbeBody(r)).toBe(false);
  });

  it("rejects a never-ending read within one second without awaiting cancellation", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn(() => new Promise<void>(() => {}));
    const body = new ReadableStream<Uint8Array>({ pull() {}, cancel });
    const r = new Request("http://localhost/probe", { method: "POST", body, duplex: "half" } as RequestInit);
    const checked = emptyProgressionProbeBody(r);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await checked).toBe(false);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("bounds endless empty chunks and does not accept a stream without EOF", async () => {
    const cancel = vi.fn();
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array());
      },
      cancel,
    });
    const r = new Request("http://localhost/probe", { method: "POST", body, duplex: "half" } as RequestInit);
    expect(await emptyProgressionProbeBody(r)).toBe(false);
    expect(pulls).toBeLessThanOrEqual(9); // At most eight reads plus stream prefetch.
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });
});
