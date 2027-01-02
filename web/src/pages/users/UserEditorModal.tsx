/**
 * @module web/src/pages/users/UserEditorModal
 * 用户新建/编辑弹层（从 Users.tsx 拆分以满足单文件 <= 400 行与单函数 <= 80 行约束）。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Checkbox, NativeSelect, TextInput } from "@mantine/core";

import Modal from "../../components/Modal";
import ConfirmDialog from "../../components/ConfirmDialog";
import TcDataTable from "../../components/TcDataTable";
import { closeIntent } from "../../lib/dialog-layer";
import { safeErrorMessage } from "../../lib/safe-error";
import { normalizePermissions, permissionMapEqual, togglePermission } from "../../lib/user-permissions";
import { AUTH_OBJECTS, type PermissionMap, type User } from "../../lib/users";

const ACTION_KEYS = ["read", "write"] as const;

function label(obj: string): string {
  return obj.charAt(0).toUpperCase() + obj.slice(1);
}

export interface UserEditorModalProps {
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
}

function PasswordInputField({
  isNew,
  password,
  showPassword,
  submitting,
  onPasswordChange,
  onToggleShowPassword,
}: {
  isNew: boolean;
  password: string;
  showPassword: boolean;
  submitting: boolean;
  onPasswordChange: (v: string) => void;
  onToggleShowPassword: () => void;
}) {
  const { t } = useTranslation();
  const toggleText = showPassword
    ? t("users.editor.hidePassword", { defaultValue: "Hide password" })
    : t("users.editor.showPassword", { defaultValue: "Show password" });
  return (
    <TextInput
      id="user-password"
      label={
        isNew
          ? t("users.editor.passwordRequiredLabel", { defaultValue: "Password (required)" })
          : t("users.editor.passwordKeepLabel", { defaultValue: "Password (blank = keep)" })
      }
      type={showPassword ? "text" : "password"}
      value={password}
      onChange={(e) => onPasswordChange(e.currentTarget.value)}
      disabled={submitting}
      data-testid="user-password"
      rightSectionWidth={112}
      rightSection={
        <Button
          variant="subtle"
          size="compact-xs"
          aria-label={toggleText}
          aria-pressed={showPassword}
          aria-controls="user-password"
          onClick={onToggleShowPassword}
          disabled={submitting}
          data-testid="user-password-toggle"
        >
          {toggleText}
        </Button>
      }
    />
  );
}

function AccountFieldset({
  isNew,
  username,
  password,
  showPassword,
  role,
  submitting,
  onUsernameChange,
  onPasswordChange,
  onToggleShowPassword,
  onRoleChange,
}: {
  isNew: boolean;
  username: string;
  password: string;
  showPassword: boolean;
  role: User["role"];
  submitting: boolean;
  onUsernameChange: (v: string) => void;
  onPasswordChange: (v: string) => void;
  onToggleShowPassword: () => void;
  onRoleChange: (v: User["role"]) => void;
}) {
  const { t } = useTranslation();
  const roleLabel = (value: User["role"]) =>
    t(`users.role.${value}`, { defaultValue: value === "administrator" ? "Administrator" : "Member" });
  return (
    <fieldset className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
      <legend className="text-xs text-[var(--tc-muted)]">
        {t("users.editor.account", { defaultValue: "Account" })}
      </legend>
      <TextInput
        label={t("users.editor.username", { defaultValue: "Username" })}
        value={username}
        onChange={(e) => onUsernameChange(e.currentTarget.value)}
        disabled={submitting}
        data-testid="user-username"
      />
      <PasswordInputField
        isNew={isNew}
        password={password}
        showPassword={showPassword}
        submitting={submitting}
        onPasswordChange={onPasswordChange}
        onToggleShowPassword={onToggleShowPassword}
      />
      <NativeSelect
        label={t("users.editor.role", { defaultValue: "Role" })}
        value={role}
        onChange={(e) => onRoleChange(e.currentTarget.value as User["role"])}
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
  );
}

function AccessPermissionsFieldset({
  role,
  permissions,
  submitting,
  onToggle,
}: {
  role: User["role"];
  permissions: PermissionMap;
  submitting: boolean;
  onToggle: (object: (typeof AUTH_OBJECTS)[number], action: "read" | "write") => void;
}) {
  const { t } = useTranslation();
  const objectLabel = (obj: string) => t(`users.object.${obj}`, { defaultValue: label(obj) });
  const actionLabel = (action: "read" | "write") => t(`users.editor.${action}`, { defaultValue: label(action) });
  return (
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
                      onChange={() => onToggle(object, action)}
                    />
                  </div>
                );
              },
            })),
          ]}
        />
      </div>
      <p className="mt-1 text-xs text-[var(--tc-muted)]">
        {role === "administrator"
          ? t("users.editor.adminHint", { defaultValue: "Administrator has full read/write on all objects." })
          : t("users.editor.writeIncludesRead", { defaultValue: "Write access includes read access." })}
      </p>
    </fieldset>
  );
}

function useEditorDirtyGuard(dirty: boolean, onDirtyChange: (dirty: boolean) => void) {
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);
}

function useUserEditorForm(props: UserEditorModalProps) {
  const { t } = useTranslation();
  const [initial] = useState(() => ({
    username: props.user?.username ?? "",
    role: (props.user?.role ?? (props.firstUser ? "administrator" : "member")) as User["role"],
    permissions: normalizePermissions(props.user?.permissions ?? {}),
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
  useEditorDirtyGuard(dirty, props.onDirtyChange);

  const requestClose = () => {
    const intent = closeIntent(submitting, dirty);
    if (intent === "ignore") return;
    if (intent === "confirm") return setConfirmDiscard(true);
    props.onClose();
  };

  const submit = async () => {
    if (submitting) return;
    if (!username.trim())
      return setFormError(t("users.editor.usernameRequired", { defaultValue: "Username required" }));
    if ((props.isNew || password.length > 0) && password.length < 8) {
      return setFormError(t("users.editor.passwordRequired", { defaultValue: "Password required (min 8 chars)" }));
    }
    setFormError(null);
    setSubmitting(true);
    try {
      await props.onSave({ username: username.trim(), ...(password ? { password } : {}), role, permissions });
    } catch (e: unknown) {
      setFormError(safeErrorMessage(e));
    } finally {
      setSubmitting(false);
    }
  };

  return {
    username,
    setUsername,
    password,
    setPassword,
    showPassword,
    setShowPassword,
    role,
    setRole,
    permissions,
    setPermissions,
    formError,
    submitting,
    confirmDiscard,
    setConfirmDiscard,
    requestClose,
    submit,
  };
}

export default function UserEditorModal(props: UserEditorModalProps) {
  const { t } = useTranslation();
  const form = useUserEditorForm(props);
  if (!props.isAdmin) return null;

  return (
    <Modal
      title={
        props.isNew
          ? t("users.editor.newTitle", { defaultValue: "New user" })
          : t("users.editor.editTitle", {
              username: props.user?.username ?? "",
              defaultValue: `Edit ${props.user?.username}`,
            })
      }
      width={800}
      onClose={form.requestClose}
      closeDisabled={form.submitting}
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="default" onClick={form.requestClose} disabled={form.submitting}>
            {t("common.cancel", { defaultValue: "Cancel" })}
          </Button>
          <Button type="button" disabled={form.submitting} onClick={() => void form.submit()} data-testid="user-save">
            {form.submitting
              ? t("common.saving", { defaultValue: "Saving…" })
              : t("common.save", { defaultValue: "Save" })}
          </Button>
        </div>
      }
    >
      <div data-testid="user-editor">
        {form.formError && (
          <p role="alert" className="mb-2 text-sm text-[var(--tc-neg)]">
            {form.formError}
          </p>
        )}
        <AccountFieldset
          isNew={props.isNew}
          username={form.username}
          password={form.password}
          showPassword={form.showPassword}
          role={form.role}
          submitting={form.submitting}
          onUsernameChange={form.setUsername}
          onPasswordChange={form.setPassword}
          onToggleShowPassword={() => form.setShowPassword((v) => !v)}
          onRoleChange={form.setRole}
        />
        <AccessPermissionsFieldset
          role={form.role}
          permissions={form.permissions}
          submitting={form.submitting}
          onToggle={(obj, act) => form.setPermissions((cur) => togglePermission(cur, obj, act))}
        />
        <ConfirmDialog
          open={form.confirmDiscard}
          title={t("users.editor.discardTitle", { defaultValue: "Discard unsaved changes?" })}
          message={t("users.editor.discardMessage", {
            defaultValue: "You have unsaved user changes. Discard them and close the editor?",
          })}
          confirmLabel={t("users.editor.discard", { defaultValue: "Discard" })}
          cancelLabel={t("users.editor.keepEditing", { defaultValue: "Keep editing" })}
          tone="danger"
          onCancel={() => form.setConfirmDiscard(false)}
          onConfirm={() => {
            form.setConfirmDiscard(false);
            props.onClose();
          }}
        />
      </div>
    </Modal>
  );
}
