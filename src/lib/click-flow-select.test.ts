/**
 * click-flow-select 单测（#719/#753 抽取后的独立契约）。
 *
 * 这些函数原本埋在 click.ts 的 2,000 行 executeClick 里无法单独验证；
 * 抽取后在此锁定其行为，防止后续重构改变选流结果。
 */
import { describe, expect, it } from "vitest";

import {
  computeVisitorCode,
  flowUsesUniquenessFilter,
  hash32,
  pickRandom,
  pickWeighted,
  pickWeightedByHash,
  visitorShardName,
} from "./click-flow-select";
import type { FlowConfig } from "./flow-config";

function flow(over: Partial<FlowConfig> & { flowId: string }): FlowConfig {
  const base = {
    state: "active" as const,
    weight: 100,
    position: 0,
    filters: "{}",
    ...over,
  };
  return base as unknown as FlowConfig;
}

describe("click-flow-select", () => {
  it("hash32 is deterministic and unsigned", () => {
    expect(hash32("click-1")).toBe(hash32("click-1"));
    expect(hash32("click-1")).not.toBe(hash32("click-2"));
    expect(hash32("x")).toBeGreaterThanOrEqual(0);
    expect(hash32("x")).toBeLessThanOrEqual(0xffffffff);
  });

  it("pickWeighted respects weights and is stable for the same seed", () => {
    const flows = [flow({ flowId: "a", weight: 90, position: 0 }), flow({ flowId: "b", weight: 10, position: 1 })];
    expect(pickWeighted(flows, "seed")!.flowId).toBe(pickWeighted(flows, "seed")!.flowId);
    // 90/10 权重下，多数 seed 应落 a
    const hits = Array.from({ length: 200 }, (_, i) => pickWeighted(flows, `s${i}`)!.flowId);
    expect(hits.filter((x) => x === "a").length).toBeGreaterThan(hits.filter((x) => x === "b").length);
  });

  it("pickWeighted returns null when no active flow has positive weight", () => {
    expect(pickWeighted([flow({ flowId: "a", weight: 0 })], "s")).toBeNull();
    expect(pickWeighted([flow({ flowId: "a", state: "inactive" })], "s")).toBeNull();
  });

  it("pickWeightedByHash returns null for empty or all-zero weight pools instead of NaN fallthrough", () => {
    expect(pickWeightedByHash([], 42)).toBeNull();
    expect(pickWeightedByHash([{ weight: 0 }, { weight: 0 }], 42)).toBeNull();
    const nonPositive = [
      { id: "a", weight: -1 },
      { id: "b", weight: 0 },
    ];
    expect(pickWeightedByHash(nonPositive, 7)).toBeNull();
    const items = [
      { id: "a", weight: 0 },
      { id: "b", weight: 3 },
      { id: "c", weight: 1 },
    ];
    expect([0, 1, 2, 3, 4].map((h) => pickWeightedByHash(items, h)?.id)).toEqual(["b", "b", "b", "c", "b"]);
  });

  it("pickRandom ignores weight but skips inactive flows", () => {
    const flows = [
      flow({ flowId: "a", weight: 1 }),
      flow({ flowId: "b", weight: 999 }),
      flow({ flowId: "c", state: "inactive" }),
    ];
    const hits = new Set(Array.from({ length: 100 }, (_, i) => pickRandom(flows, `s${i}`)!.flowId));
    expect(hits.has("c")).toBe(false);
    expect(hits.has("a")).toBe(true); // 等权：a 也应被抽到
  });

  it("visitorShardName falls back to campaign-only naming under global scope", () => {
    expect(visitorShardName("c1", "LHR", "global")).toBe("c1");
    expect(visitorShardName("c1", "LHR", undefined)).toBe("c1|LHR");
    expect(visitorShardName("c1", "", undefined)).toBe("c1|unknown");
  });

  it("flowUsesUniquenessFilter detects a uniqueness row", () => {
    const withUniq = flow({
      flowId: "u",
      filters: JSON.stringify({
        version: 2,
        mode: "AND",
        rows: [{ type: "uniqueness", values: ["true"] }],
      }),
    });
    expect(flowUsesUniquenessFilter(withUniq)).toBe(true);
    expect(flowUsesUniquenessFilter(flow({ flowId: "n", filters: "{}" }))).toBe(false);
  });

  it("computeVisitorCode is stable, hex, 12 chars, and never throws on empty input", async () => {
    const a = await computeVisitorCode("1.2.3.4", "UA/1");
    expect(a).toMatch(/^[0-9a-f]{12}$/);
    expect(await computeVisitorCode("1.2.3.4", "UA/1")).toBe(a);
    expect(await computeVisitorCode("", "")).toBe("");
  });
});
