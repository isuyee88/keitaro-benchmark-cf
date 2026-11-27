import { describe, expect, it } from "vitest";
import { loginRedirect, loginReturnTarget } from "./login-return";

describe("login bookmark round trip", () => {
  it("preserves a deep cursor fragment without sending it to the document server", () => {
    const hash = "#cursors=" + "x".repeat(70_000);
    const redirect = new URL(
      loginRedirect({ pathname: "/reports/conversions", search: "?page=999", hash }),
      "https://local.invalid",
    );
    expect(redirect.search.length).toBeLessThan(100);
    expect(redirect.hash === hash).toBe(true);
    expect(
      loginReturnTarget(redirect.searchParams.get("next"), redirect.hash) === "/reports/conversions?page=999" + hash,
    ).toBe(true);
  });
  it.each([
    null,
    "https://other.invalid",
    "//other.invalid",
    "/\\other.invalid",
    "/\n/other.invalid",
    "/login",
    "/a/..//other.invalid",
    "/%2e//other.invalid",
  ])("rejects unsafe or recursive destinations: %s", (next) => {
    expect(loginReturnTarget(next, "#cursors=x")).toBe("/");
  });
  it("retains existing local next links with their own fragment", () => {
    expect(loginReturnTarget("/offers?group=1#item", "")).toBe("/offers?group=1#item");
  });
});
