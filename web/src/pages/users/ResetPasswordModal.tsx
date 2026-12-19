/**
 * @module web/src/pages/users/ResetPasswordModal
 * Admin-only modal for resetting a subuser's password with confirmation and session revocation (#1651 PR-5).
 */
import { useState } from "react";
import { Button, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";

import Modal from "../../components/Modal";
import { closeIntent } from "../../lib/dialog-layer";
import { resetUserPassword } from "../../lib/users";
import { safeErrorMessage } from "../../lib/safe-error";

export interface ResetPasswordModalProps {
  userId: number;
  username: string;
  onClose: () => void;
  onSuccess: (username: string) => void;
}

function ResetPasswordFields({
  password,
  confirmPassword,
  showPassword,
  submitting,
  onPasswordChange,
  onConfirmChange,
  onToggleShow,
  onEnter,
}: {
  password: string;
  confirmPassword: string;
  showPassword: boolean;
  submitting: boolean;
  onPasswordChange: (v: string) => void;
  onConfirmChange: (v: string) => void;
  onToggleShow: () => void;
  onEnter: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <TextInput
        id="reset-new-password"
        label={t("users.resetPassword.newLabel", { defaultValue: "New password (min 8 chars)" })}
        type={showPassword ? "text" : "password"}
        value={password}
        onChange={(e) => onPasswordChange(e.currentTarget.value)}
        disabled={submitting}
        data-testid="reset-password-input"
        rightSectionWidth={96}
        rightSection={
          <Button
            variant="subtle"
            size="compact-xs"
            onClick={onToggleShow}
            disabled={submitting}
            data-testid="reset-password-toggle"
          >
            {showPassword
              ? t("users.editor.hidePassword", { defaultValue: "Hide password" })
              : t("users.editor.showPassword", { defaultValue: "Show password" })}
          </Button>
        }
      />
      <TextInput
        id="reset-confirm-password"
        label={t("users.resetPassword.confirmLabel", { defaultValue: "Confirm new password" })}
        type={showPassword ? "text" : "password"}
        value={confirmPassword}
        onChange={(e) => onConfirmChange(e.currentTarget.value)}
        disabled={submitting}
        data-testid="reset-password-confirm"
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onEnter();
          }
        }}
      />
    </>
  );
}

function validateResetPassword(
  password: string,
  confirmPassword: string,
  t: ReturnType<typeof useTranslation>["t"],
): string | null {
  if (password.length < 8) {
    return t("users.resetPassword.minLength", { defaultValue: "Password must be at least 8 characters." });
  }
  if (password !== confirmPassword) {
    return t("users.resetPassword.mismatch", { defaultValue: "Passwords do not match." });
  }
  return null;
}

function ResetPasswordFooter({
  submitting,
  onCancel,
  onSubmit,
}: {
  submitting: boolean;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex justify-end gap-2">
      <Button type="button" variant="default" onClick={onCancel} disabled={submitting}>
        {t("common.cancel", { defaultValue: "Cancel" })}
      </Button>
      <Button
        type="button"
        disabled={submitting}
        loading={submitting}
        onClick={onSubmit}
        data-testid="reset-password-submit"
      >
        {submitting
          ? t("common.saving", { defaultValue: "Saving…" })
          : t("users.resetPassword.submit", { defaultValue: "Reset password" })}
      </Button>
    </div>
  );
}

export default function ResetPasswordModal({ userId, username, onClose, onSuccess }: ResetPasswordModalProps) {
  const { t } = useTranslation();
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleClose = () => {
    if (closeIntent(submitting, false) === "ignore") return;
    setPassword("");
    setConfirmPassword("");
    setError(null);
    onClose();
  };

  const submit = async () => {
    if (submitting) return;
    const validationError = validateResetPassword(password, confirmPassword, t);
    if (validationError) {
      setError(validationError);
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await resetUserPassword(userId, password, confirmPassword);
      setPassword("");
      setConfirmPassword("");
      onSuccess(username);
    } catch (e: unknown) {
      setError(safeErrorMessage(e));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={t("users.resetPassword.title", { username, defaultValue: `Reset password — ${username}` })}
      width={460}
      onClose={handleClose}
      closeDisabled={submitting}
      footer={<ResetPasswordFooter submitting={submitting} onCancel={handleClose} onSubmit={() => void submit()} />}
    >
      <div className="space-y-3" data-testid="reset-password-modal">
        <p className="text-xs text-[var(--tc-text-muted)]">
          {t("users.resetPassword.hint", {
            username,
            defaultValue: `Set a new password for "${username}". Existing sessions for this user will be signed out.`,
          })}
        </p>
        {error && (
          <p role="alert" className="text-sm text-[var(--tc-neg)]" data-testid="reset-password-error">
            {error}
          </p>
        )}
        <ResetPasswordFields
          password={password}
          confirmPassword={confirmPassword}
          showPassword={showPassword}
          submitting={submitting}
          onPasswordChange={setPassword}
          onConfirmChange={setConfirmPassword}
          onToggleShow={() => setShowPassword((v) => !v)}
          onEnter={() => void submit()}
        />
      </div>
    </Modal>
  );
}
