// jwt.test.ts —— HS256 签发/验签边界：篡改、过期、错密钥、alg 降级。
import { describe, it, expect } from "vitest";

import { JWT_TTL_SECONDS, signJwt, verifyJwt } from "./jwt";

const SECRET = "test-secret-0123456789";
const NOW = Date.UTC(2026, 10, 4, 12, 0, 0);

describe("signJwt / verifyJwt", () => {
  it.each(["null", '{"sub":"admin","iat":1,"exp":1e999}'])("signed malformed claims %s return null", async (raw) => {
    const head = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
    const body = Buffer.from(raw).toString("base64url");
    const data = `${head}.${body}`;
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = Buffer.from(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data))).toString(
      "base64url",
    );
    await expect(verifyJwt(`${data}.${sig}`, SECRET, NOW)).resolves.toBeNull();
  });

  it("null headers and malformed signature encoding return null instead of throwing", async () => {
    await expect(verifyJwt("bnVsbA.e30.AA", SECRET, NOW)).resolves.toBeNull();
    await expect(verifyJwt("eyJhbGciOiJIUzI1NiJ9.e30.%", SECRET, NOW)).resolves.toBeNull();
  });

  it("签发后可验，claims 与 TTL 正确", async () => {
    const { token, expiresIn } = await signJwt("admin", SECRET, NOW);
    expect(expiresIn).toBe(JWT_TTL_SECONDS);
    expect(token.split(".")).toHaveLength(3);
    const claims = await verifyJwt(token, SECRET, NOW + 1000);
    expect(claims).toMatchObject({ sub: "admin", exp: Math.floor(NOW / 1000) + JWT_TTL_SECONDS });
  });

  it("篡改 payload 或签名 → null", async () => {
    const { token } = await signJwt("admin", SECRET, NOW);
    const [h, , s] = token.split(".");
    const forged = btoa(JSON.stringify({ sub: "root", iat: 0, exp: 9999999999 }))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
    expect(await verifyJwt(`${h}.${forged}.${s}`, SECRET, NOW)).toBeNull();
    expect(await verifyJwt(`${token}x`, SECRET, NOW)).toBeNull();
  });

  it("过期与错误密钥 → null；alg 非 HS256 → null", async () => {
    const { token } = await signJwt("admin", SECRET, NOW);
    expect(await verifyJwt(token, SECRET, NOW + JWT_TTL_SECONDS * 1000)).toBeNull();
    expect(await verifyJwt(token, "other-secret", NOW)).toBeNull();
    const noneHeader = btoa(JSON.stringify({ alg: "none", typ: "JWT" }))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
    expect(await verifyJwt(`${noneHeader}.${token.split(".")[1]}.`, SECRET, NOW)).toBeNull();
  });

  it("结构不符（段数/非 JSON）→ null 不抛", async () => {
    expect(await verifyJwt("a.b", SECRET, NOW)).toBeNull();
    expect(await verifyJwt("a.b.c", SECRET, NOW)).toBeNull();
  });

  it("非法 base64 签名与 null header → null，不抛异常", async () => {
    const { token } = await signJwt("admin", SECRET, NOW);
    const [head, body] = token.split(".");
    await expect(verifyJwt(`${head}.${body}.%%%`, SECRET, NOW)).resolves.toBeNull();
    await expect(verifyJwt("bnVsbA.e30.a", SECRET, NOW)).resolves.toBeNull();
  });
});
