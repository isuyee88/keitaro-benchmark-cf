import { describe, expect, it, vi } from "vitest";

import { authenticateClickApiToken } from "./click-api-token";

describe("Click API token authentication boundaries", () => {
  it.each([
    "",
    "legacy",
    "ct3.token",
    "cai1_short",
    `cai1_${"A".repeat(44)}`,
    ` cai1_${"A".repeat(43)}`,
    `cai1_${"A".repeat(42)}!`,
  ])("rejects malformed credentials before database work: %s", async (token) => {
    const withSession = vi.fn();
    expect(await authenticateClickApiToken({ withSession } as unknown as D1Database, token)).toEqual({
      ok: false,
      status: 401,
    });
    expect(withSession).not.toHaveBeenCalled();
  });

  it("does not fall back to an eventually consistent database read", async () => {
    const prepare = vi.fn();
    await expect(
      authenticateClickApiToken({ prepare } as unknown as D1Database, `cai1_${"A".repeat(43)}`),
    ).rejects.toThrow();
    expect(prepare).not.toHaveBeenCalled();
  });

  it("propagates primary storage failure to let callers return 503", async () => {
    const error = new Error("D1 unavailable");
    const first = vi.fn().mockRejectedValue(error);
    const bind = vi.fn(() => ({ first }));
    const prepare = vi.fn(() => ({ bind }));
    const withSession = vi.fn(() => ({ prepare }));
    await expect(
      authenticateClickApiToken({ withSession } as unknown as D1Database, `cai1_${"A".repeat(43)}`),
    ).rejects.toBe(error);
    expect(withSession).toHaveBeenCalledWith("first-primary");
    expect(bind.mock.calls.flat().join(" ")).not.toContain(`cai1_${"A".repeat(43)}`);
  });
});
