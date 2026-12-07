import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import {
  deleteConnectorCredential,
  encryptCredential,
  decryptCredential,
  readConnectorCredentialMeta,
  readConnectorCredentialSecret,
  saveConnectorCredential,
} from "./credential-vault";

const ENV = { ADMIN_JWT_SECRET: "vault-test-master-secret-0123456789abcdef" };

describe("credential-vault (AES-256-GCM encrypted D1 connector credentials)", () => {
  let DB: any;

  beforeEach(async () => {
    DB = await createTestD1();
  });

  afterEach(() => DB.close());

  it("encrypts with random IV, decrypts cleanly, and exposes only masked hints on metadata reads", async () => {
    const a = await encryptCredential(ENV, { apiToken: "tok_live_secret_9876" });
    const b = await encryptCredential(ENV, { apiToken: "tok_live_secret_9876" });
    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(a.ciphertext.startsWith("v1:")).toBe(true);
    expect(a.hint).toBe("••••9876");
    expect(await decryptCredential(ENV, a.ciphertext)).toEqual({ apiToken: "tok_live_secret_9876" });

    const saved = await saveConnectorCredential(DB, ENV, "source", "7", "propellerads", {
      apiToken: "pa_secret_1234",
    });
    expect(saved).toMatchObject({ hasStoredCredential: true, hint: "••••1234" });

    const meta = await readConnectorCredentialMeta(DB, "source", "7");
    expect(meta).toMatchObject({ hasStoredCredential: true, hint: "••••1234" });

    const secret = await readConnectorCredentialSecret(DB, ENV, "source", "7");
    expect(secret).toEqual({ apiToken: "pa_secret_1234" });

    await deleteConnectorCredential(DB, "source", "7");
    expect((await readConnectorCredentialMeta(DB, "source", "7")).hasStoredCredential).toBe(false);
    expect(await readConnectorCredentialSecret(DB, ENV, "source", "7")).toBeNull();
  });
});
