import { expect, it } from "vitest";
import { flowPoolError, flowPoolPayload, parseFlowPool } from "./flow-pools";

it("preserves zero and maximum weights/positions without mutating source rows", () => {
  const source = Object.freeze([
    Object.freeze({ landing_id: "l1", weight: 0, position: 10000 }),
    Object.freeze({ landing_id: "l2", weight: 10000, position: 0 }),
  ]);
  const draft = parseFlowPool(source, "landing_id");
  expect(flowPoolError(draft, "Landing")).toBe("");
  expect(flowPoolPayload(draft, "landing_id")).toEqual(source);
  expect(flowPoolPayload([], "offer_id")).toEqual([]);
});
it("rejects missing or malformed pools rather than treating them as empty", () => {
  expect(() => parseFlowPool(undefined, "landing_id")).toThrow("Complete");
  expect(() => parseFlowPool([null], "offer_id")).toThrow("Invalid");
  expect(flowPoolError([{ target: "o1", weight: 1, position: 10001 }], "Offer")).toContain("positions");
  expect(() => flowPoolPayload([{ target: "o1", weight: NaN, position: 0 }], "offer_id")).toThrow("weights");
  expect(
    flowPoolError(
      [
        { target: "o1", weight: 1, position: 0 },
        { target: " o1 ", weight: 1, position: 1 },
      ],
      "Offer",
    ),
  ).toContain("unique");
});
