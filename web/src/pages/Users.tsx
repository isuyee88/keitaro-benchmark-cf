// Users.tsx —— #70 多用户：列表 + 新建/编辑（Account/Access）+ 逐对象权限矩阵。
// 仅 administrator 可 Create/Manage；member 只读列表（后端 403 会兜底）。
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { fetchMe } from "../lib/session";
import {
  AUTH_OBJECTS,
  archiveUser,
  createUser,
  fetchUsers,
  updateUser,
  type PermissionMap,
  type User,
} from "../lib/users";

type EditorState = { user: User | null } | null;

const ROLE_LABEL: Record<User["role"], string> = { member: "Member", administrator: "Administrator" };
const ACTION_KEYS = ["read", "write"] as const;

export default function Users() {
  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: ["me"], queryFn: fetchMe, retry: false });
  const users = useQuery({ queryKey: ["users"], queryFn: fetchUsers, retry: false });
  const isAdmin = !me.isLoading && me.data?.role === "administrator";
  const [editor, setEditor] = useState<EditorState>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["users"] });

  const archive = useMutation({
    mutationFn: (id: number) => archiveUser(id),
    onSuccess: refresh,
    onError: (e) => setError((e as Error).message),
  });

  if (me.isLoading || users.isLoading) return <section data-testid="users-page">Loading…</section>;
  if (users.error) {
    return (
      <section data-testid="users-page">
        <h1 className="page-title">Users</h1>
        <p role="alert" className="mt-3 text-sm text-[var(--tc-neg)]">
          Load failed: {(users.error as Error).message}
        </p>
      </section>
    );
  }

  return (
    <section data-testid="users-page">
      <h1 className="page-title">Users</h1>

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

      <div className="mt-3 overflow-x-auto border-y border-[var(--tc-border)]">
        <table className="tc-table" data-testid="users-table">
          <thead>
            <tr>
              <th>Username</th>
              <th>Role</th>
              <th>Access</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {users.data?.environmentAdmin && (
              <tr data-testid="users-environment-admin">
                <td>{users.data.environmentAdmin.username}</td>
                <td>{ROLE_LABEL.administrator}</td>
                <td className="text-xs text-[var(--tc-muted)]">All objects (read/write)</td>
                <td className="text-xs text-[var(--tc-muted)]">
                  Environment account. Create an administrator to manage it here.
                </td>
              </tr>
            )}
            {users.data && users.data.users.length === 0 && !users.data.environmentAdmin && (
              <tr data-testid="users-empty">
                <td colSpan={4} className="text-center text-[var(--tc-muted)]">
                  No data
                </td>
              </tr>
            )}
            {users.data?.users.map((user) => (
              <tr key={user.id}>
                <td className="text-[var(--tc-link)]">{user.username}</td>
                <td>{ROLE_LABEL[user.role]}</td>
                <td className="text-xs text-[var(--tc-muted)]">
                  {user.role === "administrator"
                    ? "All objects (read/write)"
                    : `${
                        Object.entries(user.permissions ?? {})
                          .map(([obj, actions]) => `${label(obj)}:${actions.join("/")}`)
                          .join(", ") || "—"
                      }`}
                </td>
                <td>
                  {isAdmin && (
                    <div className="flex gap-2">
                      <button type="button" className="tc-link" onClick={() => setEditor({ user })}>
                        Edit
                      </button>
                      {user.role !== "administrator" && (
                        <button
                          type="button"
                          className="tc-link text-[var(--tc-neg)]"
                          onClick={() => {
                            if (archive.isPending) return;
                            setError(null);
                            archive.mutate(user.id);
                          }}
                        >
                          {archive.isPending ? "…" : "Archive"}
                        </button>
                      )}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editor && (
        <EditorModal
          isNew={!editor.user}
          firstUser={!editor.user && (users.data?.users.length ?? 0) === 0}
          user={editor.user}
          isAdmin={isAdmin}
          onClose={() => setEditor(null)}
          onSave={(payload) => {
            setError(null);
            const action = editor.user ? updateUser(editor.user.id, payload) : createUser(payload);
            action
              .then(() => {
                setEditor(null);
                refresh();
              })
              .catch((e: unknown) => setError((e as Error).message));
          }}
        />
      )}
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
  onSave: (payload: { username: string; password?: string; role: User["role"]; permissions: PermissionMap }) => void;
}) {
  const [username, setUsername] = useState(user?.username ?? "");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<User["role"]>(user?.role ?? (firstUser ? "administrator" : "member"));
  const [permissions, setPermissions] = useState<PermissionMap>(structuredClone(user?.permissions ?? {}));
  const [formError, setFormError] = useState<string | null>(null);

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

  const submit = () => {
    if (!username.trim()) return setFormError("Username required");
    if (isNew && password.length < 8) return setFormError("Password required (min 8 chars)");
    onSave({ username: username.trim(), ...(password ? { password } : {}), role, permissions });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-6"
      role="dialog"
      aria-modal="true"
      data-testid="user-editor"
      onClick={onClose}
    >
      <div
        className="mt-8 w-full max-w-3xl rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="mb-3 text-lg font-semibold">{isNew ? "New user" : `Edit ${user?.username}`}</h2>
        {formError && <p className="mb-2 text-sm text-[var(--tc-neg)]">{formError}</p>}

        <fieldset className="mb-4 grid grid-cols-2 gap-3">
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
          <div className="mt-2 overflow-auto rounded-md border border-[var(--tc-border)]">
            <table className="tc-table">
              <thead>
                <tr>
                  <th>Object</th>
                  <th className="w-16 text-center">Read</th>
                  <th className="w-16 text-center">Write</th>
                </tr>
              </thead>
              <tbody>
                {AUTH_OBJECTS.map((object) => {
                  const actions = new Set(permissions[object] ?? []);
                  return (
                    <tr key={object}>
                      <td className="text-sm">{label(object)}</td>
                      {ACTION_KEYS.map((action) => (
                        <td key={action} className="text-center">
                          <input
                            type="checkbox"
                            aria-label={`${object} ${action}`}
                            disabled={role === "administrator"}
                            checked={role === "administrator" ? true : actions.has(action)}
                            onChange={() => toggle(object, action)}
                          />
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {role === "administrator" && (
            <p className="mt-1 text-xs text-[var(--tc-muted)]">Administrator has full read/write on all objects.</p>
          )}
        </fieldset>

        <div className="flex justify-end gap-2">
          <button type="button" className="tc-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="tc-btn tc-btn-primary" onClick={submit} data-testid="user-save">
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
