import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Env } from "../types";
import { createCtaRouter } from "./cta";

describe("POST /cta/beacon", () => {
  it("validates payload and writes beacon telemetry to CLICK_AE via waitUntil", async () => {
    const writeDataPoint = vi.fn();
    const waitUntil = vi.fn((p: Promise<unknown>) => {
      void p;
    });
    const app = new Hono<{ Bindings: Env }>().route("/cta", createCtaRouter());
    const env = {
      CLICK_AE: { writeDataPoint } as unknown as AnalyticsEngineDataset,
    } as Env;

    const req = new Request("https://trk.example/cta/beacon", {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      body: JSON.stringify({
        click_id: "clk-beacon-1",
        offer_id: "42",
        campaign_id: "7",
        landing_id: "19",
        ts: 1700000000000,
      }),
    });

    const res = await app.fetch(req, env, {
      waitUntil,
      passThroughOnException: () => {},
    } as unknown as ExecutionContext);

    expect(res.status).toBe(204);
    expect(res.headers.get("X-Beacon-Accepted")).toBe("1");
    expect(waitUntil).toHaveBeenCalledOnce();
    await waitUntil.mock.calls[0][0];
    expect(writeDataPoint).toHaveBeenCalledWith({
      blobs: ["cta_beacon", "clk-beacon-1", "7", "42", "19"],
      doubles: [1700000000000, 1],
      indexes: ["7"],
    });
  });

  it("ignores malformed or missing click_id payloads with 204 and no AE write", async () => {
    const writeDataPoint = vi.fn();
    const app = new Hono<{ Bindings: Env }>().route("/cta", createCtaRouter());
    const env = {
      CLICK_AE: { writeDataPoint } as unknown as AnalyticsEngineDataset,
    } as Env;

    for (const body of ["not-json", JSON.stringify({ offer_id: "42" }), JSON.stringify({ click_id: "   " })]) {
      const res = await app.request("https://trk.example/cta/beacon", { method: "POST", body }, env);
      expect(res.status).toBe(204);
      expect(res.headers.get("X-Beacon-Accepted")).toBeNull();
    }
    await Promise.resolve();
    expect(writeDataPoint).not.toHaveBeenCalled();
  });
});
