import { describe, expect, it } from "vitest";

import { priorityShape, tlsLiteV1 } from "./tls-lite";

const chrome = {
  tlsVersion: "TLSv1.3",
  tlsClientCiphersSha1: "GXSPDLP4G3X+prK73a4wBuOaHRc=",
  httpProtocol: "HTTP/2",
  requestPriority: "weight=256;exclusive=1;group=0;group-weight=0",
};

describe("tls_lite_v1", () => {
  it("is deterministic, versioned and 8 base32 characters long", async () => {
    const a = await tlsLiteV1(chrome);
    expect(a).toMatch(/^t1_[a-z2-7]{8}$/);
    expect(await tlsLiteV1({ ...chrome })).toBe(a);
  });

  it("ignores per-request priority weights but keeps the priority key structure", async () => {
    const base = await tlsLiteV1(chrome);
    expect(await tlsLiteV1({ ...chrome, requestPriority: "weight=192;exclusive=0;group=3;group-weight=127" })).toBe(
      base,
    );
    expect(await tlsLiteV1({ ...chrome, requestPriority: "u=0, i" })).not.toBe(base);
    expect(priorityShape("weight=192;exclusive=0;group=3;group-weight=127")).toBe(
      "weight;exclusive;group;group-weight",
    );
    expect(priorityShape(null)).toBe("");
  });

  it("changes when the offered cipher list, TLS version or HTTP protocol changes", async () => {
    const base = await tlsLiteV1(chrome);
    expect(await tlsLiteV1({ ...chrome, tlsClientCiphersSha1: "other" })).not.toBe(base);
    expect(await tlsLiteV1({ ...chrome, tlsVersion: "TLSv1.2" })).not.toBe(base);
    expect(await tlsLiteV1({ ...chrome, httpProtocol: "HTTP/1.1" })).not.toBe(base);
  });

  it("does not use unstable handshake fields", async () => {
    const base = await tlsLiteV1(chrome);
    const noisy = {
      ...chrome,
      tlsClientExtensionsSha1: "random-order-1",
      tlsClientHelloLength: "1832",
      tlsClientRandom: "abc",
    } as Parameters<typeof tlsLiteV1>[0];
    expect(await tlsLiteV1(noisy)).toBe(base);
  });

  it("returns null without the TLS version or cipher hash", async () => {
    expect(await tlsLiteV1({ ...chrome, tlsVersion: undefined })).toBeNull();
    expect(await tlsLiteV1({ ...chrome, tlsClientCiphersSha1: "" })).toBeNull();
    expect(await tlsLiteV1({})).toBeNull();
  });
});
