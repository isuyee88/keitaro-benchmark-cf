import { useTranslation } from "react-i18next";

import Modal from "./Modal";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "default" | "danger";
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  cancelLabel,
  tone = "default",
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const { t } = useTranslation();
  if (!open) return null;

  return (
    <Modal title={title} width={500} onClose={onCancel}>
      <p className="text-sm leading-relaxed text-[var(--tc-text)]">{message}</p>
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" className="tc-btn" disabled={busy} onClick={onCancel} data-testid="confirm-cancel">
          {cancelLabel ?? t("_24")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onConfirm}
          data-testid="confirm-accept"
          className={
            tone === "danger"
              ? "tc-btn border-[var(--tc-danger)] bg-[var(--tc-danger)] font-medium text-[var(--tc-text-invert)] hover:brightness-95"
              : "tc-btn tc-btn-primary font-medium"
          }
        >
          {confirmLabel ?? "Confirm"}
        </button>
      </div>
    </Modal>
  );
}
