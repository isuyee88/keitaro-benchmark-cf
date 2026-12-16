/**
 * @module web/src/pages/maintenance/ImportConversions
 * Thin page entry and orchestrator for Maintenance → Import conversions.
 */
import { Anchor, Button, FileButton, NativeSelect, UnstyledButton } from "@mantine/core";
import type { DataTableColumn } from "mantine-datatable";
import { useTranslation } from "react-i18next";
import { useHelp } from "../../components/HelpPanel";
import TcDataTable from "../../components/TcDataTable";
import { formatNumber } from "../../lib/display-format";
import { IMPORT_FIELDS, type ImportInput } from "../../lib/import-conversions";
import { ImportErrorsPanel } from "./import-conversions/ImportErrorsPanel";
import { ImportPastePanel } from "./import-conversions/ImportPastePanel";
import { ImportSummaryPanel } from "./import-conversions/ImportSummaryPanel";
import { useImportConversions } from "./import-conversions/useImportConversions";

/**
 * Maintenance → Import conversions page supporting CSV/TSV upload, paste input,
 * column mapping, dry-run validation, resumable chunked import, and error CSV export.
 */
export default function ImportConversions() {
  const { t } = useTranslation();
  const help = useHelp();
  const st = useImportConversions();
  const fieldLabel = (field: { key: string; label: string }) =>
    t(`maintenance.import.field.${field.key}`, { defaultValue: field.label });

  return (
    <section data-testid="maintenance-import">
      <header className="mb-4 flex items-center gap-4">
        <h1 className="page-title mb-0">{t("maintenance.import.title", { defaultValue: "Import conversions" })}</h1>
        <Anchor
          className="tc-link"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            help.open("import");
          }}
        >
          {t("maintenance.import.help", { defaultValue: "How to import conversions?" })}
        </Anchor>
      </header>

      <p className="mb-4 max-w-3xl text-sm text-[var(--tc-muted)]">
        {t("maintenance.import.intro", {
          defaultValue:
            "Paste rows from Excel/Google Sheets or upload a CSV/TSV file, map its columns, then validate before importing. Import is idempotent by Conversion ID, so re-running the same data only skips existing rows. Files larger than 200 rows are sent in chunks.",
        })}
      </p>

      <ImportPastePanel
        pasteText={st.pasteText}
        onPasteTextChange={st.setPasteText}
        onClearError={() => st.setError("")}
        onApplyPaste={st.applyPaste}
        onDownloadTemplate={st.downloadTemplate}
        disabled={st.reading || st.busyLocked}
      />

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <FileButton
          resetRef={st.resetFileRef}
          accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
          inputProps={{ "data-testid": "import-file" } as React.InputHTMLAttributes<HTMLInputElement>}
          onChange={(picked) => {
            // #1547：选完即清空 input value，使同一文件再次选择也能触发 change 重新读取。
            st.resetFileRef.current?.();
            void st.onFile(picked ?? undefined);
          }}
        >
          {(props) => (
            <Button type="button" variant="default" {...props}>
              {t("maintenance.import.chooseFile", { defaultValue: "Choose CSV / TSV" })}
            </Button>
          )}
        </FileButton>
        {st.file && (
          <span className="text-sm text-[var(--tc-muted)]" data-testid="import-file-name">
            {t("maintenance.import.dataRows", {
              name: st.file.name,
              count: formatNumber(st.file.data.length),
              defaultValue: `${st.file.name} · ${st.file.data.length} data rows`,
            })}
          </span>
        )}
        {st.file && (
          <UnstyledButton type="button" className="tc-link ml-auto" onClick={st.clearAll}>
            {t("maintenance.import.clear", { defaultValue: "Clear" })}
          </UnstyledButton>
        )}
      </div>

      {st.error && (
        <p
          role="alert"
          className="mb-4 rounded border border-[var(--tc-danger-border)] bg-[var(--tc-danger-bg)] p-3 text-sm text-[var(--tc-neg)]"
          data-testid="import-error"
        >
          {st.error}
        </p>
      )}

      {st.file && (
        <>
          <div className="mb-6 grid max-w-4xl grid-cols-1 gap-3 sm:grid-cols-2" data-testid="import-mapping">
            {IMPORT_FIELDS.map((f) => (
              <label key={f.key} className="flex flex-col gap-1 text-sm sm:flex-row sm:items-center sm:gap-3">
                <span className="shrink-0 text-[var(--tc-muted)] sm:w-[130px]">
                  {fieldLabel(f)}
                  {f.required && <span className="text-[var(--tc-danger-accent)]"> *</span>}
                </span>
                <NativeSelect
                  aria-label={fieldLabel(f)}
                  data-testid={`import-map-${f.key}`}
                  className="w-full"
                  value={st.mapping[f.key] == null ? "" : String(st.mapping[f.key])}
                  onChange={(e) => {
                    const v = e.target.value;
                    st.updateMapping(f.key, v === "" ? undefined : Number(v));
                  }}
                  data={[
                    { value: "", label: t("maintenance.import.notMapped", { defaultValue: "— not mapped —" }) },
                    ...st.file!.headers.map((h, i) => ({
                      value: String(i),
                      label: h || t("maintenance.import.columnN", { n: i + 1, defaultValue: `Column ${i + 1}` }),
                    })),
                  ]}
                />
              </label>
            ))}
          </div>

          {!st.mappedRequired && (
            <p className="mb-4 text-sm text-[var(--tc-danger-accent)]">
              {t("maintenance.import.mapRequired", {
                defaultValue: "Map both Click ID (Sub ID) and Revenue to continue.",
              })}
            </p>
          )}

          <div className="mb-4" data-testid="import-preview">
            <TcDataTable<ImportInput & { __i: number }>
              rows={st.rows.slice(0, 5).map((r, i) => ({ ...r, __i: i }))}
              getKey={(r) => String(r.__i)}
              resizableColumns
              storeColumnsKey="import-conversions.columns.v1"
              columnToggleKey="import-conversions.columns-visible.v1"
              emptyText={t("maintenance.import.noPreview", { defaultValue: "No rows to preview." })}
              columns={
                [
                  ...IMPORT_FIELDS.map((f) => ({
                    accessor: f.key,
                    title: fieldLabel(f),
                    render: (r: ImportInput & { __i: number }) => <>{r[f.key] || "—"}</>,
                  })),
                ] satisfies DataTableColumn<ImportInput & { __i: number }>[]
              }
            />
          </div>

          <div className="mb-4 flex items-center gap-3">
            <Button
              type="button"
              variant="default"
              data-testid="import-validate"
              disabled={!st.mappedRequired || st.busyLocked}
              onClick={() => void st.runValidate()}
            >
              {st.busy === "validate"
                ? t("maintenance.import.validating", { defaultValue: "Validating…" })
                : t("maintenance.import.validate", { defaultValue: "Validate" })}
            </Button>
            <Button
              type="button"
              data-testid="import-run"
              disabled={!st.mappedRequired || st.busyLocked || st.run?.running === true}
              onClick={() => void st.runImport("auto")}
            >
              {st.busy === "import"
                ? t("maintenance.import.importing", { defaultValue: "Importing…" })
                : t("maintenance.import.import", { defaultValue: "Import" })}
            </Button>
            {st.resumeActive && (
              <Button
                type="button"
                variant="default"
                data-testid="import-continue"
                disabled={st.busyLocked || st.run?.running === true}
                onClick={() => void st.runImport("resume")}
              >
                {st.busy === "import"
                  ? t("maintenance.import.importing", { defaultValue: "Importing…" })
                  : t("maintenance.import.continueChunk", { defaultValue: "Continue from next chunk" })}
              </Button>
            )}
            {st.run?.running === true && (
              <UnstyledButton
                type="button"
                className="tc-link"
                data-testid="import-cancel"
                disabled={st.busy === null}
                onClick={st.cancelImport}
              >
                {t("common.cancel", { defaultValue: "Cancel" })}
              </UnstyledButton>
            )}
            {st.progress && (
              <span role="status" data-testid="import-progress" className="text-sm text-[var(--tc-muted)]">
                {st.progress}
              </span>
            )}
          </div>

          <ImportSummaryPanel
            dry={st.dry}
            run={st.run}
            runSummary={st.runSummary}
            showingValidate={st.showingValidate}
            replayNote={st.replayNote}
          />

          <ImportErrorsPanel
            shownErrors={st.shownErrors}
            showingRunErrors={st.showingRunErrors}
            onDownloadErrors={st.downloadErrors}
          />
        </>
      )}
    </section>
  );
}
