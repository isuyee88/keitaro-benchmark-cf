/**
 * @module web/src/pages/Users
 * #70 多用户管理页：用户列表、新建/编辑（Account/Access）、逐对象权限矩阵与 API key 管理。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Checkbox, NativeSelect, TextInput } from "@mantine/core";
import type { DataTableColumn } from "mantine-datatable";
import { useBlocker, useSearchParams } from "react-router";

import TcDataTable from "../components/TcDataTable";
import Modal from "../components/Modal";
import ConfirmDialog from "../components/ConfirmDialog";
import PageHeader from "../components/PageHeader";
import { DialogDepth, closeIntent } from "../lib/dialog-layer";
import { safeErrorMessage } from "../lib/safe-error";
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
import ResetPasswordModal from "./users/ResetPasswordModal";
import UsersFilterBar, { filterUserRows, type UserRoleFilter } from "./users/UsersFilterBar";

type EditorState = { user: User | null } | null;
type ApiKeyModalState = { user: User } | null;

const ACTION_KEYS = ["read", "write"] as const;

type SortableUserFields = {
  username: string;
  role: string;
  language: string;
  timeZone: string;
  apiKeys: number;
  access: string;
};

/** 表格行：环境账号登录（无权限矩阵、不可编辑）或常规用户，附带扁平排序字段供 TcDataTable 排序。 */
type TableRow =
  | ({ kind: "environment-admin"; admin: EnvironmentAdmin } & SortableUserFields)
  | ({ kind: "user"; user: User } & SortableUserFields);

function parseRoleFilter(raw: string | null): UserRoleFilter {
  return raw === "administrator" || raw === "member" ? raw : "";
}

/** 多用户与权限管理页面。 */
export default function Users() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const roleLabel = (role: User["role"] | undefined) =>
    t(`users.role.${role ?? "administrator"}`, {
      defaultValue: (role ?? "administrator") === "administrator" ? "Administrator" : "Member",
    });
  const objectLabel = (obj: string) => t(`users.object.${obj}`, { defaultValue: label(obj) });
  const actionLabel = (action: "read" | "write") => t(`users.editor.${action}`, { defaultValue: label(action) });
  const queryClient = useQueryClient();
  const { me, loaded: meLoaded, error: meError, refetch: refetchMe } = useMe();
  const users = useQuery({ queryKey: ["users"], queryFn: fetchUsers, retry: false });
  const isAdmin = meLoaded && me?.role === "administrator";
  const [editor, setEditor] = useState<EditorState>(null);
  const [editorDirty, setEditorDirty] = useState(false);
  const [apiKeyModal, setApiKeyModal] = useState<ApiKeyModalState>(null);
  const [resetTarget, setResetTarget] = useState<User | null>(null);
  const [resetNotice, setResetNotice] = useState<string | null>(null);
  const [pendingArchive, setPendingArchive] = useState<User | null>(null);
  const [archivingId, setArchivingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const searchQuery = searchParams.get("q") ?? "";
  const roleFilter = parseRoleFilter(searchParams.get("role"));

  const updateFilterParams = useCallback(
    (nextQ: string, nextRole: UserRoleFilter) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (nextQ) next.set("q", nextQ);
          else next.delete("q");
          if (nextRole) next.set("role", nextRole);
          else next.delete("role");
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  const setSearchQuery = useCallback(
    (val: string) => updateFilterParams(val, roleFilter),
    [roleFilter, updateFilterParams],
  );
  const setRoleFilter = useCallback(
    (val: UserRoleFilter) => updateFilterParams(searchQuery, val),
    [searchQuery, updateFilterParams],
  );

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
      setError(safeErrorMessage(e));
    },
  });

  const formatAccessText = (user: User) => {
    if (user.role === "administrator") return t("users.allObjects", { defaultValue: "All objects (read/write)" });
    return (
      Object.entries(user.permissions ?? {})
        .map(([obj, actions]) => `${objectLabel(obj)}:${actions.map((action) => actionLabel(action)).join("/")}`)
        .join(", ") || "—"
    );
  };

  const rows: TableRow[] = [];
  if (users.data?.environmentAdmin) {
    const admin = users.data.environmentAdmin;
    rows.push({
      kind: "environment-admin",
      admin,
      username: admin.username,
      role: roleLabel(admin.role ?? "administrator"),
      language: "",
      timeZone: "",
      apiKeys: -1,
      access: t("users.allObjects", { defaultValue: "All objects (read/write)" }),
    });
  }
  for (const user of users.data?.users ?? []) {
    rows.push({
      kind: "user",
      user,
      username: user.username,
      role: roleLabel(user.role),
      language: user.language ?? "",
      timeZone: user.timeZone ?? "",
      apiKeys: user.apiKeyCount ?? 0,
      access: formatAccessText(user),
    });
  }
  const visibleRows = filterUserRows(rows, searchQuery, roleFilter) as TableRow[];

  const closeEditor = () => {
    setEditor(null);
    setEditorDirty(false);
  };

  if (!meLoaded && meError) {
    return (
      <section data-testid="users-page">
        <PageHeader title={t("pageTitle.users", "Users")} />
        <div role="alert" className="mt-3 text-sm text-[var(--tc-neg)]">
          <p>
            {t("users.sessionFailed", {
              message: (meError as Error).message,
              defaultValue: `Failed to load your session: ${(meError as Error).message}`,
            })}
          </p>
          <Button
            variant="subtle"
            size="compact-sm"
            mt="xs"
            data-testid="users-session-retry"
            onClick={() => void refetchMe()}
          >
            {t("users.retry", { defaultValue: "Retry" })}
          </Button>
        </div>
      </section>
    );
  }
  if (!meLoaded || (users.isLoading && !users.data))
    return (
      <section data-testid="users-page">
        <PageHeader title={t("pageTitle.users", "Users")} />
        <p className="mt-3 text-sm text-[var(--tc-muted)]">{t("users.loading", { defaultValue: "Loading…" })}</p>
      </section>
    );
  if (users.error) {
    return (
      <section data-testid="users-page">
        <PageHeader title={t("pageTitle.users", "Users")} />
        <div role="alert" className="mt-3 text-sm text-[var(--tc-neg)]">
          <p>
            {t("users.loadFailed", {
              message: (users.error as Error).message,
              defaultValue: `Load failed: ${(users.error as Error).message}`,
            })}
          </p>
          <Button
            variant="subtle"
            size="compact-sm"
            mt="xs"
            data-testid="users-retry"
            disabled={users.isFetching}
            onClick={() => void users.refetch()}
          >
            {users.isFetching
              ? t("users.retrying", { defaultValue: "Retrying…" })
              : t("users.retry", { defaultValue: "Retry" })}
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section data-testid="users-page">
      <PageHeader
        title={t("pageTitle.users", "Users")}
        actions={
          isAdmin ? (
            <Button type="button" data-testid="user-create" onClick={() => setEditor({ user: null })}>
              {t("common.create", { defaultValue: "Create" })}
            </Button>
          ) : undefined
        }
      />
      {error && (
        <p role="alert" className="mt-2 text-sm text-[var(--tc-neg)]">
          {error}
        </p>
      )}
      {resetNotice && (
        <p role="status" className="mt-2 text-sm text-[var(--tc-pos)]" data-testid="reset-password-notice">
          {resetNotice}
        </p>
      )}

      <UsersFilterBar
        query={searchQuery}
        roleFilter={roleFilter}
        shownCount={visibleRows.length}
        totalCount={rows.length}
        onQueryChange={setSearchQuery}
        onRoleFilterChange={setRoleFilter}
        onClear={() => updateFilterParams("", "")}
      />

      <div className="mt-3 overflow-x-auto border-y border-[var(--tc-border)]" data-testid="users-table">
        <TcDataTable<TableRow>
          rows={visibleRows}
          getKey={(row) => (row.kind === "environment-admin" ? "environment-admin" : String(row.user.id))}
          emptyText={t("common.noData", { defaultValue: "No data" })}
          resizableColumns
          storeColumnsKey="users.columns.v1"
          columnToggleKey="users.columns-visible.v1"
          columns={
            [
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
                          onClick={() => setApiKeyModal({ user: row.user })}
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
                render: (row) =>
                  row.kind === "environment-admin" ? (
                    <span className="text-xs text-[var(--tc-muted)]">
                      {t("users.envAccountHint", {
                        defaultValue: "Environment account. Create an administrator to manage it here.",
                      })}
                    </span>
                  ) : isAdmin ? (
                    <div className="flex gap-2">
                      <Button variant="subtle" size="compact-xs" onClick={() => setEditor({ user: row.user })}>
                        {t("common.edit", { defaultValue: "Edit" })}
                      </Button>
                      <Button
                        variant="subtle"
                        size="compact-xs"
                        onClick={() => {
                          setResetNotice(null);
                          setResetTarget(row.user);
                        }}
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
                            if (archive.isPending) return;
                            setError(null);
                            setPendingArchive(row.user);
                          }}
                        >
                          {archivingId === row.user.id ? "…" : t("users.archive", { defaultValue: "Archive" })}
                        </Button>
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
      {resetTarget && (
        <ResetPasswordModal
          userId={resetTarget.id}
          username={resetTarget.username}
          onClose={() => setResetTarget(null)}
          onSuccess={(name) => {
            setResetTarget(null);
            setResetNotice(
              t("users.resetPassword.success", {
                username: name,
                defaultValue: `Password reset for "${name}".`,
              }),
            );
            void refresh();
          }}
        />
      )}
      <ConfirmDialog
        open={pendingArchive !== null}
        title={t("users.archiveTitle", { defaultValue: "Archive user" })}
        message={
          pendingArchive
            ? t("users.archiveConfirm", {
                username: pendingArchive.username,
                defaultValue: `Archive user "${pendingArchive.username}"? They will immediately lose access to the platform.`,
              })
            : ""
        }
        confirmLabel={t("users.archive", { defaultValue: "Archive" })}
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
          title={t("users.leaveTitle", { defaultValue: "Unsaved changes" })}
          message={t("users.leaveMessage", { defaultValue: "Leave this page and discard unsaved user changes?" })}
          confirmLabel={t("users.leaveDiscard", { defaultValue: "Discard changes" })}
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
  const { t } = useTranslation();
  const objectLabel = (obj: string) => t(`users.object.${obj}`, { defaultValue: label(obj) });
  const roleLabel = (value: User["role"]) =>
    t(`users.role.${value}`, { defaultValue: value === "administrator" ? "Administrator" : "Member" });
  const actionLabel = (action: "read" | "write") => t(`users.editor.${action}`, { defaultValue: label(action) });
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
    const intent = closeIntent(submitting, dirty);
    if (intent === "ignore") return;
    if (intent === "confirm") {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  const submit = async () => {
    if (submitting) return;
    if (!username.trim())
      return setFormError(t("users.editor.usernameRequired", { defaultValue: "Username required" }));
    if ((isNew || password.length > 0) && password.length < 8) {
      return setFormError(t("users.editor.passwordRequired", { defaultValue: "Password required (min 8 chars)" }));
    }
    setFormError(null);
    setSubmitting(true);
    try {
      await onSave({ username: username.trim(), ...(password ? { password } : {}), role, permissions });
    } catch (e: unknown) {
      setFormError(safeErrorMessage(e));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={
        isNew
          ? t("users.editor.newTitle", { defaultValue: "New user" })
          : t("users.editor.editTitle", { username: user?.username ?? "", defaultValue: `Edit ${user?.username}` })
      }
      width={800}
      onClose={requestClose}
      closeDisabled={submitting}
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="default" onClick={requestClose} disabled={submitting}>
            {t("common.cancel", { defaultValue: "Cancel" })}
          </Button>
          <Button type="button" disabled={submitting} onClick={() => void submit()} data-testid="user-save">
            {submitting ? t("common.saving", { defaultValue: "Saving…" }) : t("common.save", { defaultValue: "Save" })}
          </Button>
        </div>
      }
    >
      <div data-testid="user-editor">
        {formError && (
          <p role="alert" className="mb-2 text-sm text-[var(--tc-neg)]">
            {formError}
          </p>
        )}

        <fieldset className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <legend className="text-xs text-[var(--tc-muted)]">
            {t("users.editor.account", { defaultValue: "Account" })}
          </legend>
          <TextInput
            label={t("users.editor.username", { defaultValue: "Username" })}
            value={username}
            onChange={(e) => setUsername(e.currentTarget.value)}
            disabled={submitting}
            data-testid="user-username"
          />
          <TextInput
            id="user-password"
            label={
              isNew
                ? t("users.editor.passwordRequiredLabel", { defaultValue: "Password (required)" })
                : t("users.editor.passwordKeepLabel", { defaultValue: "Password (blank = keep)" })
            }
            type={showPassword ? "text" : "password"}
            value={password}
            onChange={(e) => setPassword(e.currentTarget.value)}
            disabled={submitting}
            data-testid="user-password"
            rightSectionWidth={112}
            rightSection={
              <Button
                variant="subtle"
                size="compact-xs"
                aria-label={
                  showPassword
                    ? t("users.editor.hidePassword", { defaultValue: "Hide password" })
                    : t("users.editor.showPassword", { defaultValue: "Show password" })
                }
                aria-pressed={showPassword}
                aria-controls="user-password"
                onClick={() => setShowPassword((visible) => !visible)}
                disabled={submitting}
                data-testid="user-password-toggle"
              >
                {showPassword
                  ? t("users.editor.hidePassword", { defaultValue: "Hide password" })
                  : t("users.editor.showPassword", { defaultValue: "Show password" })}
              </Button>
            }
          />
          <NativeSelect
            label={t("users.editor.role", { defaultValue: "Role" })}
            value={role}
            onChange={(e) => setRole(e.currentTarget.value as User["role"])}
            disabled={submitting}
            data-testid="user-role"
            data={[
              { value: "member", label: roleLabel("member") },
              { value: "administrator", label: roleLabel("administrator") },
            ]}
          />
          <div className="block text-sm">
            <TextInput
              id="user-language"
              label={t("users.editor.language", { defaultValue: "Language" })}
              value={t("users.editor.languageEnglish", { defaultValue: "English" })}
              disabled
              aria-describedby="user-language-hint"
            />
            <span id="user-language-hint" className="mt-1 block text-xs text-[var(--tc-text-muted)]">
              {t("users.editor.languageReadonly", {
                defaultValue: "Read-only: language and time zone cannot be edited from the admin yet.",
              })}
            </span>
          </div>
        </fieldset>

        <fieldset className="mb-4">
          <legend className="text-xs text-[var(--tc-muted)]">
            {t("users.editor.access", { defaultValue: "Access (per-object permissions)" })}
          </legend>
          <div className="mt-2">
            <TcDataTable
              rows={[...AUTH_OBJECTS]}
              getKey={(object) => object}
              emptyText={t("users.editor.noObjects", { defaultValue: "No permission objects" })}
              columns={[
                {
                  accessor: "object",
                  title: t("users.editor.object", { defaultValue: "Object" }),
                  render: (object) => <span className="text-sm">{objectLabel(object)}</span>,
                },
                ...ACTION_KEYS.map((action) => ({
                  accessor: action,
                  title: actionLabel(action),
                  width: 64,
                  textAlign: "center" as const,
                  render: (object: (typeof AUTH_OBJECTS)[number]) => {
                    const actions = new Set(permissions[object] ?? []);
                    return (
                      <div className="flex justify-center">
                        <Checkbox
                          size="xs"
                          aria-label={`${objectLabel(object)} ${actionLabel(action)}`}
                          disabled={submitting || role === "administrator"}
                          checked={role === "administrator" ? true : actions.has(action)}
                          onChange={() => toggle(object, action)}
                        />
                      </div>
                    );
                  },
                })),
              ]}
            />
          </div>
          {role === "administrator" && (
            <p className="mt-1 text-xs text-[var(--tc-muted)]">
              {t("users.editor.adminHint", { defaultValue: "Administrator has full read/write on all objects." })}
            </p>
          )}
          {role !== "administrator" && (
            <p className="mt-1 text-xs text-[var(--tc-muted)]">
              {t("users.editor.writeIncludesRead", { defaultValue: "Write access includes read access." })}
            </p>
          )}
        </fieldset>

        <ConfirmDialog
          open={confirmDiscard}
          title={t("users.editor.discardTitle", { defaultValue: "Discard unsaved changes?" })}
          message={t("users.editor.discardMessage", {
            defaultValue: "You have unsaved user changes. Discard them and close the editor?",
          })}
          confirmLabel={t("users.editor.discard", { defaultValue: "Discard" })}
          cancelLabel={t("users.editor.keepEditing", { defaultValue: "Keep editing" })}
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
