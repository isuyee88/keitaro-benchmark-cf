// Users.tsx —— #70 多用户：列表 + 新建/编辑（Account/Access）+ 逐对象权限矩阵。
// #468：新增 Language / Time zone / API keys 列；行内 API key 管理（ApiKeysModal）。
// 仅 administrator 可 Create/Manage；member 只读列表（后端 403 会兜底）。
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { NativeSelect } from "@mantine/core";
import type { DataTableColumn } from "mantine-datatable";
import { useBlocker } from "react-router";

import TcDataTable from "../components/TcDataTable";
import Modal from "../components/Modal";
import ConfirmDialog from "../components/ConfirmDialog";
import { DialogDepth } from "../lib/dialog-layer";
import { useMe } from "../lib/use-me";
import { normalizePermissions, permissionMapEqual, togglePermission } from "../lib/user-permissions";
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
  const { me, loaded: meLoaded, error: meError, refetch: refetchMe } = useMe();
  const users = useQuery({ queryKey: ["users"], queryFn: fetchUsers, retry: false });
  const isAdmin = meLoaded && me?.role === "administrator";
  const [editor, setEditor] = useState<EditorState>(null);
  const [editorDirty, setEditorDirty] = useState(false);
  const [apiKeyModal, setApiKeyModal] = useState<ApiKeyModalState>(null);
  const [pendingArchive, setPendingArchive] = useState<User | null>(null);
  const [archivingId, setArchivingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  // F-INT-05：编辑器有未保存变更时，路由离开（浏览器后退/程序化导航）需确认；页面关闭由编辑器 beforeunload 兜底。
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => editorDirty && currentLocation.pathname !== nextLocation.pathname,
  );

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

  const closeEditor = () => {
    setEditor(null);
    setEditorDirty(false);
  };

  if (!meLoaded && meError) {
    return (
      <section data-testid="users-page">
        <h1 className="page-title">{t("pageTitle.users", "Users")}</h1>
        <div role="alert" className="mt-3 text-sm text-[var(--tc-neg)]">
          <p>Failed to load your session: {(meError as Error).message}</p>
          <button
            type="button"
            className="tc-link mt-2 font-medium"
            data-testid="users-session-retry"
            onClick={() => void refetchMe()}
          >
            Retry
          </button>
        </div>
      </section>
    );
  }
  if (!meLoaded || (users.isLoading && !users.data))
    return (
      <section data-testid="users-page">
        <h1 className="page-title">{t("pageTitle.users", "Users")}</h1>
        <p className="mt-3 text-sm text-[var(--tc-muted)]">Loading…</p>
      </section>
    );
  if (users.error) {
    return (
      <section data-testid="users-page">
        <h1 className="page-title">{t("pageTitle.users", "Users")}</h1>
        <div role="alert" className="mt-3 text-sm text-[var(--tc-neg)]">
          <p>Load failed: {(users.error as Error).message}</p>
          <button
            type="button"
            className="tc-link mt-2 font-medium disabled:opacity-50"
            data-testid="users-retry"
            disabled={users.isFetching}
            onClick={() => void users.refetch()}
          >
            {users.isFetching ? "Retrying…" : "Retry"}
          </button>
        </div>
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
          onDirtyChange={setEditorDirty}
          onClose={closeEditor}
          onSave={async (payload) => {
            setError(null);
            if (editor.user) await updateUser(editor.user.id, payload);
            else await createUser(payload);
            closeEditor();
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
      {/* 编辑器 Modal 打开时 blocker 弹窗必须叠在其上（编辑器 depth=1）：显式提升一层。 */}
      <DialogDepth value={1}>
        <ConfirmDialog
          open={blocker.state === "blocked"}
          title="Unsaved changes"
          message="Leave this page and discard unsaved user changes?"
          confirmLabel="Discard changes"
          tone="danger"
          onCancel={() => {
            if (blocker.state === "blocked") blocker.reset();
          }}
          onConfirm={() => {
            if (blocker.state === "blocked") blocker.proceed();
          }}
        />
      </DialogDepth>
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
  onDirtyChange,
  onClose,
  onSave,
}: {
  isNew: boolean;
  /** No table user yet: the first saved user replaces the environment login, so it must be an administrator. */
  firstUser?: boolean;
  user: User | null;
  isAdmin: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onClose: () => void;
  onSave: (payload: {
    username: string;
    password?: string;
    role: User["role"];
    permissions: PermissionMap;
  }) => Promise<void>;
}) {
  const [initial] = useState(() => ({
    username: user?.username ?? "",
    role: (user?.role ?? (firstUser ? "administrator" : "member")) as User["role"],
    permissions: normalizePermissions(user?.permissions ?? {}),
  }));
  const [username, setUsername] = useState(initial.username);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [role, setRole] = useState<User["role"]>(initial.role);
  const [permissions, setPermissions] = useState<PermissionMap>(initial.permissions);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const dirty =
    username !== initial.username ||
    password.length > 0 ||
    role !== initial.role ||
    !permissionMapEqual(permissions, initial.permissions);

  // 提升给 Users 页面：路由 blocker 与 Modal 关闭确认共用同一 dirty 判定。
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  // 浏览器刷新/关闭/直达外链时无法用路由 blocker 拦截，beforeunload 兜底。
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  if (!isAdmin) return null;

  const toggle = (object: (typeof AUTH_OBJECTS)[number], action: "read" | "write") =>
    setPermissions((cur) => togglePermission(cur, object, action));

  const requestClose = () => {
    if (submitting) return;
    if (dirty) setConfirmDiscard(true);
    else onClose();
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
    <Modal title={isNew ? "New user" : `Edit ${user?.username}`} width={800} onClose={requestClose}>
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
              disabled={submitting}
              data-testid="user-username"
            />
          </label>
          <div className="block text-sm">
            <label htmlFor="user-password" className="text-[var(--tc-muted)]">
              Password ({isNew ? "required" : "blank = keep"})
            </label>
            <span className="relative mt-1 block">
              <input
                id="user-password"
                className="tc-input w-full pr-28"
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={submitting}
                data-testid="user-password"
              />
              <button
                type="button"
                aria-label={showPassword ? "Hide password" : "Show password"}
                aria-pressed={showPassword}
                aria-controls="user-password"
                onClick={() => setShowPassword((visible) => !visible)}
                disabled={submitting}
                data-testid="user-password-toggle"
                className="absolute inset-y-0 right-0 px-3 text-sm font-medium text-[var(--tc-link)] hover:underline disabled:cursor-not-allowed disabled:opacity-50"
              >
                {showPassword ? "Hide password" : "Show password"}
              </button>
            </span>
          </div>
          <NativeSelect
            label="Role"
            value={role}
            onChange={(e) => setRole(e.currentTarget.value as User["role"])}
            disabled={submitting}
            data-testid="user-role"
            data={[
              { value: "member", label: "Member" },
              { value: "administrator", label: "Administrator" },
            ]}
          />
          <div className="block text-sm">
            <label htmlFor="user-language" className="text-[var(--tc-muted)]">
              Language
            </label>
            <input
              id="user-language"
              className="tc-input mt-1 w-full"
              value="English"
              disabled
              aria-describedby="user-language-hint"
            />
            <span id="user-language-hint" className="mt-1 block text-xs text-[var(--tc-text-muted)]">
              Read-only: language and time zone cannot be edited from the admin yet.
            </span>
          </div>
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
                        disabled={submitting || role === "administrator"}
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
          {role !== "administrator" && (
            <p className="mt-1 text-xs text-[var(--tc-muted)]">Write access includes read access.</p>
          )}
        </fieldset>

        <div className="flex justify-end gap-2">
          <button type="button" className="tc-btn" onClick={requestClose} disabled={submitting}>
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
        <ConfirmDialog
          open={confirmDiscard}
          title="Discard unsaved changes?"
          message="You have unsaved user changes. Discard them and close the editor?"
          confirmLabel="Discard"
          cancelLabel="Keep editing"
          tone="danger"
          onCancel={() => setConfirmDiscard(false)}
          onConfirm={() => {
            setConfirmDiscard(false);
            onClose();
          }}
        />
      </div>
    </Modal>
  );
}
