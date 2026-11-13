import { describe, it, expect } from "vitest";
import { createCt3 } from "./ct3";
import type { Ct3TokenPayload } from "../types";

const SECRET_A = "secret-A";
const SECRET_B = "secret-B";
const payload: Ct3TokenPayload = {
  clickId: "click-1",
  campaignId: "camp-1",
  offerId: "offer-1",
  flowId: "flow-1",
  landingId: "landing-1",
  variant: "v1",
  issuedAt: new Date().toISOString(),
};

const ct3 = createCt3();

describe("ct3 sign/verify", () => {
  it("accepts the fixed-position underscore separator without changing underscores inside the signature or payload", async () => {
    let signed = "";
    let original = payload;
    for (let index = 0; index < 100; index++) {
      original = { ...payload, clickId: `underscore-${index}-???` };
      signed = await ct3.sign(original, SECRET_A);
      if (signed.slice(0, 22).includes("_")) break;
    }
    expect(signed[22]).toBe(".");
    expect(signed.slice(0, 22)).toContain("_");
    expect(signed.slice(23)).toContain("_");
    const networkToken = `${signed.slice(0, 22)}_${signed.slice(23)}`;
    expect(await ct3.verify(networkToken, SECRET_B, SECRET_A)).toMatchObject(original);
    expect(await ct3.verify(networkToken, SECRET_B, "")).toBeNull();
    expect(await ct3.verify(`${networkToken.slice(0, -1)}!`, SECRET_A, SECRET_B)).toBeNull();
    expect(await ct3.verify(`_${networkToken}`, SECRET_A, SECRET_B)).toBeNull();
  });

  it("still rejects expired underscore-separated tokens", async () => {
    const signed = await ct3.sign(
      { ...payload, issuedAt: new Date(Date.now() - 8 * 86400000).toISOString() },
      SECRET_A,
    );
    expect(await ct3.verify(`${signed.slice(0, 22)}_${signed.slice(23)}`, SECRET_A, SECRET_B)).toBeNull();
  });

  it("malformed signature encoding returns null instead of throwing", async () => {
    await expect(ct3.verify("%.e30", SECRET_A, SECRET_B)).resolves.toBeNull();
    await expect(ct3.verify("a.e30", SECRET_A, SECRET_B)).resolves.toBeNull();
    await expect(ct3.verify("AAAA.e30", SECRET_A, SECRET_B)).resolves.toBeNull();
  });

  it("an unset rotation key is skipped for invalid and valid tokens", async () => {
    const token = await ct3.sign(payload, SECRET_A);
    await expect(ct3.verify(token, "wrong-secret", "")).resolves.toBeNull();
    await expect(ct3.verify(token, SECRET_A, "")).resolves.toMatchObject(payload);
    await expect(ct3.verify(token, "", SECRET_A)).resolves.toMatchObject(payload);
  });

  it("signed payloads with invalid field types are rejected", async () => {
    const token = await ct3.sign({ ...payload, campaignId: 42 } as unknown as Ct3TokenPayload, SECRET_A);
    await expect(ct3.verify(token, SECRET_A, SECRET_B)).resolves.toBeNull();
  });

  it("sign then verify returns same payload", async () => {
    const token = await ct3.sign(payload, SECRET_A);
    const v = await ct3.verify(token, SECRET_A, SECRET_B);
    expect(v).not.toBeNull();
    expect(v).toMatchObject({ clickId: "click-1", offerId: "offer-1", campaignId: "camp-1" });
  });

  it("wrong secret fails verify (returns null)", async () => {
    const token = await ct3.sign(payload, SECRET_A);
    const v = await ct3.verify(token, "wrong-secret", SECRET_B);
    expect(v).toBeNull();
  });

  it("expired token fails verify", async () => {
    const past = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
    const expired = await ct3.sign({ ...payload, issuedAt: past }, SECRET_A);
    const v = await ct3.verify(expired, SECRET_A, SECRET_B);
    expect(v).toBeNull();
  });

  it("previous key still verifies (rotation fallback)", async () => {
    const token = await ct3.sign(payload, SECRET_A);
    // 轮换后返回上一轮钥验证（用当前钥=B，但上一轮=A 能解）
    const v = await ct3.verify(token, SECRET_B, SECRET_A);
    expect(v).not.toBeNull();
  });

  it("tampered payload fails verify", async () => {
    const token = await ct3.sign(payload, SECRET_A);
    // 篡改 offerId
    const dot = token.indexOf(".");
    const sigB64 = token.slice(0, dot);
    const tamperedPayload = { ...payload, offerId: "evil-offer" };
    const b64 = Buffer.from(JSON.stringify(tamperedPayload)).toString("base64url");
    const v = await ct3.verify(`${sigB64}.${b64}`, SECRET_A, SECRET_B);
    expect(v).toBeNull();
  });
});
