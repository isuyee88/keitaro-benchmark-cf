// lib/users.ts —— #70 用户管理 web API + 权限对象清单。
import { apiFetch } from "./api";

/** 权限矩阵对象：8 实体 + Reports/Settings/Maintenance（与 src/lib/users.ts 一致）。 */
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
] as const;
export type AuthObject = (typeof AUTH_OBJECTS)[number];
export type PermissionMap = Partial<Record<AuthObject, Array<"read" | "write">>>;

export interface User {
  id: number;
  username: string;
  role: "member" | "administrator";
  permissions: PermissionMap;
  /** #468：该用户活跃 API key 数量（存储未就绪时后端给 0）。 */
  apiKeyCount?: number;
  language?: string | null;
  timeZone?: string | null;
}

export interface ApiKey {
  id: number;
  name: string;
  keyPrefix: string;
  status: "active" | "revoked";
  createdAt: string;
  revokedAt: string | null;
}

/** #468：列表某个用户的 API keys。 */
export async function fetchApiKeys(userId: number): Promise<ApiKey[]> {
  const body = await apiFetch<{ ok: true; apiKeys: ApiKey[] }>(`/api/admin/users/${userId}/api-keys`);
  return body.apiKeys;
}

/** #468：创建 API key，服务端仅返回一次明文 `raw`。 */
export async function createApiKey(userId: number, name: string): Promise<{ apiKey: ApiKey; raw: string }> {
  return apiFetch<{ ok: true; apiKey: ApiKey; raw: string }>(`/api/admin/users/${userId}/api-keys`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
}

/** #468：撤销 API key。 */
export async function revokeApiKey(userId: number, keyId: number): Promise<void> {
  await apiFetch<{ ok: true }>(`/api/admin/users/${userId}/api-keys/${keyId}/revoke`, { method: "POST" });
}

export interface UserInput {
  username: string;
  password?: string;
  role: "member" | "administrator";
  permissions: PermissionMap;
}

/** Active login fallback while the users table is empty (ADMIN_USERNAME env account). */
export interface EnvironmentAdmin {
  username: string;
  role: "administrator";
}

export interface UserList {
  users: User[];
  environmentAdmin: EnvironmentAdmin | null;
}

export async function fetchUsers(): Promise<UserList> {
  const body = await apiFetch<{ ok: true; users: User[]; environmentAdmin?: EnvironmentAdmin | null }>(
    "/api/admin/users",
  );
  return { users: body.users, environmentAdmin: body.environmentAdmin ?? null };
}

export async function createUser(input: UserInput): Promise<User> {
  const body = await apiFetch<{ ok: true; user: User }>("/api/admin/users", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  return body.user;
}

export async function updateUser(id: number, input: Partial<UserInput>): Promise<User> {
  const body = await apiFetch<{ ok: true; user: User }>(`/api/admin/users/${id}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  return body.user;
}

export async function resetUserPassword(id: number, password: string, confirmPassword: string): Promise<User> {
  const body = await apiFetch<{ ok: true; user: User }>(`/api/admin/users/${id}/password`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password, confirmPassword }),
  });
  return body.user;
}

export async function archiveUser(id: number): Promise<void> {
  await apiFetch<{ ok: true }>(`/api/admin/users/${id}`, { method: "DELETE" });
}
