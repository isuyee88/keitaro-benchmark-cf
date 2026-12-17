import { Button, Group, Text } from "@mantine/core";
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
    <Modal
      title={title}
      width={500}
      closeDisabled={busy}
      onClose={onCancel}
      footer={
        <Group justify="flex-end" gap="xs">
          <Button
            variant="default"
            disabled={busy}
            onClick={onCancel}
            data-autofocus={tone === "danger" ? true : undefined}
            data-testid="confirm-cancel"
          >
            {cancelLabel ?? t("common.cancel", { defaultValue: "Cancel" })}
          </Button>
          <Button
            variant="filled"
            color={tone === "danger" ? "red" : undefined}
            loading={busy}
            onClick={onConfirm}
            data-testid="confirm-accept"
          >
            {confirmLabel ?? t("common.confirm", { defaultValue: "Confirm" })}
          </Button>
        </Group>
      }
    >
      <Text size="sm" lh={1.6} style={{ color: "var(--tc-text)" }}>
        {message}
      </Text>
    </Modal>
  );
}
