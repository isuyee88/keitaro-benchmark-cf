/**
 * credential-vault.ts —— Traffic Source / Affiliate Network 外部平台 API 凭证加密存储库。
 *
 * 安全设计：
 * - 使用 Web Crypto HKDF-SHA256 从独立主密钥（CONNECTOR_VAULT_KEY 优先，兼容 CREDENTIALS_ENC_KEY，未配时向后兼容回退 ADMIN_JWT_SECRET）派生专用 AES-256-GCM 密钥；
 * - 解密支持 CONNECTOR_VAULT_KEY / CONNECTOR_VAULT_KEY_PREVIOUS / CREDENTIALS_ENC_KEY / ADMIN_JWT_SECRET 多密钥平滑轮换；
 * - 每次写入生成独立随机 96-bit IV，密文格式 `v1:<base64(iv + ciphertext)>`；
 * - 任何管理端 GET 接口只允许返回脱敏提示 `hint`（例如 `••••7f2a`）与 `hasStoredCredential`，绝不回传明文。
 */
import type { Env } from "../types";
import { executeSql, queryOne, type DbLike } from "../infra/db";

export type CredentialEntityType = "source" | "network";

export type VaultEnv = Partial<
  Pick<Env, "ADMIN_JWT_SECRET" | "CONNECTOR_VAULT_KEY" | "CONNECTOR_VAULT_KEY_PREVIOUS">
> & {
  CREDENTIALS_ENC_KEY?: string;
};

export interface StoredCredentialPayload {
  apiToken?: string;
  username?: string;
  password?: string;
  /** OAuth 刷新令牌（仅需刷新的适配器使用，如 TikTok；与 access token 分开存储）。 */
  refreshToken?: string;
}

export interface CredentialMeta {
  hasStoredCredential: boolean;
  hint: string;
  updatedAt: string | null;
}

const ENC_PREFIX = "v1:";
const HKDF_SALT = new TextEncoder().encode("keitaro-cf-connector-vault-v1");
const HKDF_INFO = new TextEncoder().encode("aes-256-gcm-credentials");

function masterSecret(env: VaultEnv): string {
  const key = env.CONNECTOR_VAULT_KEY?.trim() || env.CREDENTIALS_ENC_KEY?.trim() || env.ADMIN_JWT_SECRET?.trim() || "";
  if (!key) throw new Error("credential encryption key unavailable");
  return key;
}

function candidateDecryptSecrets(env: VaultEnv): string[] {
  const ordered = [
    env.CONNECTOR_VAULT_KEY?.trim(),
    env.CONNECTOR_VAULT_KEY_PREVIOUS?.trim(),
    env.CREDENTIALS_ENC_KEY?.trim(),
    env.ADMIN_JWT_SECRET?.trim(),
  ].filter((v): v is string => Boolean(v));
  const unique = [...new Set(ordered)];
  if (unique.length === 0) throw new Error("credential encryption key unavailable");
  return unique;
}

async function deriveAesKey(secret: string): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info: HKDF_INFO },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function maskSecretHint(payload: StoredCredentialPayload): string {
  const primary = payload.apiToken?.trim() || payload.password?.trim() || payload.username?.trim() || "";
  if (!primary) return "";
  if (primary.length <= 4) return "••••";
  return `••••${primary.slice(-4)}`;
}

export async function encryptCredential(
  env: VaultEnv,
  payload: StoredCredentialPayload,
): Promise<{ ciphertext: string; hint: string }> {
  const key = await deriveAesKey(masterSecret(env));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(payload));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));
  const combined = new Uint8Array(iv.length + encrypted.length);
  combined.set(iv, 0);
  combined.set(encrypted, iv.length);
  return { ciphertext: `${ENC_PREFIX}${toBase64(combined)}`, hint: maskSecretHint(payload) };
}

export async function decryptCredential(env: VaultEnv, ciphertext: string): Promise<StoredCredentialPayload | null> {
  if (!ciphertext || !ciphertext.startsWith(ENC_PREFIX)) return null;
  try {
    const combined = fromBase64(ciphertext.slice(ENC_PREFIX.length));
    if (combined.length <= 12) return null;
    const iv = combined.slice(0, 12);
    const data = combined.slice(12);
    const secrets = candidateDecryptSecrets(env);
    for (const secret of secrets) {
      try {
        const key = await deriveAesKey(secret);
        const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);
        const parsed = JSON.parse(new TextDecoder().decode(plain)) as StoredCredentialPayload;
        if (parsed && typeof parsed === "object") return parsed;
      } catch {
        // 尝试下一候选密钥（支持新旧双密钥平滑轮换）
      }
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveConnectorCredential(
  db: DbLike,
  env: VaultEnv,
  entityType: CredentialEntityType,
  entityId: string,
  kind: string,
  payload: StoredCredentialPayload,
): Promise<CredentialMeta> {
  const { ciphertext, hint } = await encryptCredential(env, payload);
  const now = new Date().toISOString();
  await executeSql(
    db,
    `INSERT INTO connector_credentials (entity_type, entity_id, kind, ciphertext, hint, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(entity_type, entity_id) DO UPDATE SET
       kind = excluded.kind,
       ciphertext = excluded.ciphertext,
       hint = excluded.hint,
       updated_at = excluded.updated_at`,
    [entityType, entityId, kind, ciphertext, hint, now],
  );
  return { hasStoredCredential: true, hint, updatedAt: now };
}

export async function deleteConnectorCredential(
  db: DbLike,
  entityType: CredentialEntityType,
  entityId: string,
): Promise<void> {
  await executeSql(db, "DELETE FROM connector_credentials WHERE entity_type = ? AND entity_id = ?", [
    entityType,
    entityId,
  ]);
}

export async function readConnectorCredentialMeta(
  db: DbLike,
  entityType: CredentialEntityType,
  entityId: string,
): Promise<CredentialMeta> {
  try {
    const row = await queryOne<{ hint: string; updated_at: string }>(
      db,
      "SELECT hint, updated_at FROM connector_credentials WHERE entity_type = ? AND entity_id = ?",
      [entityType, entityId],
    );
    if (!row) return { hasStoredCredential: false, hint: "", updatedAt: null };
    return { hasStoredCredential: true, hint: row.hint || "••••", updatedAt: row.updated_at ?? null };
  } catch {
    return { hasStoredCredential: false, hint: "", updatedAt: null };
  }
}

export async function readConnectorCredentialSecret(
  db: DbLike,
  env: VaultEnv,
  entityType: CredentialEntityType,
  entityId: string,
): Promise<StoredCredentialPayload | null> {
  try {
    const row = await queryOne<{ ciphertext: string }>(
      db,
      "SELECT ciphertext FROM connector_credentials WHERE entity_type = ? AND entity_id = ?",
      [entityType, entityId],
    );
    if (!row?.ciphertext) return null;
    return await decryptCredential(env, row.ciphertext);
  } catch {
    return null;
  }
}
