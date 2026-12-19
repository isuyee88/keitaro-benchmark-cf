/**
 * @module web/src/pages/maintenance/import-conversions/ImportSummaryPanel
 * Status summary card for validation dry-run and chunked import run results.
 */
import { useTranslation } from "react-i18next";
import { formatNumber } from "../../../lib/display-format";
import type { ImportResult, ImportRunState, ImportRunSummary } from "../../../lib/import-conversions";

/**
 * Props for {@link ImportSummaryPanel}.
 */
export interface ImportSummaryPanelProps {
  dry: ImportResult | null;
  run: ImportRunState | null;
  runSummary: ImportRunSummary | null;
  showingValidate: boolean;
  replayNote: string | null;
}

function ValidateSummaryLine({ dry }: { dry: ImportResult }) {
  const { t } = useTranslation();
  return (
    <p>
      {t("maintenance.import.validatedPrefix", { defaultValue: "Validated: " })}
      <strong>{t("maintenance.import.valid", { count: dry.valid, defaultValue: `${dry.valid} valid` })}</strong> ·{" "}
      <strong>
        {t("maintenance.import.alreadyExist", {
          count: dry.skipped,
          defaultValue: `${dry.skipped} already exist`,
        })}
      </strong>{" "}
      ·{" "}
      <strong>
        {t("maintenance.import.invalid", {
          count: dry.failed,
          defaultValue: `${dry.failed} invalid`,
        })}
      </strong>
    </p>
  );
}

function RunSummaryCounts({ prefix, runSummary }: { prefix: string; runSummary: ImportRunSummary }) {
  const { t } = useTranslation();
  return (
    <p>
      {prefix}
      <strong>
        {t("maintenance.import.inserted", {
          count: runSummary.confirmedInserted,
          defaultValue: `${runSummary.confirmedInserted} inserted`,
        })}
      </strong>{" "}
      ·{" "}
      <strong>
        {t("maintenance.import.skipped", {
          count: runSummary.confirmedSkipped,
          defaultValue: `${runSummary.confirmedSkipped} skipped`,
        })}
      </strong>{" "}
      ·{" "}
      <strong>
        {t("maintenance.import.failed", {
          count: runSummary.confirmedFailed,
          defaultValue: `${runSummary.confirmedFailed} failed`,
        })}
      </strong>
    </p>
  );
}

function RunSummaryDetails({ run, runSummary }: { run: ImportRunState | null; runSummary: ImportRunSummary }) {
  const { t } = useTranslation();
  if (runSummary.completed) {
    return (
      <RunSummaryCounts
        prefix={t("maintenance.import.importedPrefix", { defaultValue: "Imported: " })}
        runSummary={runSummary}
      />
    );
  }
  return (
    <div className="space-y-1">
      <RunSummaryCounts
        prefix={t("maintenance.import.confirmedPrefix", { defaultValue: "Confirmed: " })}
        runSummary={runSummary}
      />
      <p>
        {t("maintenance.import.sentUnknownPrefix", { defaultValue: "Sent, result unknown: " })}
        <strong>
          {formatNumber(runSummary.unknownRows)}
          {t("maintenance.import.rowsSuffix", { defaultValue: " rows" })}
        </strong>
        {t("maintenance.import.notYetSent", { defaultValue: " · Not yet sent: " })}
        <strong>
          {formatNumber(runSummary.unsentRows)}
          {t("maintenance.import.rowsSuffix", { defaultValue: " rows" })}
        </strong>
      </p>
      {run?.interruptedReason && <p className="text-xs text-[var(--tc-muted)]">{run.interruptedReason}</p>}
    </div>
  );
}

/**
 * Displays validation counts or confirmed/unknown/unsent chunked import progress.
 */
export function ImportSummaryPanel({ dry, run, runSummary, showingValidate, replayNote }: ImportSummaryPanelProps) {
  const { t } = useTranslation();
  if (!dry && !runSummary) return null;

  return (
    <div
      role="status"
      className="mb-4 rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-4 text-sm"
      data-testid="import-summary"
    >
      {showingValidate && dry ? (
        <ValidateSummaryLine dry={dry} />
      ) : runSummary ? (
        <RunSummaryDetails run={run} runSummary={runSummary} />
      ) : dry ? (
        <ValidateSummaryLine dry={dry} />
      ) : null}
      {showingValidate && runSummary && (
        <p className="mt-2 text-xs text-[var(--tc-muted)]">
          {t("maintenance.import.previousImport", {
            inserted: runSummary.confirmedInserted,
            skipped: runSummary.confirmedSkipped,
            failed: runSummary.confirmedFailed,
            defaultValue: `Previous import: ${runSummary.confirmedInserted} inserted · ${runSummary.confirmedSkipped} skipped · ${runSummary.confirmedFailed} failed`,
          })}
        </p>
      )}
      {replayNote && !showingValidate && <p className="mt-2 text-xs text-[var(--tc-muted)]">{replayNote}</p>}
    </div>
  );
}
