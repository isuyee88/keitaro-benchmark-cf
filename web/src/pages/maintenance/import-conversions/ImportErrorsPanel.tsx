/**
 * @module web/src/pages/maintenance/import-conversions/ImportErrorsPanel
 * Validation/import issue table with CSV error report download.
 */
import { UnstyledButton } from "@mantine/core";
import type { DataTableColumn } from "mantine-datatable";
import { useTranslation } from "react-i18next";
import TcDataTable from "../../../components/TcDataTable";
import type { LocalIssue } from "../../../lib/import-conversions";

/**
 * Props for {@link ImportErrorsPanel}.
 */
export interface ImportErrorsPanelProps {
  shownErrors: LocalIssue[];
  showingRunErrors: boolean;
  onDownloadErrors: (issues: LocalIssue[]) => void;
}

/**
 * Displays up to 50 validation or import failure rows and provides a full CSV download action.
 */
export function ImportErrorsPanel({ shownErrors, showingRunErrors, onDownloadErrors }: ImportErrorsPanelProps) {
  const { t } = useTranslation();
  if (shownErrors.length === 0) return null;

  return (
    <div className="mb-4" data-testid="import-errors">
      <div className="mb-2 flex items-center gap-3">
        <h2 className="text-base font-medium">
          {showingRunErrors
            ? t("maintenance.import.failedRows", { defaultValue: "Failed rows" })
            : t("maintenance.import.validationIssues", { defaultValue: "Validation issues" })}
        </h2>
        <UnstyledButton
          type="button"
          className="tc-link ml-auto"
          data-testid="import-download-errors"
          onClick={() => onDownloadErrors(shownErrors)}
        >
          {t("maintenance.import.downloadReport", { defaultValue: "Download error report" })}
        </UnstyledButton>
      </div>
      <TcDataTable<LocalIssue & { __i: number }>
        rows={shownErrors.slice(0, 50).map((e, i) => ({ ...e, __i: i }))}
        getKey={(e) => String(e.__i)}
        resizableColumns
        storeColumnsKey="import-conversions-issues.columns.v1"
        columnToggleKey="import-conversions-issues.columns-visible.v1"
        emptyText={t("maintenance.import.noIssues", { defaultValue: "No issues found." })}
        columns={
          [
            {
              accessor: "row",
              title: t("maintenance.import.colRow", { defaultValue: "Row" }),
              render: (e) => <>{e.row}</>,
            },
            {
              accessor: "conversionId",
              title: t("maintenance.import.field.conversionId", { defaultValue: "Conversion ID" }),
              render: (e) => <>{e.conversionId || "—"}</>,
            },
            {
              accessor: "field",
              title: t("maintenance.import.colField", { defaultValue: "Field" }),
              render: (e) => <>{e.field || "—"}</>,
            },
            {
              accessor: "message",
              title: t("maintenance.import.colMessage", { defaultValue: "Message" }),
              render: (e) => <>{e.message}</>,
            },
          ] satisfies DataTableColumn<LocalIssue & { __i: number }>[]
        }
      />
      {shownErrors.length > 50 && (
        <p className="mt-2 text-xs text-[var(--tc-muted)]" data-testid="import-errors-truncated">
          {t("maintenance.import.truncated", {
            total: shownErrors.length,
            defaultValue: `Showing the first 50 of ${shownErrors.length} issues. Download the error report for the complete list.`,
          })}
        </p>
      )}
    </div>
  );
}
