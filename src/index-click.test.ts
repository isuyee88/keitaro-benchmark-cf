import { describe, expect, it } from "vitest";
import workerClick, { ClickContextShard, GlobalUniqueShard, IpdbSnapshot, UniqueShard } from "./index-click";

describe("src/index-click (Worker A slim entrypoint)", () => {
  it("exports fetch handler, DO classes, and IpdbSnapshot without scheduled or queue handlers", () => {
    expect(typeof workerClick.fetch).toBe("function");
    expect("scheduled" in workerClick).toBe(false);
    expect("queue" in workerClick).toBe(false);
    expect(typeof UniqueShard).toBe("function");
    expect(typeof ClickContextShard).toBe("function");
    expect(typeof GlobalUniqueShard).toBe("function");
    expect(typeof IpdbSnapshot).toBe("function");
  });
});
