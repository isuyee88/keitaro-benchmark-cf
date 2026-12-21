import { describe, expect, it, vi } from "vitest";
import type { Env } from "./types";

const dispatchSpy = vi.fn(async () => {});

vi.mock("./lib/queue-dispatch", () => ({
  dispatchQueueBatch: dispatchSpy,
}));

vi.mock("./app", () => ({
  app: { fetch: vi.fn() },
}));

vi.mock("./cron", () => ({
  scheduled: vi.fn(),
}));

describe("src/index-admin (Worker B entry)", () => {
  it("delegates queue batches to dispatchQueueBatch", async () => {
    const { default: workerAdmin } = await import("./index-admin");
    const batch = { queue: "keitaro-postback-ingest", messages: [] } as unknown as MessageBatch<unknown>;
    const env = {} as Env;
    await workerAdmin.queue(batch, env);
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    expect(dispatchSpy).toHaveBeenCalledWith(batch, env);
  });
});
