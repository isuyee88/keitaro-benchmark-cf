import { describe, expect, it, vi } from "vitest";
import { attributionShardName, CLICK_ATTRIBUTION_READ_TIMEOUT_MS, getClickAttribution } from "./click-context-store";

describe("click-attr 256-shard convergence", () => {
  it("maps clickId to a 2-hex warm shard under click-attr:v1:", async () => {
    const shard = await attributionShardName("click-abc-123");
    expect(shard).toMatch(/^click-attr:v1:[0-9a-f]{2}$/);
  });

  it("falls back to legacy 4-hex shard when 2-hex shard returns expired", async () => {
    const names: string[] = [];
    const env = {
      CLICK_CONTEXT_DO: {
        idFromName: (name: string) => {
          names.push(name);
          return name as unknown as DurableObjectId;
        },
        get: (id: DurableObjectId) => {
          const shard = String(id);
          return {
            getAttribution: vi.fn(async () => {
              if (/^click-attr:v1:[0-9a-f]{2}$/.test(shard)) {
                return { status: "expired" as const };
              }
              return {
                status: "ok" as const,
                record: {
                  v: 1,
                  clickId: "click-legacy-1",
                  campaignId: "10",
                  offerId: "20",
                  flowId: "30",
                  createdAt: Date.now(),
                },
              };
            }),
          };
        },
      } as unknown as DurableObjectNamespace,
    };

    const res = await getClickAttribution(env, "click-legacy-1");
    expect(res.status).toBe("ok");
    expect(names).toHaveLength(2);
    expect(names[0]).toMatch(/^click-attr:v1:[0-9a-f]{2}$/);
    expect(names[1]).toMatch(/^click-attr:v1:[0-9a-f]{4}$/);
    expect(names[1].slice(0, names[0].length)).toBe(names[0]);
  });

  it("uses a 3000ms default read timeout and respects timeoutMs override", async () => {
    expect(CLICK_ATTRIBUTION_READ_TIMEOUT_MS).toBe(3000);

    const makeDelayedEnv = (delayMs: number) => ({
      CLICK_CONTEXT_DO: {
        idFromName: (name: string) => name as unknown as DurableObjectId,
        get: () => ({
          getAttribution: vi.fn(
            () =>
              new Promise((resolve) => {
                setTimeout(
                  () =>
                    resolve({
                      status: "captured" as const,
                      record: {
                        schemaVersion: 1 as const,
                        clickId: "click-slow-1",
                        campaignId: "10",
                        offerId: "20",
                        flowId: "30",
                        landingId: "",
                        sourceId: "",
                        capturedAt: new Date().toISOString(),
                        expiresAt: Date.now() + 60_000,
                      },
                    }),
                  delayMs,
                );
              }),
          ),
        }),
      } as unknown as DurableObjectNamespace,
    });

    const timedOut = await getClickAttribution(makeDelayedEnv(80), "click-slow-1", 20);
    expect(timedOut).toEqual({ status: "unavailable" });

    const succeeded = await getClickAttribution(makeDelayedEnv(20), "click-slow-1", 200);
    expect(succeeded.status).toBe("captured");
  });
});
