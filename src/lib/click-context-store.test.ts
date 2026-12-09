import { describe, expect, it, vi } from "vitest";
import { attributionShardName, getClickAttribution } from "./click-context-store";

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
});
