import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { Ct3TokenPayload, Env } from "../types";
import { createCt3 } from "../lib/ct3";
import { executeClick, type ClickDecisionInfo } from "./click";

const secret = "click-execution-test-secret-0123456789";
const payload: Ct3TokenPayload = {
  campaignId: "1",
  offerId: "2",
  flowId: "",
  landingId: "",
  clickId: "entry-placeholder",
  issuedAt: new Date().toISOString(),
  variant: "",
};
function setup(flow: Record<string, unknown> = {}, settings: Record<string, unknown> = {}) {
  const observe = vi.fn<(info: ClickDecisionInfo) => void>();
  const writeDataPoint = vi.fn();
  const isUnique = vi.fn().mockResolvedValue({ isUnique: true });
  const values = new Map([
    ["offer:2", JSON.stringify({ offerId: "2", url: "https://offer.example/", status: "active" })],
    ["campaign:1", JSON.stringify({ campaignId: "1", state: "active", sendQueryParams: true, cookiesTtl: 3600 })],
    [
      "flows:1",
      JSON.stringify([
        {
          flowId: "3",
          campaignId: "1",
          state: "active",
          weight: 100,
          position: 0,
          isDefault: 0,
          offerId: "2",
          ...flow,
        },
      ]),
    ],
    ["settings:runtime:v1:test", JSON.stringify({ version: 1, ...settings })],
  ]);
  const env = {
    ENVIRONMENT: "test",
    CLICK_TOKEN_SECRET: secret,
    CLICK_TOKEN_SECRET_PREVIOUS: "",
    DB: null,
    DOMAIN_CONFIG_CACHE: { get: async (key: string) => values.get(key) ?? null },
    CLICK_AE: { writeDataPoint },
    UNIQUE_DO: { idFromName: () => "1", get: () => ({ isUnique }) },
  } as unknown as Env;
  const app = new Hono<{ Bindings: Env }>();
  app.get("/execute", (c) =>
    executeClick(c, payload, {
      input: {
        url: new URL("https://tracker.example/execute?keyword=clean"),
        headers: new Headers({ "user-agent": "Mozilla/5.0", "cf-connecting-ip": "203.0.113.8" }),
      },
      onDecision: observe,
    }),
  );
  return {
    observe,
    writeDataPoint,
    isUnique,
    values,
    run: () => app.request("https://tracker.example/execute?token=private-secret&info=1", {}, env),
  };
}

describe("shared click execution", () => {
  it("returns the actual decision with one new click and one analytics write", async () => {
    const f = setup();
    const response = await f.run();
    expect(response.status).toBe(302);
    expect(f.observe).toHaveBeenCalledTimes(1);
    expect(f.isUnique).toHaveBeenCalledTimes(1);
    expect(f.writeDataPoint).toHaveBeenCalledTimes(1);
    const info = f.observe.mock.calls[0][0];
    expect(info).toMatchObject({
      campaignId: "1",
      flowId: "3",
      landingId: "",
      offerId: "2",
      unique: true,
      isBot: false,
      cookiesTtlSeconds: 3600,
    });
    expect(info.clickId).not.toBe(payload.clickId);
    const target = new URL(response.headers.get("location")!);
    expect(target.searchParams.get("keyword")).toBe("clean");
    expect(target.searchParams.has("token")).toBe(false);
    expect(target.searchParams.has("info")).toBe(false);
    expect(f.writeDataPoint.mock.calls[0][0].blobs[0]).toBe(info.clickId);
    expect(await createCt3().verify(info.token!, secret, "")).toMatchObject({
      clickId: info.clickId,
      offerId: "2",
      flowId: "3",
    });
  });

  it.each([
    ["show_text", 200, "Hello", 1],
    ["show_html", 200, "<h1>Hello</h1>", 1],
    ["do_nothing", 200, "", 0],
    ["show_404", 404, "", 0],
  ])("preserves %s response and attribution without a second click", async (actionType, status, body, writes) => {
    const f = setup({ actionType, actionPayload: body, offerId: null });
    const response = await f.run();
    expect(response.status).toBe(status);
    if (status === 200) expect(await response.text()).toBe(body);
    expect(f.observe).toHaveBeenCalledTimes(1);
    expect(f.observe.mock.calls[0][0]).toMatchObject({ campaignId: "1", flowId: "3", offerId: "", landingId: "" });
    expect(f.writeDataPoint).toHaveBeenCalledTimes(writes as number);
  });

  it("reports unavailable uniqueness under privacy suppression and respects click collection", async () => {
    const privacy = setup({}, { privacy: { allowCollectingData: false } });
    expect((await privacy.run()).status).toBe(302);
    expect(privacy.isUnique).not.toHaveBeenCalled();
    expect(privacy.writeDataPoint).not.toHaveBeenCalled();
    expect(privacy.observe.mock.calls[0][0].unique).toBeNull();
    const disabled = setup({ collectClicks: false });
    expect((await disabled.run()).status).toBe(302);
    expect(disabled.writeDataPoint).not.toHaveBeenCalled();
  });
});
