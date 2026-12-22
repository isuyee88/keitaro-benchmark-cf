/**
 * @module web/src/pages/users/UsersFilterBar
 * Compact username search, role filter, live match count, and one-click Clear (N) bar for Users.
 */
import { Button, NativeSelect, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";

export type UserRoleFilter = "" | "administrator" | "member";

export interface UsersFilterBarProps {
  query: string;
  roleFilter: UserRoleFilter;
  shownCount: number;
  totalCount: number;
  onQueryChange: (value: string) => void;
  onRoleFilterChange: (value: UserRoleFilter) => void;
  onClear: () => void;
}

export function filterUserRows<
  T extends
    | { kind: "environment-admin"; admin: { username: string; role?: string } }
    | { kind: "user"; user: { username: string; role?: string } },
>(rows: T[], query: string, roleFilter: UserRoleFilter): T[] {
  const q = query.trim().toLowerCase();
  if (!q && !roleFilter) return rows;
  return rows.filter((row) => {
    const username = row.kind === "environment-admin" ? row.admin.username : row.user.username;
    const role = (row.kind === "environment-admin" ? row.admin.role : row.user.role) ?? "administrator";
    if (roleFilter && role !== roleFilter) return false;
    if (q && !username.toLowerCase().includes(q)) return false;
    return true;
  });
}

export default function UsersFilterBar({
  query,
  roleFilter,
  shownCount,
  totalCount,
  onQueryChange,
  onRoleFilterChange,
  onClear,
}: UsersFilterBarProps) {
  const { t } = useTranslation();
  const activeCount = (query.trim() ? 1 : 0) + (roleFilter ? 1 : 0);

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="users-filter-bar">
      <NativeSelect
        aria-label={t("users.filter.roleAria", { defaultValue: "Filter by role" })}
        className="w-full sm:w-[160px]"
        size="xs"
        data-testid="users-role-filter"
        value={roleFilter}
        onChange={(e) => onRoleFilterChange(e.currentTarget.value as UserRoleFilter)}
        data={[
          { value: "", label: t("users.filter.allRoles", { defaultValue: "All roles" }) },
          { value: "administrator", label: t("users.role.administrator", { defaultValue: "Administrator" }) },
          { value: "member", label: t("users.role.member", { defaultValue: "Member" }) },
        ]}
      />
      <TextInput
        aria-label={t("users.filter.searchAria", { defaultValue: "Search users" })}
        className="w-full sm:w-[240px]"
        size="xs"
        data-testid="users-search"
        placeholder={t("users.filter.searchPlaceholder", { defaultValue: "Search by username…" })}
        value={query}
        onChange={(e) => onQueryChange(e.currentTarget.value)}
      />
      {activeCount > 0 && (
        <>
          <Button type="button" variant="subtle" size="xs" data-testid="users-filters-clear" onClick={onClear}>
            {t("common.clear", { defaultValue: "Clear" })} <span className="tabular-nums">({activeCount})</span>
          </Button>
          <span className="ml-auto text-xs tabular-nums text-[var(--tc-muted)]" data-testid="users-filter-count">
            {shownCount} / {totalCount}
          </span>
        </>
      )}
    </div>
  );
}
