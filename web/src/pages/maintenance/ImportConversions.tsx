// ImportConversions.tsx —— Maintenance → Import conversions（F7 #10）。
// CSV 上传 → 列映射 → 本地校验预览 → 服务端 dryRun/分片导入 → 错误报告下载。
// 服务端契约：POST /api/admin/conversions/import（≤200 行/请求，conversion_id 幂等）。
import { useMemo, useRef, useState } from "react";

import { parseCsv } from "../../lib/csv";
import {
  IMPORT_FIELDS,
  autoMap,
  errorsToCsv,
  importAll,
  toImportRows,
  validateRows,
  type ImportMapping,
  type ImportResult,
} from "../../lib/import-conversions";

import { useHelp } from "../../components/HelpPanel";

interface CsvFile {
  name: string;
  headers: string[];
  data: string[][];
}

/** 上传护栏：10 MB / 50,000 行；超限拒绝解析，避免浏览器长时间串行请求。 */
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_DATA_ROWS = 50_000;

export default function ImportConversions() {
  const help = useHelp();
  const [file, setFile] = useState<CsvFile | null>(null);
  const [mapping, setMapping] = useState<ImportMapping>({});
  const [dry, setDry] = useState<ImportResult | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState<"validate" | "import" | null>(null);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const rows = useMemo(() => (file ? toImportRows(file.data, mapping) : []), [file, mapping]);
  const localIssues = useMemo(() => validateRows(rows), [rows]);
  const mappedRequired = mapping.conversionId != null && mapping.clickId != null;

  const resetResults = () => {
    setDry(null);
    setResult(null);
    setError("");
  };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setError("");
    setProgress("");
    if (f.size > MAX_FILE_BYTES) {
      setFile(null);
      setError(`File is too large (${(f.size / 1024 / 1024).toFixed(1)} MB); max 10 MB.`);
      return;
    }
    try {
      const text = await f.text();
      const parsed = parseCsv(text);
      if (parsed.length < 2) {
        setFile(null);
        setError("CSV needs a header row and at least one data row.");
        return;
      }
      const [headers, ...data] = parsed;
      if (data.length > MAX_DATA_ROWS) {
        setFile(null);
        setError(`Too many rows (${data.length}); max ${MAX_DATA_ROWS.toLocaleString()} per file.`);
        return;
      }
      setFile({ name: f.name, headers, data });
      setMapping(autoMap(headers));
      resetResults();
    } catch (e: any) {
      setFile(null);
      setError(`Cannot read file: ${e?.message || "unknown error"}`);
    }
  };

  const run = async (dryRun: boolean) => {
    if (!file || !mappedRequired || rows.length === 0) return;
    setBusy(dryRun ? "validate" : "import");
    setError("");
    setProgress("");
    resetResults();
    try {
      const res = await importAll(rows, dryRun, (done, total) => setProgress(`Processed ${done} / ${total} rows`));
      if (dryRun) setDry(res);
      else setResult(res);
    } catch (e: any) {
      setError(e?.message || "Import failed");
    } finally {
      setBusy(null);
      setProgress("");
    }
  };

  const downloadErrors = (issues: ImportResult["errors"]) => {
    const blob = new Blob([errorsToCsv(issues)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `import-errors-${file?.name ?? "conversions"}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const shownErrors = result?.errors ?? dry?.errors ?? localIssues;

  return (
    <section data-testid="maintenance-import">
      <header className="mb-4 flex items-center gap-4">
        <h1 className="page-title mb-0">Import conversions</h1>
        <a
          className="tc-link"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            help.open("import");
          }}
        >
          How to import conversions?
        </a>
      </header>

      <p className="mb-4 max-w-3xl text-sm text-[var(--tc-muted)]">
        Upload a CSV, map its columns, then validate before importing. Import is idempotent by Conversion ID, so
        re-running the same file only skips existing rows. Files larger than 200 rows are sent in chunks.
      </p>

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <input
          ref={fileRef}
          type="file"
          accept=".csv,text/csv"
          className="sr-only"
          data-testid="import-file"
          onChange={(e) => void onFile(e.target.files?.[0])}
        />
        <button type="button" className="tc-btn" onClick={() => fileRef.current?.click()}>
          Choose CSV
        </button>
        {file && (
          <span className="text-sm text-[var(--tc-muted)]" data-testid="import-file-name">
            {file.name} · {file.data.length} data rows
          </span>
        )}
        {file && (
          <button
            type="button"
            className="tc-link ml-auto"
            onClick={() => {
              setFile(null);
              setMapping({});
              resetResults();
            }}
          >
            Clear
          </button>
        )}
      </div>

      {error && (
        <p
          className="mb-4 rounded border border-[var(--tc-danger-border)] bg-[var(--tc-danger-bg)] p-3 text-sm text-[var(--tc-neg)]"
          data-testid="import-error"
        >
          {error}
        </p>
      )}

      {file && (
        <>
          <div className="mb-6 grid max-w-4xl grid-cols-2 gap-3" data-testid="import-mapping">
            {IMPORT_FIELDS.map((f) => (
              <label key={f.key} className="flex items-center gap-3 text-sm">
                <span className="w-[130px] shrink-0 text-[var(--tc-muted)]">
                  {f.label}
                  {f.required && <span className="text-[var(--tc-danger-accent)]"> *</span>}
                </span>
                <select
                  aria-label={f.label}
                  data-testid={`import-map-${f.key}`}
                  className="tc-select w-full"
                  value={mapping[f.key] ?? ""}
                  onChange={(e) => {
                    const v = e.target.value;
                    setMapping((m) => ({ ...m, [f.key]: v === "" ? undefined : Number(v) }));
                    resetResults();
                  }}
                >
                  <option value="">— not mapped —</option>
                  {file.headers.map((h, i) => (
                    <option key={`${h}-${i}`} value={i}>
                      {h || `Column ${i + 1}`}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>

          {!mappedRequired && (
            <p className="mb-4 text-sm text-[var(--tc-danger-accent)]">
              Map both Conversion ID and Click ID to continue.
            </p>
          )}

          <div className="mb-4 overflow-x-auto" data-testid="import-preview">
            <table className="tc-table">
              <thead>
                <tr>
                  {IMPORT_FIELDS.map((f) => (
                    <th key={f.key}>{f.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, 5).map((r, i) => (
                  <tr key={i}>
                    {IMPORT_FIELDS.map((f) => (
                      <td key={f.key}>{r[f.key] || "—"}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mb-4 flex items-center gap-3">
            <button
              type="button"
              className="tc-btn"
              data-testid="import-validate"
              disabled={!mappedRequired || busy !== null}
              onClick={() => void run(true)}
            >
              {busy === "validate" ? "Validating…" : "Validate"}
            </button>
            <button
              type="button"
              className="tc-btn tc-btn-primary"
              data-testid="import-run"
              disabled={!mappedRequired || busy !== null}
              onClick={() => void run(false)}
            >
              {busy === "import" ? "Importing…" : "Import"}
            </button>
            {progress && <span className="text-sm text-[var(--tc-muted)]">{progress}</span>}
          </div>

          {(dry || result) && (
            <div
              className="mb-4 rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-4 text-sm"
              data-testid="import-summary"
            >
              {result ? (
                <p>
                  Imported: <strong>{result.inserted}</strong> inserted · <strong>{result.skipped}</strong> skipped ·{" "}
                  <strong>{result.failed}</strong> failed
                </p>
              ) : (
                <p>
                  Validated: <strong>{dry!.valid}</strong> valid · <strong>{dry!.skipped}</strong> already exist ·{" "}
                  <strong>{dry!.failed}</strong> invalid
                </p>
              )}
            </div>
          )}

          {shownErrors.length > 0 && (
            <div className="mb-4" data-testid="import-errors">
              <div className="mb-2 flex items-center gap-3">
                <h2 className="text-base font-medium">{result ? "Failed rows" : "Validation issues"}</h2>
                <button
                  type="button"
                  className="tc-link ml-auto"
                  data-testid="import-download-errors"
                  onClick={() => downloadErrors(shownErrors)}
                >
                  Download error report
                </button>
              </div>
              <table className="tc-table">
                <thead>
                  <tr>
                    <th>Row</th>
                    <th>Conversion ID</th>
                    <th>Field</th>
                    <th>Message</th>
                  </tr>
                </thead>
                <tbody>
                  {shownErrors.slice(0, 50).map((e, i) => (
                    <tr key={i}>
                      <td>{e.row}</td>
                      <td>{e.conversionId || "—"}</td>
                      <td>{e.field || "—"}</td>
                      <td>{e.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
