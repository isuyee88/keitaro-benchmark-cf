/**
 * @module web/src/pages/entity-editor/EditorSharedUi
 * Shared UI primitives for EntityEditor: tab buttons, single leave blocker, sticky footer, and permission fallback.
 */
import { useId } from "react";
import { Button, UnstyledButton } from "@mantine/core";
import { useTranslation } from "react-i18next";
import ConfirmDialog from "../../components/ConfirmDialog";
import { anyLeaveDirty, shouldBlockNavigation, useUnsavedChangesGuard } from "../../lib/entity-leave-guard";
import { flowTabCount, type FlowCountState } from "../../lib/flow-display";
import type { EditorConfirmState } from "./types";

/**
 * Props for {@link EditorTabButton}.
 */
export interface EditorTabButtonProps {
  /** Tab label text. */
  label: string;
  /** Whether the tab is currently active. */
  active: boolean;
  /** Optional Flow count badge state for `Filters` and `Monitoring` tabs. */
  count?: FlowCountState;
  /** Click handler to activate this tab. */
  onClick: () => void;
}

/**
 * Accessible tab button used across fullpage, standard, and inline Flow editors.
 */
export function EditorTabButton({ label, active, count, onClick }: EditorTabButtonProps) {
  const descriptionId = useId();
  const display = count && (label === "Filters" || label === "Monitoring") ? flowTabCount(label, count) : undefined;
  return (
    <>
      <UnstyledButton
        type="button"
        aria-label={display ? label : undefined}
        aria-describedby={display ? descriptionId : undefined}
        aria-pressed={active}
        className={`-mb-px border-b-2 px-1 pb-2 text-sm ${
          active ? "border-[var(--tc-text)] text-[var(--tc-text)]" : "border-transparent text-[var(--tc-muted)]"
        }`}
        onClick={onClick}
      >
        {display?.text ?? label}
      </UnstyledButton>
      {display && (
        <span id={descriptionId} className="sr-only">
          {display.description}
        </span>
      )}
    </>
  );
}

/**
 * Top-level route leave guard for the entire EntityEditor tree (skipped by embedded overlays).
 */
export function SingleLeaveBlocker() {
  const { t } = useTranslation();
  const leaveGuard = useUnsavedChangesGuard({
    dirty: false,
    shouldBlock: (next) => shouldBlockNavigation(next),
    isDirty: anyLeaveDirty,
    title: t("editor.leave.title"),
    message: t("editor.leave.message"),
    confirmLabel: t("editor.leave.discard"),
    cancelLabel: t("editor.leave.cancel"),
  });
  return <ConfirmDialog {...leaveGuard.confirmProps} />;
}

/**
 * Props for {@link EditorFooter}.
 */
export interface EditorFooterProps {
  label: string;
  isNew: boolean;
  singular: string;
  formId: string;
  savePending: boolean;
  saveDisabled: boolean;
  removePending: boolean;
  offersBlocked: boolean;
  onClose: () => void;
  onDelete: () => void;
  onConfirm: (next: EditorConfirmState) => void;
}

/**
 * Sticky bottom action bar for Standard/Modal entity editors.
 */
export function EditorFooter({
  label,
  isNew,
  singular,
  formId,
  savePending,
  saveDisabled,
  removePending,
  offersBlocked,
  onClose,
  onDelete,
  onConfirm,
}: EditorFooterProps) {
  return (
    <div className="sticky bottom-0 z-10 flex items-center gap-2 border-t border-[var(--tc-border)] bg-[var(--tc-surface)] px-6 py-4">
      {!isNew && (
        <Button
          type="button"
          variant="light"
          color="red"
          className="mr-auto"
          disabled={removePending || offersBlocked}
          title={offersBlocked ? "Offers are read-only for this account" : undefined}
          onClick={() =>
            onConfirm({
              title: `Delete ${singular}`,
              message: `Delete this ${singular}?`,
              confirmLabel: "Delete",
              tone: "danger",
              onConfirm: onDelete,
            })
          }
        >
          Delete
        </Button>
      )}
      <Button type="button" variant="default" onClick={onClose}>
        Cancel
      </Button>
      <Button variant="action-primary" type="submit" form={formId} disabled={saveDisabled}>
        {savePending ? "Saving…" : label}
      </Button>
    </div>
  );
}

/**
 * Read-denied fallback view when the current account lacks `offers:read` permission.
 */
export function OffersReadDenied({ onClose }: { onClose: () => void }) {
  return (
    <section data-testid="offers-read-denied">
      <p role="alert" className="mb-3 text-sm text-[var(--tc-neg)]">
        Offers are not readable for this account.
      </p>
      <Button type="button" variant="default" onClick={onClose}>
        Cancel
      </Button>
    </section>
  );
}
