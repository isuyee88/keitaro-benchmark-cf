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

  it("prefers CONNECTOR_VAULT_KEY over ADMIN_JWT_SECRET so rotating ADMIN_JWT_SECRET does not break credentials", async () => {
    const initialEnv = {
      ADMIN_JWT_SECRET: "jwt-secret-v1-0123456789abcdef012345",
      CONNECTOR_VAULT_KEY: "connector-vault-key-v1-0123456789abc",
    };
    const { ciphertext } = await encryptCredential(initialEnv, { apiToken: "tok_isolated_1234" });

    // Rotating ADMIN_JWT_SECRET alone must still decrypt credentials encrypted with CONNECTOR_VAULT_KEY.
    const rotatedJwtEnv = {
      ADMIN_JWT_SECRET: "jwt-secret-v2-completely-different-key",
      CONNECTOR_VAULT_KEY: initialEnv.CONNECTOR_VAULT_KEY,
    };
    expect(await decryptCredential(rotatedJwtEnv, ciphertext)).toEqual({ apiToken: "tok_isolated_1234" });

    // Removing CONNECTOR_VAULT_KEY proves it was NOT encrypted with ADMIN_JWT_SECRET.
    const jwtOnlyEnv = { ADMIN_JWT_SECRET: initialEnv.ADMIN_JWT_SECRET };
    expect(await decryptCredential(jwtOnlyEnv, ciphertext)).toBeNull();
  });

  it("supports smooth key rotation via CONNECTOR_VAULT_KEY_PREVIOUS and backward-compatible ADMIN_JWT_SECRET fallback", async () => {
    const legacyEnv = { ADMIN_JWT_SECRET: "legacy-jwt-secret-0123456789abcdef" };
    const legacyCipher = (await encryptCredential(legacyEnv, { username: "u1", password: "p1" })).ciphertext;

    const v1VaultEnv = {
      ADMIN_JWT_SECRET: "jwt-secret-0123456789abcdef0123456",
      CONNECTOR_VAULT_KEY: "vault-key-v1-0123456789abcdef01234",
    };
    const v1Cipher = (await encryptCredential(v1VaultEnv, { apiToken: "tok_v1_5678" })).ciphertext;

    // Rotate vault key from v1 -> v2 while keeping v1 in CONNECTOR_VAULT_KEY_PREVIOUS.
    const v2VaultEnv = {
      ADMIN_JWT_SECRET: v1VaultEnv.ADMIN_JWT_SECRET,
      CONNECTOR_VAULT_KEY: "vault-key-v2-0123456789abcdef01234",
      CONNECTOR_VAULT_KEY_PREVIOUS: v1VaultEnv.CONNECTOR_VAULT_KEY,
    };
    expect(await decryptCredential(v2VaultEnv, v1Cipher)).toEqual({ apiToken: "tok_v1_5678" });

    // New encryptions use CONNECTOR_VAULT_KEY (v2), not PREVIOUS.
    const v2Cipher = (await encryptCredential(v2VaultEnv, { apiToken: "tok_v2_9999" })).ciphertext;
    expect(await decryptCredential({ CONNECTOR_VAULT_KEY: v2VaultEnv.CONNECTOR_VAULT_KEY }, v2Cipher)).toEqual({
      apiToken: "tok_v2_9999",
    });
    expect(await decryptCredential({ CONNECTOR_VAULT_KEY: v1VaultEnv.CONNECTOR_VAULT_KEY }, v2Cipher)).toBeNull();

    // Legacy cipher encrypted under ADMIN_JWT_SECRET remains decryptable while ADMIN_JWT_SECRET is still present.
    expect(
      await decryptCredential({ ...v2VaultEnv, ADMIN_JWT_SECRET: legacyEnv.ADMIN_JWT_SECRET }, legacyCipher),
    ).toEqual({ username: "u1", password: "p1" });
  });
});
