/**
 * @module web/src/pages/Users
 * #70 多用户管理页：用户列表、新建/编辑（Account/Access）、逐对象权限矩阵与 API key 管理。\n */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@mantine/core";
import { useBlocker, useSearchParams } from "react-router";

import TcDataTable from "../components/TcDataTable";
import ConfirmDialog from "../components/ConfirmDialog";
import PageHeader from "../components/PageHeader";
import { DialogDepth } from "../lib/dialog-layer";
import { safeErrorMessage } from "../lib/safe-error";
import { useMe } from "../lib/use-me";
import { archiveUser, createUser, fetchUsers, updateUser, type User } from "../lib/users";
import ApiKeysModal from "./users/ApiKeysModal";
import ResetPasswordModal from "./users/ResetPasswordModal";
import UserEditorModal from "./users/UserEditorModal";
import UsersFilterBar, { filterUserRows, type UserRoleFilter } from "./users/UsersFilterBar";
import { buildUserColumns, type UserTableRow } from "./users/users-columns";
import { buildUsersSearchParams, parseUsersSearchParams } from "../lib/users-url";

type EditorState = { user: User | null } | null;
type ApiKeyModalState = { user: User } | null;

/** 多用户与权限管理页面。 */
export default function Users() {
  const { t } = useTranslation();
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
  const [searchParams, setSearchParams] = useSearchParams();
  const { q: searchQuery, role: roleFilter } = parseUsersSearchParams(searchParams);
  const setSearchQuery = (q: string) => setSearchParams(buildUsersSearchParams(searchParams, { q }), { replace: true });
  const setRoleFilter = (role: UserRoleFilter) =>
    setSearchParams(buildUsersSearchParams(searchParams, { role }), { replace: true });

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

  const rows: UserTableRow[] = [];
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
  const visibleRows = filterUserRows(rows, searchQuery, roleFilter) as UserTableRow[];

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
        onClear={() => setSearchParams(buildUsersSearchParams(searchParams, { q: "", role: "" }), { replace: true })}
      />

      <div className="mt-3 border-y border-[var(--tc-border)]" data-testid="users-table">
        <TcDataTable<UserTableRow>
          rows={visibleRows}
          getKey={(row) => (row.kind === "environment-admin" ? "environment-admin" : String(row.user.id))}
          emptyText={t("common.noData", { defaultValue: "No data" })}
          resizableColumns
          storeColumnsKey="users.columns.v1"
          columnToggleKey="users.columns-visible.v1"
          columns={buildUserColumns({
            t,
            isAdmin,
            archivingId,
            archivePending: archive.isPending,
            roleLabel,
            onEdit: (user) => setEditor({ user }),
            onManageApiKeys: (user) => setApiKeyModal({ user }),
            onResetPassword: (user) => {
              setResetNotice(null);
              setResetTarget(user);
            },
            onRequestArchive: (user) => {
              setError(null);
              setPendingArchive(user);
            },
          })}
        />
      </div>

      {editor && (
        <UserEditorModal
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
