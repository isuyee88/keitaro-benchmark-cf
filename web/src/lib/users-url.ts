/**
 * @module web/src/lib/users-url
 * #1956 PR-2: URL SearchParams state sync for Users page (`q` and `role`).
 */
import type { UserRoleFilter } from "../pages/users/UsersFilterBar";

export interface UsersFilterUrlState {
  q: string;
  role: UserRoleFilter;
}

const VALID_ROLES = new Set<UserRoleFilter>(["", "administrator", "member"]);

/** Parse `q` and `role` from URLSearchParams; unknown roles fall back to `""`. */
export function parseUsersSearchParams(params: URLSearchParams): UsersFilterUrlState {
  const q = params.get("q") ?? "";
  const rawRole = (params.get("role") ?? "").trim().toLowerCase() as UserRoleFilter;
  const role: UserRoleFilter = VALID_ROLES.has(rawRole) ? rawRole : "";
  return { q, role };
}

/** Merge updated filter fields into a cloned URLSearchParams, preserving unrelated query keys. */
export function buildUsersSearchParams(current: URLSearchParams, patch: Partial<UsersFilterUrlState>): URLSearchParams {
  const next = new URLSearchParams(current);
  const resolved: UsersFilterUrlState = {
    ...parseUsersSearchParams(current),
    ...patch,
  };
  if (resolved.q.trim()) next.set("q", resolved.q);
  else next.delete("q");
  if (resolved.role && VALID_ROLES.has(resolved.role)) next.set("role", resolved.role);
  else next.delete("role");
  return next;
}
