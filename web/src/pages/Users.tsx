// Users.tsx —— #70 多用户：列表 + 新建/编辑（Account/Access）+ 逐对象权限矩阵。
// #468：新增 Language / Time zone / API keys 列；行内 API key 管理（ApiKeysModal）。
// 仅 administrator 可 Create/Manage；member 只读列表（后端 403 会兜底）。
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { DataTableColumn } from "mantine-datatable";

import TcDataTable from "../components/TcDataTable";
import Modal from "../components/Modal";
import ConfirmDialog from "../components/ConfirmDialog";
import { useMe } from "../lib/use-me";
import {
  AUTH_OBJECTS,
  archiveUser,
  createUser,
  fetchUsers,
  updateUser,
  type EnvironmentAdmin,
  type PermissionMap,
  type User,
} from "../lib/users";
import ApiKeysModal from "./users/ApiKeysModal";

type EditorState = { user: User | null } | null;
type ApiKeyModalState = { user: User } | null;

const ROLE_LABEL: Record<User["role"], string> = { member: "Member", administrator: "Administrator" };
const ACTION_KEYS = ["read", "write"] as const;

/** 表格行：环境账号登录（无权限矩阵、不可编辑）或常规用户。 */
type TableRow = { kind: "environment-admin"; admin: EnvironmentAdmin } | { kind: "user"; user: User };

export default function Users() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { me, loaded: meLoaded } = useMe();
  const users = useQuery({ queryKey: ["users"], queryFn: fetchUsers, retry: false });
  const isAdmin = meLoaded && me?.role === "administrator";
  const [editor, setEditor] = useState<EditorState>(null);
  const [apiKeyModal, setApiKeyModal] = useState<ApiKeyModalState>(null);
  const [pendingArchive, setPendingArchive] = useState<User | null>(null);
  const [archivingId, setArchivingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["users"] });

  const archive = useMutation({
    mutationFn: async (id: number) => {
      setArchivingId(id);
      await archiveUser(id);
    },
    onSuccess: () => {
      setArchivingId(null);
      setPendingArchive(null);
      void refresh();
    },
    onError: (e) => {
      setArchivingId(null);
      setPendingArchive(null);
      setError((e as Error).message);
    },
  });

  const rows: TableRow[] = [];
  if (users.data?.environmentAdmin) {
    rows.push({ kind: "environment-admin", admin: users.data.environmentAdmin });
  }
  for (const user of users.data?.users ?? []) {
    rows.push({ kind: "user", user });
  }

  if (!meLoaded || users.isLoading) return <section data-testid="users-page">Loading…</section>;
  if (users.error) {
    return (
      <section data-testid="users-page">
        <h1 className="page-title">{t("pageTitle.users", "Users")}</h1>
        <p role="alert" className="mt-3 text-sm text-[var(--tc-neg)]">
          Load failed: {(users.error as Error).message}
        </p>
      </section>
    );
  }

  return (
    <section data-testid="users-page">
      <h1 className="page-title">{t("pageTitle.users", "Users")}</h1>

      {isAdmin && (
        <button
          type="button"
          className="tc-btn tc-btn-primary mt-2"
          data-testid="user-create"
          onClick={() => setEditor({ user: null })}
        >
          Create
        </button>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-[var(--tc-neg)]">
          {error}
        </p>
      )}

      <div className="mt-3 overflow-x-auto border-y border-[var(--tc-border)]" data-testid="users-table">
        <TcDataTable<TableRow>
          rows={rows}
          getKey={(row) => (row.kind === "environment-admin" ? "environment-admin" : String(row.user.id))}
          emptyText="No data"
          resizableColumns
          storeColumnsKey="users.columns.v1"
          columnToggleKey="users.columns-visible.v1"
          columns={
            [
              {
                accessor: "username",
                title: "Username",
                render: (row) =>
                  row.kind === "environment-admin" ? (
                    row.admin.username
                  ) : (
                    <span className="text-[var(--tc-link)]">{row.user.username}</span>
                  ),
              },
              {
                accessor: "role",
                title: "Role",
                render: (row) =>
                  ROLE_LABEL[(row.kind === "environment-admin" ? row.admin.role : row.user.role) ?? "administrator"],
              },
              {
                accessor: "language",
                title: t("users.columns.language", "Language"),
                sortable: false,
                render: (row) =>
                  row.kind === "environment-admin" ? (
                    <span className="text-xs text-[var(--tc-muted)]">—</span>
                  ) : (
                    <span className="text-xs text-[var(--tc-muted)]">{row.user.language ?? "—"}</span>
                  ),
              },
              {
                accessor: "timeZone",
                title: t("users.columns.timeZone", "Time zone"),
                sortable: false,
                render: (row) =>
                  row.kind === "environment-admin" ? (
                    <span className="text-xs text-[var(--tc-muted)]">—</span>
                  ) : (
                    <span className="text-xs text-[var(--tc-muted)]">{row.user.timeZone ?? "—"}</span>
                  ),
              },
              {
                accessor: "apiKeys",
                title: t("users.columns.apiKeys", "API keys"),
                sortable: false,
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
                        <button
                          type="button"
                          className="tc-link"
                          onClick={() => setApiKeyModal({ user: row.user })}
                          data-testid={`manage-api-keys-${row.user.id}`}
                        >
                          {t("users.apiKeys.manage", "Manage")}
                        </button>
                      )}
                    </div>
                  ),
              },
              {
                accessor: "access",
                title: "Access",
                render: (row) => {
                  const isAdmin = row.kind === "environment-admin" || row.user.role === "administrator";
                  return (
                    <span className="text-xs text-[var(--tc-muted)]">
                      {isAdmin
                        ? "All objects (read/write)"
                        : `${
                            Object.entries(row.user.permissions ?? {})
                              .map(([obj, actions]) => `${label(obj)}:${actions.join("/")}`)
                              .join(", ") || "—"
                          }`}
                    </span>
                  );
                },
              },
              {
                accessor: "__actions",
                title: "Actions",
                render: (row) =>
                  row.kind === "environment-admin" ? (
                    <span className="text-xs text-[var(--tc-muted)]">
                      Environment account. Create an administrator to manage it here.
                    </span>
                  ) : isAdmin ? (
                    <div className="flex gap-2">
                      <button type="button" className="tc-link" onClick={() => setEditor({ user: row.user })}>
                        Edit
                      </button>
                      {row.user.role !== "administrator" && (
                        <button
                          type="button"
                          className="tc-btn tc-btn-danger"
                          disabled={archivingId === row.user.id}
                          onClick={() => {
                            if (archive.isPending) return;
                            setError(null);
                            setPendingArchive(row.user);
                          }}
                        >
                          {archivingId === row.user.id ? "…" : "Archive"}
                        </button>
                      )}
                    </div>
                  ) : null,
              },
            ] satisfies DataTableColumn<TableRow>[]
          }
        />
      </div>

      {editor && (
        <EditorModal
          isNew={!editor.user}
          firstUser={!editor.user && (users.data?.users.length ?? 0) === 0}
          user={editor.user}
          isAdmin={isAdmin}
          onClose={() => setEditor(null)}
          onSave={async (payload) => {
            setError(null);
            if (editor.user) await updateUser(editor.user.id, payload);
            else await createUser(payload);
            setEditor(null);
            await refresh();
          }}
        />
      )}

      {apiKeyModal && (
        <ApiKeysModal
          userId={apiKeyModal.user.id}
          username={apiKeyModal.user.username}
          onClose={() => setApiKeyModal(null)}
        />
      )}
      <ConfirmDialog
        open={pendingArchive !== null}
        title="Archive user"
        message={
          pendingArchive
            ? `Archive user "${pendingArchive.username}"? They will immediately lose access to the platform.`
            : ""
        }
        confirmLabel="Archive"
        tone="danger"
        busy={archive.isPending}
        onCancel={() => setPendingArchive(null)}
        onConfirm={() => {
          if (pendingArchive) archive.mutate(pendingArchive.id);
        }}
      />
    </section>
  );
}

function label(obj: string): string {
  return obj.charAt(0).toUpperCase() + obj.slice(1);
}

function EditorModal({
  isNew,
  firstUser = false,
  user,
  isAdmin,
  onClose,
  onSave,
}: {
  isNew: boolean;
  /** No table user yet: the first saved user replaces the environment login, so it must be an administrator. */
  firstUser?: boolean;
  user: User | null;
  isAdmin: boolean;
  onClose: () => void;
  onSave: (payload: {
    username: string;
    password?: string;
    role: User["role"];
    permissions: PermissionMap;
  }) => Promise<void>;
}) {
  const [username, setUsername] = useState(user?.username ?? "");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<User["role"]>(user?.role ?? (firstUser ? "administrator" : "member"));
  const [permissions, setPermissions] = useState<PermissionMap>(structuredClone(user?.permissions ?? {}));
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (!isAdmin) return null;

  const toggle = (object: (typeof AUTH_OBJECTS)[number], action: "read" | "write") => {
    setPermissions((cur) => {
      const next = { ...cur };
      const current = new Set(next[object] ?? []);
      if (current.has(action)) current.delete(action);
      else current.add(action);
      const list = [...current] as Array<"read" | "write">;
      if (list.length === 0) delete next[object];
      else next[object] = list;
      return next;
    });
  };

  const submit = async () => {
    if (submitting) return;
    if (!username.trim()) return setFormError("Username required");
    if ((isNew || password.length > 0) && password.length < 8) {
      return setFormError("Password required (min 8 chars)");
    }
    setFormError(null);
    setSubmitting(true);
    try {
      await onSave({ username: username.trim(), ...(password ? { password } : {}), role, permissions });
    } catch (e: unknown) {
      setFormError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal title={isNew ? "New user" : `Edit ${user?.username}`} width={800} onClose={onClose}>
      <div data-testid="user-editor">
        {formError && (
          <p role="alert" className="mb-2 text-sm text-[var(--tc-neg)]">
            {formError}
          </p>
        )}

        <fieldset className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <legend className="text-xs text-[var(--tc-muted)]">Account (Account)</legend>
          <label className="block text-sm">
            <span className="text-[var(--tc-muted)]">Username</span>
            <input
              className="tc-input mt-1 w-full"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              data-testid="user-username"
            />
          </label>
          <label className="block text-sm">
            <span className="text-[var(--tc-muted)]">Password ({isNew ? "required" : "blank = keep"})</span>
            <input
              className="tc-input mt-1 w-full"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              data-testid="user-password"
            />
          </label>
          <label className="block text-sm">
            <span className="text-[var(--tc-muted)]">Role</span>
            <select
              className="tc-input mt-1 w-full"
              value={role}
              onChange={(e) => setRole(e.target.value as User["role"])}
              data-testid="user-role"
            >
              <option value="member">Member</option>
              <option value="administrator">Administrator</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="text-[var(--tc-muted)]">Language</span>
            <input className="tc-input mt-1 w-full" value="English" disabled />
          </label>
        </fieldset>

        <fieldset className="mb-4">
          <legend className="text-xs text-[var(--tc-muted)]">Access (per-object permissions)</legend>
          <div className="mt-2">
            <TcDataTable
              rows={[...AUTH_OBJECTS]}
              getKey={(object) => object}
              emptyText="No permission objects"
              columns={[
                {
                  accessor: "object",
                  title: "Object",
                  render: (object) => <span className="text-sm">{label(object)}</span>,
                },
                ...ACTION_KEYS.map((action) => ({
                  accessor: action,
                  title: action === "read" ? "Read" : "Write",
                  width: 64,
                  textAlign: "center" as const,
                  render: (object: (typeof AUTH_OBJECTS)[number]) => {
                    const actions = new Set(permissions[object] ?? []);
                    return (
                      <input
                        type="checkbox"
                        aria-label={`${object} ${action}`}
                        disabled={role === "administrator"}
                        checked={role === "administrator" ? true : actions.has(action)}
                        onChange={() => toggle(object, action)}
                      />
                    );
                  },
                })),
              ]}
            />
          </div>
          {role === "administrator" && (
            <p className="mt-1 text-xs text-[var(--tc-muted)]">Administrator has full read/write on all objects.</p>
          )}
        </fieldset>

        <div className="flex justify-end gap-2">
          <button type="button" className="tc-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="tc-btn tc-btn-primary"
            disabled={submitting}
            onClick={() => void submit()}
            data-testid="user-save"
          >
            {submitting ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
