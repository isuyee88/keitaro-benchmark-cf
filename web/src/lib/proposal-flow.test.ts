// proposal-flow.test.ts —— #1547：提案 Approve 后必须调用后端 apply 入口（先 review 再 apply）。
import { describe, expect, it, vi } from "vitest";

import { decideProposal } from "./proposal-flow";

describe("decideProposal", () => {
  it("approves then applies the proposal", async () => {
    const api = { review: vi.fn().mockResolvedValue({ ok: true }), apply: vi.fn().mockResolvedValue({ ok: true }) };
    const result = await decideProposal(api, "p-1", "approved");
    expect(api.review).toHaveBeenCalledWith("p-1", "approved");
    expect(api.apply).toHaveBeenCalledWith("p-1");
    expect(result).toMatchObject({ reviewed: true, applied: true, error: null });
    expect(result.notice).toContain("executed");
  });

  it("rejects without executing", async () => {
    const api = { review: vi.fn().mockResolvedValue({ ok: true }), apply: vi.fn() };
    const result = await decideProposal(api, "p-2", "rejected");
    expect(api.apply).not.toHaveBeenCalled();
    expect(result).toMatchObject({ reviewed: true, applied: false, error: null });
    expect(result.notice).toContain("rejected");
  });

  it("reports approved-but-not-executed when apply fails after review", async () => {
    const api = {
      review: vi.fn().mockResolvedValue({ ok: true }),
      apply: vi.fn().mockRejectedValue(new Error("target_not_found")),
    };
    const result = await decideProposal(api, "p-3", "approved");
    expect(result).toMatchObject({ reviewed: true, applied: false });
    expect(result.error).toContain("approved");
    expect(result.error).toContain("target_not_found");
  });

  it("reports review failure without claiming approval", async () => {
    const api = { review: vi.fn().mockRejectedValue(new Error("pending proposal not found")), apply: vi.fn() };
    const result = await decideProposal(api, "p-4", "approved");
    expect(api.apply).not.toHaveBeenCalled();
    expect(result).toMatchObject({ reviewed: false, applied: false });
    expect(result.error).toContain("pending proposal not found");
  });

  it("never calls apply for aip_readonly proposals even when approved (#1791 A6.1)", async () => {
    const api = { review: vi.fn().mockResolvedValue({ ok: true }), apply: vi.fn() };
    const result = await decideProposal(api, "aip:p-5", "approved", { executionMode: "aip_readonly" });
    expect(api.review).toHaveBeenCalledWith("aip:p-5", "approved");
    expect(api.apply).not.toHaveBeenCalled();
    expect(result).toMatchObject({ reviewed: true, applied: false, error: null });
    expect(result.notice).toContain("read-only");
  });
});
