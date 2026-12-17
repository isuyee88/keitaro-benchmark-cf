/**
 * @module web/src/pages/maintenance/import-conversions/useImportConversions
 * State machine, generation-guarded chunked import/validation, file/paste parsing, and error export hook.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  errorsToCsv,
  importFingerprint,
  summarizeRun,
  toImportRows,
  validateRows,
  type ImportMapping,
  type ImportResult,
  type ImportRunState,
  type ImportRunSummary,
  type LocalIssue,
} from "../../../lib/import-conversions";
import { IMPORT_CSV_TEMPLATE } from "../../../lib/import-paste";
import { triggerCsvDownload, type ImportLabelFn } from "./importHelpers";
import type { CsvFile, ImportBusyState, ImportViewMode } from "./types";
import { useImportInputActions } from "./useImportInputActions";
import { useImportRunActions } from "./useImportRunActions";

function resolveShownErrors(
  showingValidate: boolean,
  showingRun: boolean,
  dry: ImportResult | null,
  run: ImportRunState | null,
  localIssues: LocalIssue[],
): LocalIssue[] {
  if (showingValidate && dry) return dry.errors;
  if (showingRun && run) return run.confirmedErrors;
  return dry?.errors ?? localIssues;
}

function formatReplayNote(runSummary: ImportRunSummary | null, importLabel: ImportLabelFn): string | null {
  if (!runSummary || runSummary.replaySkipped <= 0) return null;
  return importLabel(
    "maintenance.import.replayNote",
    `${runSummary.replaySkipped} row(s) reported as skipped by a replayed request — they may already have existed or been duplicate input, and cannot be attributed to the original request.`,
    { count: runSummary.replaySkipped },
  );
}

function useImportCoreState() {
  const [file, setFile] = useState<CsvFile | null>(null);
  const [mapping, setMapping] = useState<ImportMapping>({});
  const [dry, setDry] = useState<ImportResult | null>(null);
  const [run, setRun] = useState<ImportRunState | null>(null);
  const [view, setView] = useState<ImportViewMode>(null);
  const [generation, setGeneration] = useState(0);
  const [busy, setBusy] = useState<ImportBusyState>(null);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const resetFileRef = useRef<() => void>(null);
  const runRef = useRef<ImportRunState | null>(null);
  const genRef = useRef(0);
  const fingerprintRef = useRef("");
  const busyRef = useRef<ImportBusyState>(null);
  const cancelRef = useRef<AbortController | null>(null);
  const selectSeqRef = useRef(0);
  const readingRef = useRef(false);
  const bumpGeneration = () => {
    const next = genRef.current + 1;
    genRef.current = next;
    setGeneration(next);
    return next;
  };
  return {
    file,
    setFile,
    mapping,
    setMapping,
    dry,
    setDry,
    run,
    setRun,
    view,
    setView,
    generation,
    busy,
    setBusy,
    progress,
    setProgress,
    error,
    setError,
    reading,
    setReading,
    pasteText,
    setPasteText,
    bumpGeneration,
    resetFileRef,
    runRef,
    genRef,
    fingerprintRef,
    busyRef,
    cancelRef,
    selectSeqRef,
    readingRef,
  };
}

/**
 * Encapsulates Import Conversions state, generation-based staleness protection,
 * file/paste parsing, dry-run validation, and resumable chunked import execution.
 */
export function useImportConversions() {
  const { t } = useTranslation();
  const importLabel = useCallback<ImportLabelFn>(
    (key, defaultValue, values) => t(key, defaultValue, values ?? {}),
    [t],
  );
  const s = useImportCoreState();
  const rows = useMemo(() => (s.file ? toImportRows(s.file.data, s.mapping) : []), [s.file, s.mapping]);
  const localIssues = useMemo(() => validateRows(rows, importLabel), [rows, importLabel]);
  const currentFingerprint = s.file ? importFingerprint(s.file, s.mapping) : "";
  const runSummary = s.run ? summarizeRun(s.run) : null;
  const showingValidate = s.view === "validate" && s.dry != null;
  const showingRun = !showingValidate && runSummary != null;
  const mappedRequired = s.mapping.revenue != null && s.mapping.clickId != null;
  const inputActions = useImportInputActions({ ...s, importLabel });
  const runActions = useImportRunActions({ ...s, mappedRequired, rows, importLabel });
  const resumeActive = Boolean(
    s.run &&
    runSummary &&
    !runSummary.completed &&
    s.run.generation === s.generation &&
    s.run.fingerprint === currentFingerprint,
  );
  return {
    file: s.file,
    mapping: s.mapping,
    dry: s.dry,
    run: s.run,
    busy: s.busy,
    progress: s.progress,
    error: s.error,
    setError: s.setError,
    reading: s.reading,
    pasteText: s.pasteText,
    setPasteText: s.setPasteText,
    resetFileRef: s.resetFileRef,
    rows,
    mappedRequired,
    runSummary,
    showingValidate,
    resumeActive,
    shownErrors: resolveShownErrors(showingValidate, showingRun, s.dry, s.run, localIssues),
    showingRunErrors: !showingValidate && showingRun,
    replayNote: formatReplayNote(runSummary, importLabel),
    busyLocked: s.busy !== null || s.reading,
    ...inputActions,
    ...runActions,
    cancelImport: () => s.cancelRef.current?.abort(),
    downloadErrors: (issues: ImportResult["errors"]) =>
      triggerCsvDownload(`import-errors-${s.run?.fileName ?? s.file?.name ?? "conversions"}.csv`, errorsToCsv(issues)),
    downloadTemplate: () => triggerCsvDownload("conversions-sample.csv", IMPORT_CSV_TEMPLATE),
  };
}
