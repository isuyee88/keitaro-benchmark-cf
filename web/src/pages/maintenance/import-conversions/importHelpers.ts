/**
 * @module web/src/pages/maintenance/import-conversions/importHelpers
 * Pure file parsing, run-resolution, error-formatting, and CSV download helpers for Import Conversions.
 */
import { formatNumber } from "../../../lib/display-format";
import {
  ImportAbortedError,
  createImportRun,
  summarizeRun,
  type ImportInput,
  type ImportMapping,
  type ImportRunState,
} from "../../../lib/import-conversions";
import { parseImportText } from "../../../lib/import-paste";
import { MAX_DATA_ROWS, MAX_FILE_BYTES, type CsvFile } from "./types";

/** Translation helper signature used across Import Conversions hooks. */
export type ImportLabelFn = (key: string, defaultValue: string, values?: Record<string, unknown>) => string;

/**
 * Triggers a client-side CSV file download and revokes the object URL.
 */
export function triggerCsvDownload(filename: string, content: string): void {
  const blob = new Blob([content], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Validates file size/row limits and parses a CSV/TSV File into headers, rows, and auto-detected column mapping.
 */
export async function readAndParseImportFile(
  f: File,
  importLabel: ImportLabelFn,
): Promise<{ ok: true; file: CsvFile; mapping: ImportMapping } | { ok: false; error: string }> {
  if (f.size > MAX_FILE_BYTES) {
    const mb = (f.size / 1024 / 1024).toFixed(1);
    return {
      ok: false,
      error: importLabel("maintenance.import.fileTooLarge", `File is too large (${mb} MB); max 10 MB.`, { mb }),
    };
  }
  const text = await f.text();
  const parsed = parseImportText(text, importLabel);
  if (parsed.data.length === 0) {
    return {
      ok: false,
      error: importLabel("maintenance.import.csvNeedsRows", "CSV needs a header row and at least one data row."),
    };
  }
  if (parsed.data.length > MAX_DATA_ROWS) {
    const rowsText = formatNumber(parsed.data.length);
    return {
      ok: false,
      error: importLabel(
        "maintenance.import.tooManyRows",
        `Too many rows (${rowsText}); max ${formatNumber(MAX_DATA_ROWS)} per file.`,
        { rows: rowsText, max: formatNumber(MAX_DATA_ROWS) },
      ),
    };
  }
  return { ok: true, file: { name: f.name, headers: parsed.headers, data: parsed.data }, mapping: parsed.mapping };
}

/**
 * Resolves an existing resumable same-generation run or creates a fresh {@link ImportRunState}.
 */
export function resolveImportRun(args: {
  mode: "auto" | "resume";
  current: ImportRunState | null;
  generation: number;
  fingerprint: string;
  rows: ImportInput[];
  fileName: string;
  importLabel: ImportLabelFn;
  bumpGeneration: () => number;
}): ImportRunState {
  const { mode, generation, fingerprint, rows, fileName, importLabel, bumpGeneration } = args;
  let current = args.current;
  if (mode === "auto" && current != null) {
    const activeSame = current.generation === generation && current.fingerprint === fingerprint;
    if (!(activeSame && !summarizeRun(current).completed)) current = null;
  }
  if (!current || current.fingerprint !== fingerprint || current.running) {
    const nextGen = bumpGeneration();
    current = createImportRun({
      rows,
      dryRun: false,
      fileName,
      fingerprint,
      generation: nextGen,
      t: importLabel,
    });
  }
  return current;
}

/**
 * Formats an import execution exception into a user-facing error string, or `null` when intentionally aborted.
 */
export function formatImportError(err: unknown, aborted: boolean, importLabel: ImportLabelFn): string | null {
  if (err instanceof ImportAbortedError) {
    return importLabel(
      "maintenance.import.importPaused",
      "Import paused: the file or mapping changed; completed chunks are kept but cannot be resumed.",
    );
  }
  if (aborted) return null;
  const msg = err instanceof Error ? err.message : "";
  return msg || importLabel("maintenance.import.importFailed", "Import failed");
}
