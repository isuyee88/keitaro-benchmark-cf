/**
 * @module web/src/pages/entity-editor/StandardEditorHeader
 * Full-page sticky header and legacy modal header for StandardEditorSection.
 */
import type { RefObject } from "react";
import { ActionIcon, Button } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { useHelp } from "../../components/HelpPanel";
import { Icon } from "../../components/icons";
import type { EntityName } from "../../lib/entities";
import { entityHelpTopic } from "../../lib/help";
import { PAGE_EDITOR_ENTITIES, entityClicksLogUrl } from "./constants";
import type { EditorConfirmState } from "./types";

export interface StandardEditorHeaderProps {
  name: EntityName;
  id: string | undefined;
  isNew: boolean;
  singular: string;
  ui: { createTitle: string; editTitle: string; submitLabel: string };
  formId: string;
  savePending: boolean;
  saveDisabled: boolean;
  removePending: boolean;
  offersBlocked: boolean;
  entityModalCloseRef: RefObject<HTMLButtonElement | null>;
  setEditorConfirm: (next: EditorConfirmState | null) => void;
  onClose: () => void;
  onNavigate: (to: string) => void;
  onDelete: () => void;
}

type ModalEditorKeys = "name" | "id" | "isNew" | "ui" | "entityModalCloseRef" | "onClose" | "onNavigate";
type ModalEditorHeaderProps = Pick<StandardEditorHeaderProps, ModalEditorKeys> & { logUrl: string | null };

function PageEditorHeader({
  name,
  id,
  isNew,
  singular,
  ui,
  formId,
  savePending,
  saveDisabled,
  removePending,
  offersBlocked,
  logUrl,
  setEditorConfirm,
  onClose,
  onNavigate,
  onDelete,
}: Omit<StandardEditorHeaderProps, "entityModalCloseRef"> & { logUrl: string | null }) {
  const help = useHelp();
  return (
    <header className="sticky top-[44px] z-10 -mx-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--tc-border)] bg-[var(--tc-bg)] px-4 pb-3">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <Button type="button" variant="default" onClick={onClose}>
          ← Back
        </Button>
        <h1 className="text-lg font-medium text-[var(--tc-text-strong)]">
          {isNew ? ui.createTitle : `${ui.editTitle} #${id}`}
        </h1>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {logUrl && (
          <Button
            type="button"
            variant="default"
            title="View raw click logs for this item"
            onClick={() => onNavigate(logUrl)}
          >
            Log
          </Button>
        )}
        <a
          className="tc-link inline-flex items-center gap-1 text-sm"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            help.open(entityHelpTopic(name));
          }}
        >
          <Icon name="external" width={14} height={14} />
          Documentation
        </a>
        {!isNew && (
          <Button
            type="button"
            variant="light"
            color="red"
            disabled={removePending || offersBlocked}
            onClick={() =>
              setEditorConfirm({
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
          {savePending ? "Saving…" : isNew ? ui.submitLabel : "Save"}
        </Button>
      </div>
    </header>
  );
}

function ModalEditorHeader({
  name,
  id,
  isNew,
  ui,
  logUrl,
  entityModalCloseRef,
  onClose,
  onNavigate,
}: ModalEditorHeaderProps) {
  const { t } = useTranslation();
  const help = useHelp();
  return (
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 pb-2 pt-4 sm:px-6 sm:pt-5">
      <h2 className="min-w-0 flex-1 truncate text-[18px] font-medium">
        {isNew ? ui.createTitle : `${ui.editTitle} #${id}`}
      </h2>
      <div className="flex shrink-0 items-center gap-2 sm:gap-4">
        {logUrl && (
          <Button
            type="button"
            variant="default"
            title="View raw click logs for this item"
            onClick={() => onNavigate(logUrl)}
          >
            Log
          </Button>
        )}
        <a
          className="tc-link inline-flex items-center gap-1 text-sm"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            help.open(entityHelpTopic(name));
          }}
        >
          <Icon name="external" width={14} height={14} />
          Documentation
        </a>
        <ActionIcon
          ref={entityModalCloseRef}
          variant="subtle"
          aria-label={t("common.close")}
          className="h-11 w-11 text-[var(--tc-muted)] hover:bg-[var(--tc-active)] hover:text-[var(--tc-text)] sm:h-8 sm:w-8"
          onClick={onClose}
        >
          <Icon name="close" width={18} height={18} />
        </ActionIcon>
      </div>
    </header>
  );
}

export function StandardEditorHeader(props: StandardEditorHeaderProps) {
  const logUrl = !props.isNew ? entityClicksLogUrl(props.name, props.id) : null;
  if (PAGE_EDITOR_ENTITIES.has(props.name)) {
    return (
      <PageEditorHeader
        name={props.name}
        id={props.id}
        isNew={props.isNew}
        singular={props.singular}
        ui={props.ui}
        formId={props.formId}
        savePending={props.savePending}
        saveDisabled={props.saveDisabled}
        removePending={props.removePending}
        offersBlocked={props.offersBlocked}
        logUrl={logUrl}
        setEditorConfirm={props.setEditorConfirm}
        onClose={props.onClose}
        onNavigate={props.onNavigate}
        onDelete={props.onDelete}
      />
    );
  }
  return (
    <ModalEditorHeader
      name={props.name}
      id={props.id}
      isNew={props.isNew}
      ui={props.ui}
      logUrl={logUrl}
      entityModalCloseRef={props.entityModalCloseRef}
      onClose={props.onClose}
      onNavigate={props.onNavigate}
    />
  );
}
