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

export async function archiveUser(id: number): Promise<void> {
  await apiFetch<{ ok: true }>(`/api/admin/users/${id}`, { method: "DELETE" });
}
