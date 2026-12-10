// users.ts —— #70 多用户与对象级权限原语。
//
// 账号存 D1 `users`（migration 0057）；密码用 WebCrypto PBKDF2(SHA-256) 派生，
// 存储格式 `pbkdf2$<iterations>$<saltB64>$<hashB64>`。权限为 { object: ["read","write"] }。
// 向后兼容：没有活跃 administrator 时登录回退 ADMIN_USERNAME/ADMIN_PASSWORD 环境凭据（旧单管理员）。
import type { D1Database } from "@cloudflare/workers-types";
import { queryOne } from "../infra/db";

export const ROLES = ["member", "administrator"] as const;
export type Role = (typeof ROLES)[number];

/** 权限矩阵可授权的对象：8 个实体 + Reports/Settings/Maintenance/Integrations。 */
export const AUTH_OBJECTS = [
  "offers",
  "campaigns",
  "flows",
  "landings",
  "domains",
  "sources",
  "networks",
  "groups",
  "reports",
  "settings",
  "maintenance",
  "integrations",
] as const;
export type AuthObject = (typeof AUTH_OBJECTS)[number];
export type Action = "read" | "write";
export type Permissions = Partial<Record<AuthObject, Action[]>>;

export interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  role: Role;
  permissions: string;
  /** #666 A3：会话吊销版本。登录签发进 JWT；改密/改角色/改权限/归档时递增，旧 token 即刻失效。 */
  token_version: number;
}

const ITERATIONS = 100_000;
const enc = new TextEncoder();

function toB64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
function fromB64(value: string): Uint8Array {
  const bin = atob(value);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, key, 256);
  return new Uint8Array(bits);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(password, salt, ITERATIONS);
  return `pbkdf2$${ITERATIONS}$${toB64(salt)}$${toB64(hash)}`;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  const n = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < n; i++) diff |= (a[i % a.length] ?? 0) ^ (b[i % b.length] ?? 0);
  return diff === 0;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 1_000_000) return false;
  let salt: Uint8Array, expected: Uint8Array;
  try {
    salt = fromB64(parts[2]);
    expected = fromB64(parts[3]);
  } catch {
    return false;
  }
  const actual = await derive(password, salt, iterations);
  return constantTimeEqual(actual, expected);
}

/** 权限 JSON 解析/校验：未知对象或未知动作 fail-closed（回落空权限）。 */
export function parsePermissions(raw: string | null | undefined): Permissions {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out: Permissions = {};
  for (const [object, actions] of Object.entries(parsed as Record<string, unknown>)) {
    if (!(AUTH_OBJECTS as readonly string[]).includes(object)) continue;
    if (!Array.isArray(actions)) continue;
    const allowed = actions.filter((action): action is Action => action === "read" || action === "write");
    if (allowed.length > 0) out[object as AuthObject] = [...new Set(allowed)];
  }
  return out;
}

/** 权限判定：administrator 全放行；member 需对应对象含所需动作。 */
export function canAccess(role: Role, permissions: Permissions, object: AuthObject, action: Action): boolean {
  if (role === "administrator") return true;
  if (action === "read") return Boolean(permissions[object]?.length);
  return Boolean(permissions[object]?.includes("write"));
}

export function userPublic(row: UserRow): {
  id: number;
  username: string;
  role: Role;
  permissions: Permissions;
} {
  return { id: row.id, username: row.username, role: row.role, permissions: parsePermissions(row.permissions) };
}

export async function findUserByUsername(db: D1Database, username: string): Promise<UserRow | null> {
  return queryOne<UserRow>(
    db,
    "SELECT id, username, password_hash, role, permissions, token_version FROM users WHERE username = ? AND archived_at IS NULL",
    [username],
  );
}

export async function countUsers(db: D1Database): Promise<number> {
  const row = await queryOne<{ n: number }>(db, "SELECT COUNT(*) AS n FROM users WHERE archived_at IS NULL");
  return Number(row?.n ?? 0);
}

/** 活跃管理员数：决定是否保留 env 单管理员回退（member 测试账号不得挡住 bootstrap）。 */
export async function countAdministrators(db: D1Database): Promise<number> {
  const row = await queryOne<{ n: number }>(
    db,
    "SELECT COUNT(*) AS n FROM users WHERE archived_at IS NULL AND role = 'administrator'",
  );
  return Number(row?.n ?? 0);
}

// ---- #468 API keys（用户级凭据）----
// 说明：users 表暂无 language/time_zone/api_keys 列，也不新增 migration（本任务禁区）。
// API keys 存 D1 `user_api_keys` 表（DDL 见 we5-report.md，交 lead 评估后单独迁移）；
// 生产在 lead 落表前，管理端点返回明确「存储未就绪」503，列表 api_key_count 回落 0，
// 不阻断既有 Users 页面。哈希存储：仅存 sha256 摘要 + 展示前缀，明文只在创建时返回一次。
export type ApiKeyStatus = "active" | "revoked";

export interface ApiKeyRow {
  id: number;
  user_id: number;
  name: string;
  key_hash: string;
  key_prefix: string;
  status: ApiKeyStatus;
  created_at: string;
  revoked_at: string | null;
}

export interface ApiKeyPublic {
  id: number;
  name: string;
  keyPrefix: string;
  status: ApiKeyStatus;
  createdAt: string;
  revokedAt: string | null;
}

export function apiKeyPublic(row: ApiKeyRow): ApiKeyPublic {
  return {
    id: row.id,
    name: row.name,
    keyPrefix: row.key_prefix,
    status: row.status,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
  };
}

/** sha256 十六进制摘要：用于存储（验证时对同一串再次摘要，明文不入库）。 */
export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const KEY_ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/** 生成随机 API key。返回 { raw, hash, prefix }；raw 仅在创建响应中出现一次。 */
export async function generateApiKey(): Promise<{ raw: string; hash: string; prefix: string }> {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const raw = Array.from(bytes, (b) => KEY_ALPHABET[b % KEY_ALPHABET.length]).join("");
  const hash = await sha256Hex(raw);
  return { raw, hash, prefix: `…${raw.slice(0, 8)}` };
}
