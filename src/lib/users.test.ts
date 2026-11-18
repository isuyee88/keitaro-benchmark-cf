import { describe, expect, it } from "vitest";
import { canAccess, hashPassword, parsePermissions, verifyPassword } from "./users";

describe("#70 users primitives", () => {
  it("hashes with a random salt and verifies the password", async () => {
    const a = await hashPassword("s3cret-pass");
    const b = await hashPassword("s3cret-pass");
    expect(a).not.toBe(b); // salt differs
    expect(a.startsWith("pbkdf2$")).toBe(true);
    expect(await verifyPassword("s3cret-pass", a)).toBe(true);
    expect(await verifyPassword("wrong", a)).toBe(false);
    expect(await verifyPassword("s3cret-pass", "garbage")).toBe(false);
  });

  it("parses permissions fail-closed for unknown objects/actions", () => {
    expect(parsePermissions('{"offers":["read","write"],"bogus":["read"],"reports":["nuke"]}')).toEqual({
      offers: ["read", "write"],
    });
    expect(parsePermissions("not json")).toEqual({});
  });

  it("enforces the member read-only / administrator full matrix", () => {
    const perms = parsePermissions('{"offers":["read"]}');
    expect(canAccess("member", perms, "offers", "read")).toBe(true);
    expect(canAccess("member", perms, "offers", "write")).toBe(false);
    expect(canAccess("member", perms, "campaigns", "read")).toBe(false);
    expect(canAccess("administrator", {}, "offers", "write")).toBe(true);
  });
});
