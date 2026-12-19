/**
 * @module web/src/pages/maintenance/import-conversions/useImportInputActions
 * File upload, paste parsing, column mapping updates, and reset actions for Import Conversions.
 */
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { formatNumber } from "../../../lib/display-format";
import {
  importFingerprint,
  type ImportMapping,
  type ImportResult,
  type ImportRunState,
} from "../../../lib/import-conversions";
import { importTextNeedsHeaderError, parseImportText, type ParsedImportText } from "../../../lib/import-paste";
import { readAndParseImportFile, type ImportLabelFn } from "./importHelpers";
import { MAX_DATA_ROWS, type CsvFile, type ImportViewMode } from "./types";

/**
 * Arguments for {@link useImportInputActions}.
 */
export interface UseImportInputActionsArgs {
  file: CsvFile | null;
  mapping: ImportMapping;
  pasteText: string;
  importLabel: ImportLabelFn;
  selectSeqRef: MutableRefObject<number>;
  readingRef: MutableRefObject<boolean>;
  fingerprintRef: MutableRefObject<string>;
  cancelRef: MutableRefObject<AbortController | null>;
  runRef: MutableRefObject<ImportRunState | null>;
  bumpGeneration: () => number;
  setFile: Dispatch<SetStateAction<CsvFile | null>>;
  setMapping: Dispatch<SetStateAction<ImportMapping>>;
  setReading: Dispatch<SetStateAction<boolean>>;
  setRun: Dispatch<SetStateAction<ImportRunState | null>>;
  setView: Dispatch<SetStateAction<ImportViewMode>>;
  setDry: Dispatch<SetStateAction<ImportResult | null>>;
  setProgress: Dispatch<SetStateAction<string>>;
  setError: Dispatch<SetStateAction<string>>;
  setPasteText: Dispatch<SetStateAction<string>>;
}

function resetRunSnapshot(args: UseImportInputActionsArgs) {
  args.cancelRef.current?.abort();
  args.bumpGeneration();
  args.runRef.current = null;
  args.setRun(null);
  args.setView(null);
  args.setDry(null);
  args.setProgress("");
  args.setError("");
}

async function handleFileSelection(args: UseImportInputActionsArgs, f: File) {
  const seq = ++args.selectSeqRef.current;
  args.readingRef.current = true;
  args.setReading(true);
  resetRunSnapshot(args);
  const reject = (message: string) => {
    if (seq !== args.selectSeqRef.current) return;
    args.setFile(null);
    args.setMapping({});
    args.fingerprintRef.current = "";
    args.setError(message);
  };
  try {
    const result = await readAndParseImportFile(f, args.importLabel);
    if (seq !== args.selectSeqRef.current) return;
    if (!result.ok) return reject(result.error);
    args.setFile(result.file);
    args.setMapping(result.mapping);
    args.fingerprintRef.current = importFingerprint(result.file, result.mapping);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "";
    reject(
      args.importLabel("maintenance.import.cannotRead", `Cannot read file: ${msg || "unknown error"}`, {
        message: msg,
      }),
    );
  } finally {
    if (seq === args.selectSeqRef.current) {
      args.readingRef.current = false;
      args.setReading(false);
    }
  }
}

function handlePasteApply(
  args: UseImportInputActionsArgs,
  applyTextInput: (name: string, p: ParsedImportText) => void,
) {
  try {
    const parsed = parseImportText(args.pasteText, args.importLabel);
    const problem = importTextNeedsHeaderError(parsed, args.importLabel);
    if (problem) return args.setError(problem);
    if (parsed.data.length > MAX_DATA_ROWS) {
      const rowsText = formatNumber(parsed.data.length);
      return args.setError(
        args.importLabel(
          "maintenance.import.tooManyPasteRows",
          `Too many rows (${rowsText}); max ${formatNumber(MAX_DATA_ROWS)} per paste.`,
          {
            rows: rowsText,
            max: formatNumber(MAX_DATA_ROWS),
          },
        ),
      );
    }
    applyTextInput(
      parsed.headerless
        ? args.importLabel("maintenance.import.pastedRowsNoHeader", "Pasted rows (no header)")
        : args.importLabel("maintenance.import.pastedRows", "Pasted rows"),
      parsed,
    );
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "";
    args.setError(
      args.importLabel("maintenance.import.cannotParsePaste", `Cannot parse pasted rows: ${msg || "unknown error"}`, {
        message: msg,
      }),
    );
  }
}

/**
 * Provides file upload, paste apply, column mapping update, and clear-all handlers for Import Conversions.
 */
export function useImportInputActions(args: UseImportInputActionsArgs) {
  const applyTextInput = (name: string, parsed: ParsedImportText) => {
    args.selectSeqRef.current += 1;
    args.readingRef.current = false;
    args.setReading(false);
    resetRunSnapshot(args);
    const nextFile = { name, headers: parsed.headers, data: parsed.data };
    args.setFile(nextFile);
    args.setMapping(parsed.mapping);
    args.fingerprintRef.current = importFingerprint(nextFile, parsed.mapping);
  };

  return {
    updateMapping: (fieldKey: keyof ImportMapping, colIndex: number | undefined) => {
      if (!args.file) return;
      const nextMapping = { ...args.mapping, [fieldKey]: colIndex };
      args.setMapping(nextMapping);
      args.fingerprintRef.current = importFingerprint(args.file, nextMapping);
      args.cancelRef.current?.abort();
      args.bumpGeneration();
      const cur = args.runRef.current;
      args.runRef.current = cur ? { ...cur, running: false } : null;
      args.setRun((prev) => (prev ? { ...prev, running: false } : prev));
      args.setView(null);
      args.setDry(null);
    },
    onFile: async (f: File | undefined) => {
      if (f) await handleFileSelection(args, f);
    },
    applyPaste: () => handlePasteApply(args, applyTextInput),
    clearAll: () => {
      resetRunSnapshot(args);
      args.setFile(null);
      args.setMapping({});
      args.fingerprintRef.current = "";
      args.setPasteText("");
    },
  };
}
