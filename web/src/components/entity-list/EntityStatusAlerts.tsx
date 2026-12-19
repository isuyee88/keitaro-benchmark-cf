/**
 * @module web/src/components/entity-list/EntityStatusAlerts
 * Status, error, and CSV import preview alerts for MantineEntityList.
 */
import { Alert, Button, Text } from "@mantine/core";

import type { EntityName } from "../../lib/entities";
import i18n from "../../lib/i18n";
import { L } from "../../lib/ui-label";

import type { ImportPreviewState } from "./types";

/** Props for `EntityStatusAlerts`. */
export interface EntityStatusAlertsProps {
  name: EntityName;
  duplicateError: string | null;
  onClearDuplicateError: () => void;
  importError: string | null;
  onClearImportError: () => void;
  importPreview: ImportPreviewState | null;
  importBusy: boolean;
  onCloseImportPreview: () => void;
  onConfirmOfferImport: () => Promise<void>;
  exportError: string | null;
  onClearExportError: () => void;
  cfError: string | null;
  onClearCfError: () => void;
  recheckError: string | null;
  onClearRecheckError: () => void;
  groupDeleteError: string | null;
  onClearGroupDeleteError: () => void;
}

/**
 * Renders duplicate, CSV import, export, Cloudflare, domain recheck, and group delete alert banners.
 */
function ImportPreviewAlert({
  importPreview,
  importBusy,
  onClose,
  onConfirm,
}: {
  importPreview: ImportPreviewState;
  importBusy: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  return (
    <Alert
      color={importPreview.failed.length > 0 ? "yellow" : "teal"}
      title={L("Import CSV")}
      withCloseButton
      onClose={onClose}
    >
      <Text size="sm">
        {i18n.t("csvImport.preview", {
          defaultValue: "{{valid}} valid, {{skipped}} duplicates skipped, {{failed}} errors",
          valid: importPreview.valid,
          skipped: importPreview.skipped.length,
          failed: importPreview.failed.length,
        })}
      </Text>
      {importPreview.failed.length > 0 && (
        <Text size="xs" mt={4}>
          {importPreview.failed
            .slice(0, 5)
            .map((failure) => `#${failure.index + 2}: ${failure.reason}`)
            .join("; ")}
        </Text>
      )}
      <Button
        size="xs"
        mt={8}
        variant="filled"
        data-testid="offers-import-confirm"
        disabled={importPreview.valid === 0 || importBusy}
        loading={importBusy}
        onClick={() => void onConfirm()}
      >
        {L("Import")}
      </Button>
    </Alert>
  );
}

export function EntityStatusAlerts({
  name,
  duplicateError,
  onClearDuplicateError,
  importError,
  onClearImportError,
  importPreview,
  importBusy,
  onCloseImportPreview,
  onConfirmOfferImport,
  exportError,
  onClearExportError,
  cfError,
  onClearCfError,
  recheckError,
  onClearRecheckError,
  groupDeleteError,
  onClearGroupDeleteError,
}: EntityStatusAlertsProps) {
  return (
    <>
      {duplicateError && (
        <Alert color="red" title={L("Duplicate failed")} withCloseButton onClose={onClearDuplicateError}>
          {duplicateError}
        </Alert>
      )}
      {importError && (
        <Alert color="red" title={L("Import failed")} withCloseButton onClose={onClearImportError}>
          {importError}
        </Alert>
      )}
      {importPreview && (
        <ImportPreviewAlert
          importPreview={importPreview}
          importBusy={importBusy}
          onClose={onCloseImportPreview}
          onConfirm={onConfirmOfferImport}
        />
      )}
      {exportError && (
        <Alert
          color={exportError.includes("failed") || exportError.includes("失败") ? "red" : "blue"}
          data-testid={`${name}-export-error`}
          withCloseButton
          onClose={onClearExportError}
        >
          <span data-testid="export-note">{exportError}</span>
        </Alert>
      )}
      {cfError && (
        <Alert color="red" data-testid={`${name}-cf-error`} withCloseButton onClose={onClearCfError}>
          {cfError}
        </Alert>
      )}
      {recheckError && (
        <Alert color="yellow" data-testid={`${name}-recheck-error`} withCloseButton onClose={onClearRecheckError}>
          {recheckError}
        </Alert>
      )}
      {groupDeleteError && (
        <Alert color="red" data-testid={`${name}-delete-error`} withCloseButton onClose={onClearGroupDeleteError}>
          {groupDeleteError}
        </Alert>
      )}
    </>
  );
}
