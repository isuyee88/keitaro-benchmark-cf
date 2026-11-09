import { app } from "../../app";
import type { Env } from "../../types";
import { signJwt } from "../jwt";

const TEST_SECRET = "test-admin-secret-0123456789abcdef";

/** Exercise the real auth middleware with a valid signature; never bypass or mock it. */
export async function adminRequest(
  input: string | Request,
  init: RequestInit = {},
  bindings: Record<string, unknown> = {},
) {
  const secret = typeof bindings.ADMIN_JWT_SECRET === "string" ? bindings.ADMIN_JWT_SECRET : TEST_SECRET;
  const { token } = await signJwt("admin", secret);
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token}`);
  return app.request(input, { ...init, headers }, { ...bindings, ADMIN_JWT_SECRET: secret } as Env);
}
