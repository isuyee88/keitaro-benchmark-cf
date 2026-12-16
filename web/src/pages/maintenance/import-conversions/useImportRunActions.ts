/**
 * @module web/src/pages/maintenance/import-conversions/useImportRunActions
 * Dry-run validation and resumable chunked import execution actions for Import Conversions.
 */
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import {
  advanceRun,
  importAll,
  importChunk,
  importFingerprint,
  type ImportInput,
  type ImportMapping,
  type ImportResult,
  type ImportRunState,
} from "../../../lib/import-conversions";
import { formatImportError, resolveImportRun, type ImportLabelFn } from "./importHelpers";
import type { CsvFile, ImportBusyState, ImportViewMode } from "./types";

/**
 * Arguments for {@link useImportRunActions}.
 */
export interface UseImportRunActionsArgs {
  file: CsvFile | null;
  mapping: ImportMapping;
  mappedRequired: boolean;
  rows: ImportInput[];
  importLabel: ImportLabelFn;
  genRef: MutableRefObject<number>;
  runRef: MutableRefObject<ImportRunState | null>;
  fingerprintRef: MutableRefObject<string>;
  busyRef: MutableRefObject<ImportBusyState>;
  cancelRef: MutableRefObject<AbortController | null>;
  readingRef: MutableRefObject<boolean>;
  bumpGeneration: () => number;
  setDry: Dispatch<SetStateAction<ImportResult | null>>;
  setRun: Dispatch<SetStateAction<ImportRunState | null>>;
  setView: Dispatch<SetStateAction<ImportViewMode>>;
  setBusy: Dispatch<SetStateAction<ImportBusyState>>;
  setProgress: Dispatch<SetStateAction<string>>;
  setError: Dispatch<SetStateAction<string>>;
}

async function executeValidation(args: UseImportRunActionsArgs) {
  const { rows, importLabel, genRef, busyRef, setBusy, setView, setError, setProgress, setDry } = args;
  busyRef.current = "validate";
  setBusy("validate");
  setView("validate");
  setError("");
  setProgress("");
  const gen = genRef.current;
  try {
    const res = await importAll(
      rows,
      true,
      (done, total) =>
        setProgress(importLabel("maintenance.import.progress", `Processed ${done} / ${total} rows`, { done, total })),
      importLabel,
    );
    if (genRef.current === gen) setDry(res);
  } catch (e: unknown) {
    if (genRef.current === gen) {
      const msg = e instanceof Error ? e.message : "";
      setError(msg || importLabel("maintenance.import.validationFailed", "Validation failed"));
    }
  } finally {
    busyRef.current = null;
    setBusy(null);
    setProgress("");
  }
}

async function executeChunkedImport(args: UseImportRunActionsArgs, mode: "auto" | "resume") {
  const { file, mapping, rows, importLabel, genRef, runRef, fingerprintRef, busyRef, cancelRef } = args;
  if (!file) return;
  busyRef.current = "import";
  const fingerprint = importFingerprint(file, mapping);
  fingerprintRef.current = fingerprint;
  const current = resolveImportRun({
    mode,
    current: runRef.current,
    generation: genRef.current,
    fingerprint,
    rows,
    fileName: file.name,
    importLabel,
    bumpGeneration: args.bumpGeneration,
  });
  const runGeneration = current.generation;
  runRef.current = current;
  args.setRun(current);
  args.setView("import");
  args.setBusy("import");
  args.setError("");
  args.setProgress("");
  cancelRef.current = new AbortController();
  const signal = cancelRef.current.signal;
  const isActive = () => genRef.current === runGeneration && fingerprintRef.current === fingerprint;
  try {
    await advanceRun(current, {
      send: (chunkRows, sig) => importChunk(chunkRows, false, sig),
      signal,
      isStale: () => !isActive(),
      t: importLabel,
      onAdvance: (next) => {
        if (!isActive()) return;
        runRef.current = next;
        args.setRun(next);
      },
      onProgress: (done, total) => {
        if (isActive()) {
          args.setProgress(
            importLabel("maintenance.import.progress", `Processed ${done} / ${total} rows`, { done, total }),
          );
        }
      },
    });
  } catch (e: unknown) {
    const message = isActive() ? formatImportError(e, signal.aborted, importLabel) : null;
    if (message) args.setError(message);
  } finally {
    busyRef.current = null;
    cancelRef.current = null;
    args.setBusy(null);
    args.setProgress("");
    if (isActive() && runRef.current) args.setRun(runRef.current);
  }
}

/**
 * Provides `runValidate` and `runImport` handlers guarded by synchronous single-flight locks and generation checks.
 */
export function useImportRunActions(args: UseImportRunActionsArgs) {
  const canStartNow = () =>
    Boolean(
      args.file && args.mappedRequired && args.rows.length > 0 && !args.busyRef.current && !args.readingRef.current,
    );
  return {
    runValidate: async () => {
      if (canStartNow()) await executeValidation(args);
    },
    runImport: async (mode: "auto" | "resume") => {
      if (canStartNow()) await executeChunkedImport(args, mode);
    },
  };
}
