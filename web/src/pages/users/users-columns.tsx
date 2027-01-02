/**
 * @module web/src/pages/users/users-columns
 * #1956 PR-2: Column definitions extracted from Users.tsx to keep Users.tsx <= 400 lines.
 */
import { Button } from "@mantine/core";
import type { DataTableColumn } from "mantine-datatable";
import type { TFunction } from "i18next";

import type { EnvironmentAdmin, User } from "../../lib/users";

export type SortableUserFields = {
  username: string;
  role: string;
  language: string;
  timeZone: string;
  apiKeys: number;
  access: string;
};

/** 表格行：环境账号登录（无权限矩阵、不可编辑）或常规用户，附带扁平排序字段供 TcDataTable 排序。 */
export type UserTableRow =
  | ({ kind: "environment-admin"; admin: EnvironmentAdmin } & SortableUserFields)
  | ({ kind: "user"; user: User } & SortableUserFields);

export interface UserColumnsHandlers {
  t: TFunction;
  isAdmin: boolean;
  archivingId: number | null;
  archivePending: boolean;
  roleLabel: (role: User["role"] | undefined) => string;
  onEdit: (user: User) => void;
  onManageApiKeys: (user: User) => void;
  onResetPassword: (user: User) => void;
  onRequestArchive: (user: User) => void;
}

function UserRowActions({ row, handlers }: { row: UserTableRow; handlers: UserColumnsHandlers }) {
  const { t, isAdmin, archivingId, archivePending, onEdit, onResetPassword, onRequestArchive } = handlers;
  if (row.kind === "environment-admin") {
    return (
      <span className="text-xs text-[var(--tc-muted)]">
        {t("users.envAccountHint", {
          defaultValue: "Environment account. Create an administrator to manage it here.",
        })}
      </span>
    );
  }
  if (!isAdmin) return null;
  return (
    <div className="flex gap-2">
      <Button variant="subtle" size="compact-xs" onClick={() => onEdit(row.user)}>
        {t("common.edit", { defaultValue: "Edit" })}
      </Button>
      <Button
        variant="subtle"
        size="compact-xs"
        onClick={() => onResetPassword(row.user)}
        data-testid={`reset-password-${row.user.id}`}
      >
        {t("users.resetPassword.action", { defaultValue: "Reset password" })}
      </Button>
      {row.user.role !== "administrator" && (
        <Button
          type="button"
          variant="light"
          color="red"
          disabled={archivingId === row.user.id}
          onClick={() => {
            if (!archivePending) onRequestArchive(row.user);
          }}
        >
          {archivingId === row.user.id ? "…" : t("users.archive", { defaultValue: "Archive" })}
        </Button>
      )}
    </div>
  );
}

export function buildUserColumns(handlers: UserColumnsHandlers): DataTableColumn<UserTableRow>[] {
  const { t, isAdmin, roleLabel, onManageApiKeys } = handlers;
  return [
    {
      accessor: "username",
      title: t("users.columns.username", { defaultValue: "Username" }),
      render: (row) =>
        row.kind === "environment-admin" ? (
          row.admin.username
        ) : (
          <span className="text-[var(--tc-link)]">{row.user.username}</span>
        ),
    },
    {
      accessor: "role",
      title: t("users.columns.role", { defaultValue: "Role" }),
      render: (row) =>
        roleLabel((row.kind === "environment-admin" ? row.admin.role : row.user.role) ?? "administrator"),
    },
    {
      accessor: "language",
      title: t("users.columns.language", "Language"),
      render: (row) => (
        <span className="text-xs text-[var(--tc-muted)]">
          {row.kind === "environment-admin" ? "—" : (row.user.language ?? "—")}
        </span>
      ),
    },
    {
      accessor: "timeZone",
      title: t("users.columns.timeZone", "Time zone"),
      render: (row) => (
        <span className="text-xs text-[var(--tc-muted)]">
          {row.kind === "environment-admin" ? "—" : (row.user.timeZone ?? "—")}
        </span>
      ),
    },
    {
      accessor: "apiKeys",
      title: t("users.columns.apiKeys", "API keys"),
      render: (row) =>
        row.kind === "environment-admin" ? (
          <span className="text-xs text-[var(--tc-muted)]">—</span>
        ) : (
          <div className="flex items-center gap-2">
            <span className="text-xs text-[var(--tc-muted)]">
              {row.user.apiKeyCount && row.user.apiKeyCount > 0
                ? String(row.user.apiKeyCount)
                : t("users.apiKeys.noneShort", "无")}
            </span>
            {isAdmin && (
              <Button
                variant="subtle"
                size="compact-xs"
                onClick={() => onManageApiKeys(row.user)}
                data-testid={`manage-api-keys-${row.user.id}`}
              >
                {t("users.apiKeys.manage", "Manage")}
              </Button>
            )}
          </div>
        ),
    },
    {
      accessor: "access",
      title: t("users.columns.access", { defaultValue: "Access" }),
      render: (row) => <span className="text-xs text-[var(--tc-muted)]">{row.access}</span>,
    },
    {
      accessor: "__actions",
      title: t("users.columns.actions", { defaultValue: "Actions" }),
      render: (row) => <UserRowActions row={row} handlers={handlers} />,
    },
  ];
}
