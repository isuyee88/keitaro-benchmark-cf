// ImportConversions.tsx —— Maintenance → Import conversions（F7 #10）。
// CSV 上传 → 列映射 → 本地校验预览 → 服务端 dryRun/分片导入 → 错误报告下载。
// 服务端契约：POST /api/admin/conversions/import（≤200 行/请求，conversion_id 幂等）。
// #616：同页同实例按片保存「已确认」回执与原源行号；中断后区分已确认 / 已发送结果未知 /
// 未发送，显式从第一个未知片续传。任一输入（文件/映射）变化都递增代数（generation），
// 旧代 run 永久失效（即使指纹回退），旧请求的晚回执不能回灌。state 一律用新对象提交。
// 启动一次新文件读取即失效旧实例，只有最近一次选择的读取结果会更新视图。
import { useMemo, useRef, useState } from "react";
import type { DataTableColumn } from "mantine-datatable";

import {
  IMPORT_CSV_TEMPLATE,
  IMPORT_SAMPLE_TEXT,
  importTextNeedsHeaderError,
  parseImportText,
  type ParsedImportText,
} from "../../lib/import-paste";
import {
  IMPORT_FIELDS,
  ImportAbortedError,
  advanceRun,
  createImportRun,
  errorsToCsv,
  importAll,
  importChunk,
  importFingerprint,
  summarizeRun,
  toImportRows,
  validateRows,
  type ImportInput,
  type ImportMapping,
  type ImportResult,
  type ImportRunState,
  type LocalIssue,
} from "../../lib/import-conversions";

import TcDataTable from "../../components/TcDataTable";
import { useHelp } from "../../components/HelpPanel";
import { formatNumber } from "../../lib/display-format";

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
  const [run, setRun] = useState<ImportRunState | null>(null);
  // 当前用户动作：最近一次 Validate / Import 决定主视图；输入变化后重置。
  const [view, setView] = useState<"import" | "validate" | null>(null);
  // 活跃代数：任一输入变化即递增，渲染据此隐藏旧代 run 的续传。
  const [generation, setGeneration] = useState(0);
  const [busy, setBusy] = useState<"validate" | "import" | null>(null);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  // 读取新文件期间为 true（渲染用）；与 readingRef 同步，阻止读文件时导入旧文件。
  const [reading, setReading] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  // runRef/genRef/fingerprintRef 是同步事实源（React state 为渲染快照）。
  const runRef = useRef<ImportRunState | null>(null);
  const genRef = useRef(0);
  const fingerprintRef = useRef("");
  // 同步单飞锁：同一 JS 任务内连点两次也只会推进一次（仅 disabled 不够，state 更新是异步的）。
  const busyRef = useRef<"validate" | "import" | null>(null);
  const cancelRef = useRef<AbortController | null>(null);
  // 文件选择序号：只有最近一次选择的读取结果能更新视图（慢 A 不能覆盖快 B）。
  const selectSeqRef = useRef(0);
  const readingRef = useRef(false);

  const rows = useMemo(() => (file ? toImportRows(file.data, mapping) : []), [file, mapping]);
  const localIssues = useMemo(() => validateRows(rows), [rows]);
  const mappedRequired = mapping.revenue != null && mapping.clickId != null;

  const currentFingerprint = file ? importFingerprint(file, mapping) : "";
  const runSummary = run ? summarizeRun(run) : null;
  // 仅当同代 run 仍匹配当前文件+映射、且还有未完成片时才允许显式续传（指纹回退也不复活旧代）。
  const resumeActive =
    run != null &&
    runSummary != null &&
    !runSummary.completed &&
    run.generation === generation &&
    run.fingerprint === currentFingerprint;
  // 最近一次动作决定主视图；预检结果最新时优先于旧的导入汇总。
  const showingValidate = view === "validate" && dry != null;
  const showingRun = !showingValidate && runSummary != null;

  const resetDryOnly = () => {
    setDry(null);
    setError("");
    setProgress("");
  };

  /** 递增代数并同步到 state，使所有旧代 run 立即永久失效。 */
  const bumpGeneration = () => {
    const next = genRef.current + 1;
    genRef.current = next;
    setGeneration(next);
  };

  /** 应用解析后的文件/粘贴输入：中止旧请求、使旧 run 失效并写入新文件+映射。 */
  const applyTextInput = (name: string, parsed: ParsedImportText) => {
    selectSeqRef.current += 1;
    readingRef.current = false;
    setReading(false);
    cancelRef.current?.abort();
    bumpGeneration();
    runRef.current = null;
    setRun(null);
    setView(null);
    setDry(null);
    setProgress("");
    setError("");
    const nextFile = { name, headers: parsed.headers, data: parsed.data };
    const nextMapping = parsed.mapping;
    setFile(nextFile);
    setMapping(nextMapping);
    fingerprintRef.current = importFingerprint(nextFile, nextMapping);
  };

  /** 输入变化（文件/映射）时：取消在途请求、递增代数，并同步结束旧 run 快照。 */
  const invalidateInput = () => {
    cancelRef.current?.abort();
    bumpGeneration();
    const cur = runRef.current;
    const ended = cur ? { ...cur, running: false } : null;
    runRef.current = ended;
    setRun((prev) => (prev ? { ...prev, running: false } : prev));
    setView(null);
    setDry(null);
  };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    selectSeqRef.current += 1;
    const seq = selectSeqRef.current;
    readingRef.current = true;
    setReading(true);
    // 开始选择文件即让旧实例失效（不等 f.text() 返回、也覆盖读取/校验失败分支），
    // 暂停在途旧请求，读取期间禁止启动旧文件导入。
    cancelRef.current?.abort();
    bumpGeneration();
    runRef.current = null;
    setRun(null);
    setView(null);
    setDry(null);
    setProgress("");
    setError("");
    const reject = (message: string) => {
      if (seq !== selectSeqRef.current) return; // 更晚选择已接管
      setFile(null);
      setMapping({});
      fingerprintRef.current = "";
      setError(message);
    };
    try {
      if (f.size > MAX_FILE_BYTES) {
        reject(`File is too large (${(f.size / 1024 / 1024).toFixed(1)} MB); max 10 MB.`);
        return;
      }
      const text = await f.text();
      if (seq !== selectSeqRef.current) return; // 只接受最近一次选择
      const parsed = parseImportText(text);
      if (parsed.data.length === 0) {
        reject("CSV needs a header row and at least one data row.");
        return;
      }
      if (parsed.data.length > MAX_DATA_ROWS) {
        reject(`Too many rows (${parsed.data.length}); max ${formatNumber(MAX_DATA_ROWS)} per file.`);
        return;
      }
      const nextFile = { name: f.name, headers: parsed.headers, data: parsed.data };
      const nextMapping = parsed.mapping;
      setFile(nextFile);
      setMapping(nextMapping);
      fingerprintRef.current = importFingerprint(nextFile, nextMapping);
    } catch (e: any) {
      reject(`Cannot read file: ${e?.message || "unknown error"}`);
    } finally {
      if (seq === selectSeqRef.current) {
        readingRef.current = false;
        setReading(false);
      }
    }
  };

  const runValidate = async () => {
    if (!file || !mappedRequired || rows.length === 0) return;
    if (busyRef.current || readingRef.current) return;
    busyRef.current = "validate";
    setBusy("validate");
    setView("validate");
    setError("");
    setProgress("");
    const gen = genRef.current;
    try {
      const res = await importAll(rows, true, (done, total) => setProgress(`Processed ${done} / ${total} rows`));
      if (genRef.current === gen) setDry(res); // 输入已变则丢弃旧预检结果
    } catch (e: any) {
      if (genRef.current === gen) setError(e?.message || "Validation failed");
    } finally {
      busyRef.current = null;
      setBusy(null);
      setProgress("");
    }
  };

  /**
   * 真实导入。mode:
   *  - "auto"   ：同代未完成结果则续传，否则新起实例（重复导入仍幂等）。
   *  - "resume" ：显式从第一个未知片续传（Continue 按钮）。
   * 同步单飞：busyRef 在同一 JS 任务内立即生效，杜绝连点两次发出两笔首片 POST。
   */
  const runImport = async (mode: "auto" | "resume") => {
    if (!file || !mappedRequired || rows.length === 0) return;
    if (busyRef.current || readingRef.current) return;
    busyRef.current = "import";
    const fingerprint = importFingerprint(file, mapping);
    fingerprintRef.current = fingerprint;
    let current = runRef.current;
    if (mode === "auto" && current != null) {
      const activeSame = current.generation === genRef.current && current.fingerprint === fingerprint;
      // 同代未完成 → 续传；否则新起实例（重复导入仍幂等）。
      if (!(activeSame && !summarizeRun(current).completed)) current = null;
    }
    if (!current || current.fingerprint !== fingerprint || current.running) {
      // 新实例：递增代数，令任何旧代在途 run 即刻失效。
      bumpGeneration();
      current = createImportRun({ rows, dryRun: false, fileName: file.name, fingerprint, generation: genRef.current });
    }
    const runGeneration = current.generation;
    runRef.current = current;
    setRun(current);
    setView("import");
    setBusy("import");
    setError("");
    setProgress("");
    cancelRef.current = new AbortController();
    const signal = cancelRef.current.signal;
    const isActive = () => genRef.current === runGeneration && fingerprintRef.current === fingerprint;
    // 不可变提交：只在仍活跃时用新对象更新显示，晚回执/旧代 run 不会回灌。
    const commitRun = (next: ImportRunState) => {
      if (isActive()) {
        runRef.current = next;
        setRun(next);
      }
    };
    try {
      await advanceRun(current, {
        send: (chunkRows, sig) => importChunk(chunkRows, false, sig),
        signal,
        isStale: () => !isActive(),
        onAdvance: commitRun,
        onProgress: (done, total) => {
          if (isActive()) setProgress(`Processed ${done} / ${total} rows`);
        },
      });
    } catch (e: any) {
      if (e instanceof ImportAbortedError) {
        if (isActive())
          setError("Import paused: the file or mapping changed; completed chunks are kept but cannot be resumed.");
      } else if (signal.aborted) {
        // 用户点取消 / 换文件取消：保持 unknown 状态供同代续传。
      } else if (isActive()) {
        setError(e?.message || "Import failed");
      }
    } finally {
      busyRef.current = null;
      cancelRef.current = null;
      setBusy(null);
      setProgress("");
      if (isActive() && runRef.current) setRun(runRef.current);
    }
  };

  const cancelImport = () => {
    cancelRef.current?.abort();
  };

  const downloadErrors = (issues: ImportResult["errors"]) => {
    const sourceName = run?.fileName ?? file?.name ?? "conversions";
    const blob = new Blob([errorsToCsv(issues)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `import-errors-${sourceName}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const applyPaste = () => {
    try {
      const parsed = parseImportText(pasteText);
      const problem = importTextNeedsHeaderError(parsed);
      if (problem) {
        setError(problem);
        return;
      }
      if (parsed.data.length > MAX_DATA_ROWS) {
        setError(`Too many rows (${parsed.data.length}); max ${formatNumber(MAX_DATA_ROWS)} per paste.`);
        return;
      }
      applyTextInput(parsed.headerless ? "Pasted rows (no header)" : "Pasted rows", parsed);
    } catch (e: any) {
      setError(`Cannot parse pasted rows: ${e?.message || "unknown error"}`);
    }
  };

  const downloadTemplate = () => {
    const blob = new Blob([IMPORT_CSV_TEMPLATE], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "conversions-sample.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  // 错误表：预检最新时展示当前预检错误；否则展示导入已确认失败行（原源行号）；再回退本地预校验。
  const shownErrors = showingValidate ? dry!.errors : showingRun ? run!.confirmedErrors : (dry?.errors ?? localIssues);
  const showingRunErrors = !showingValidate && showingRun;

  // 重放片回执中的 skipped 只可记为「重放时已有或片内重复输入」，不能归属首次请求。
  const replayNote =
    runSummary && runSummary.replaySkipped > 0
      ? `${runSummary.replaySkipped} row(s) reported as skipped by a replayed request — they may already have existed or been duplicate input, and cannot be attributed to the original request.`
      : null;

  const busyLocked = busy !== null || reading;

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
        Paste rows from Excel/Google Sheets or upload a CSV/TSV file, map its columns, then validate before importing.
        Import is idempotent by Conversion ID, so re-running the same data only skips existing rows. Files larger than
        200 rows are sent in chunks.
      </p>

      <div
        className="mb-6 max-w-4xl rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-4"
        data-testid="import-paste-panel"
      >
        <div className="mb-2 flex flex-wrap items-center gap-3">
          <h2 className="text-base font-medium">Paste conversion rows</h2>
          <button
            type="button"
            className="tc-link"
            data-testid="import-sample"
            onClick={() => {
              setPasteText(IMPORT_SAMPLE_TEXT);
              setError("");
            }}
          >
            Load sample
          </button>
          <button type="button" className="tc-link" data-testid="import-template-download" onClick={downloadTemplate}>
            Download CSV sample
          </button>
        </div>
        <ul className="mb-3 list-disc space-y-1 pl-5 text-xs text-[var(--tc-muted)]">
          <li>
            Paste <strong>10–50 rows</strong> directly from Excel/Google Sheets (Tab-separated) or CSV text separated by{" "}
            <code>comma</code> or <code>semicolon</code>.
          </li>
          <li>
            Required columns: <strong>Click ID / Sub ID</strong> and <strong>Revenue</strong> (headers like{" "}
            <code>click_id</code>, <code>subid</code>, <code>revenue</code>, <code>amount</code> are auto-mapped).
            <strong> Conversion ID is optional</strong> — if omitted, a stable ID is derived from Click ID + status.
          </li>
          <li>
            Optional columns: <code>conversion_id</code>, <code>status</code>, <code>payout</code> (commission),{" "}
            <code>cost</code>, <code>currency</code> (default USD), <code>campaign_id</code>, <code>offer_id</code>,{" "}
            <code>flow_id</code>, <code>landing_id</code>, <code>source_id</code>, <code>unique</code>.
          </li>
          <li>
            Amounts are plain numbers; negative values are allowed for rejected clawbacks. Without a header row the
            column order is: <code>click_id, revenue, status, payout, currency</code>.
          </li>
          <li>
            Excel file? Copy the cells and paste here, or export/save as <strong>CSV UTF-8</strong> and upload below.
          </li>
        </ul>
        <pre
          className="mb-3 overflow-x-auto rounded border border-[var(--tc-border)] bg-[var(--tc-bg)] p-2 text-xs"
          data-testid="import-sample-format"
        >
          {IMPORT_SAMPLE_TEXT}
        </pre>
        <label htmlFor="import-paste" className="mb-1 block text-sm font-medium">
          Paste conversions
        </label>
        <textarea
          id="import-paste"
          data-testid="import-paste"
          className="tc-input mb-3 min-h-[120px] w-full font-mono text-xs"
          value={pasteText}
          onChange={(e) => setPasteText(e.target.value)}
          placeholder={IMPORT_SAMPLE_TEXT}
        />
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className="tc-btn"
            data-testid="import-paste-apply"
            disabled={reading || busyLocked}
            onClick={applyPaste}
          >
            Use pasted rows
          </button>
          {pasteText && (
            <button type="button" className="tc-link" onClick={() => setPasteText("")}>
              Clear pasted text
            </button>
          )}
        </div>
      </div>

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <input
          ref={fileRef}
          type="file"
          accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
          className="sr-only"
          data-testid="import-file"
          onChange={(e) => {
            // #1547：选完即清空 input value，使同一文件再次选择也能触发 change 重新读取。
            const picked = e.target.files?.[0];
            e.target.value = "";
            void onFile(picked);
          }}
        />
        <button type="button" className="tc-btn" onClick={() => fileRef.current?.click()}>
          Choose CSV / TSV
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
              cancelRef.current?.abort();
              setFile(null);
              setMapping({});
              fingerprintRef.current = "";
              bumpGeneration();
              runRef.current = null;
              setRun(null);
              setView(null);
              setDry(null);
              resetDryOnly();
              setPasteText("");
            }}
          >
            Clear
          </button>
        )}
      </div>

      {error && (
        <p
          role="alert"
          className="mb-4 rounded border border-[var(--tc-danger-border)] bg-[var(--tc-danger-bg)] p-3 text-sm text-[var(--tc-neg)]"
          data-testid="import-error"
        >
          {error}
        </p>
      )}

      {file && (
        <>
          <div className="mb-6 grid max-w-4xl grid-cols-1 gap-3 sm:grid-cols-2" data-testid="import-mapping">
            {IMPORT_FIELDS.map((f) => (
              <label key={f.key} className="flex flex-col gap-1 text-sm sm:flex-row sm:items-center sm:gap-3">
                <span className="shrink-0 text-[var(--tc-muted)] sm:w-[130px]">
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
                    const nextMapping = { ...mapping, [f.key]: v === "" ? undefined : Number(v) };
                    setMapping(nextMapping);
                    fingerprintRef.current = importFingerprint(file, nextMapping);
                    // 映射变化：结束旧代 run 快照（保留已确认汇总但清 running），允许新代合法导入。
                    invalidateInput();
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
              Map both Click ID (Sub ID) and Revenue to continue.
            </p>
          )}

          <div className="mb-4 overflow-x-auto" data-testid="import-preview">
            <TcDataTable<ImportInput & { __i: number }>
              rows={rows.slice(0, 5).map((r, i) => ({ ...r, __i: i }))}
              getKey={(r) => String(r.__i)}
              resizableColumns
              storeColumnsKey="import-conversions.columns.v1"
              columnToggleKey="import-conversions.columns-visible.v1"
              emptyText="No rows to preview."
              columns={
                [
                  ...IMPORT_FIELDS.map((f) => ({
                    accessor: f.key,
                    title: f.label,
                    render: (r: ImportInput & { __i: number }) => <>{r[f.key] || "—"}</>,
                  })),
                ] satisfies DataTableColumn<ImportInput & { __i: number }>[]
              }
            />
          </div>

          <div className="mb-4 flex items-center gap-3">
            <button
              type="button"
              className="tc-btn"
              data-testid="import-validate"
              disabled={!mappedRequired || busyLocked}
              onClick={() => void runValidate()}
            >
              {busy === "validate" ? "Validating…" : "Validate"}
            </button>
            <button
              type="button"
              className="tc-btn tc-btn-primary"
              data-testid="import-run"
              disabled={!mappedRequired || busyLocked || run?.running === true}
              onClick={() => void runImport("auto")}
            >
              {busy === "import" ? "Importing…" : "Import"}
            </button>
            {resumeActive && (
              <button
                type="button"
                className="tc-btn"
                data-testid="import-continue"
                disabled={busyLocked || run?.running === true}
                onClick={() => void runImport("resume")}
              >
                {busy === "import" ? "Importing…" : "Continue from next chunk"}
              </button>
            )}
            {run?.running === true && (
              <button
                type="button"
                className="tc-link"
                data-testid="import-cancel"
                disabled={busy === null}
                onClick={cancelImport}
              >
                Cancel
              </button>
            )}
            {progress && (
              <span role="status" data-testid="import-progress" className="text-sm text-[var(--tc-muted)]">
                {progress}
              </span>
            )}
          </div>

          {(dry || runSummary) && (
            <div
              role="status"
              className="mb-4 rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-4 text-sm"
              data-testid="import-summary"
            >
              {showingValidate ? (
                <p>
                  Validated: <strong>{dry!.valid}</strong> valid · <strong>{dry!.skipped}</strong> already exist ·{" "}
                  <strong>{dry!.failed}</strong> invalid
                </p>
              ) : runSummary ? (
                runSummary.completed ? (
                  <p>
                    Imported: <strong>{runSummary.confirmedInserted}</strong> inserted ·{" "}
                    <strong>{runSummary.confirmedSkipped}</strong> skipped ·{" "}
                    <strong>{runSummary.confirmedFailed}</strong> failed
                  </p>
                ) : (
                  <div className="space-y-1">
                    <p>
                      Confirmed: <strong>{runSummary.confirmedInserted}</strong> inserted ·{" "}
                      <strong>{runSummary.confirmedSkipped}</strong> skipped ·{" "}
                      <strong>{runSummary.confirmedFailed}</strong> failed
                    </p>
                    <p>
                      Sent, result unknown: <strong>{runSummary.unknownRows}</strong> rows · Not yet sent:{" "}
                      <strong>{runSummary.unsentRows}</strong> rows
                    </p>
                    {run?.interruptedReason && (
                      <p className="text-xs text-[var(--tc-muted)]">{run.interruptedReason}</p>
                    )}
                  </div>
                )
              ) : dry ? (
                <p>
                  Validated: <strong>{dry!.valid}</strong> valid · <strong>{dry!.skipped}</strong> already exist ·{" "}
                  <strong>{dry!.failed}</strong> invalid
                </p>
              ) : null}
              {showingValidate && runSummary && (
                <p className="mt-2 text-xs text-[var(--tc-muted)]">
                  Previous import: {runSummary.confirmedInserted} inserted · {runSummary.confirmedSkipped} skipped ·{" "}
                  {runSummary.confirmedFailed} failed
                </p>
              )}
              {replayNote && !showingValidate && <p className="mt-2 text-xs text-[var(--tc-muted)]">{replayNote}</p>}
            </div>
          )}

          {shownErrors.length > 0 && (
            <div className="mb-4" data-testid="import-errors">
              <div className="mb-2 flex items-center gap-3">
                <h2 className="text-base font-medium">{showingRunErrors ? "Failed rows" : "Validation issues"}</h2>
                <button
                  type="button"
                  className="tc-link ml-auto"
                  data-testid="import-download-errors"
                  onClick={() => downloadErrors(shownErrors)}
                >
                  Download error report
                </button>
              </div>
              <TcDataTable<LocalIssue & { __i: number }>
                rows={shownErrors.slice(0, 50).map((e, i) => ({ ...e, __i: i }))}
                getKey={(e) => String(e.__i)}
                resizableColumns
                storeColumnsKey="import-conversions-issues.columns.v1"
                columnToggleKey="import-conversions-issues.columns-visible.v1"
                emptyText="No issues found."
                columns={
                  [
                    { accessor: "row", title: "Row", render: (e) => <>{e.row}</> },
                    { accessor: "conversionId", title: "Conversion ID", render: (e) => <>{e.conversionId || "—"}</> },
                    { accessor: "field", title: "Field", render: (e) => <>{e.field || "—"}</> },
                    { accessor: "message", title: "Message", render: (e) => <>{e.message}</> },
                  ] satisfies DataTableColumn<LocalIssue & { __i: number }>[]
                }
              />
              {shownErrors.length > 50 && (
                <p className="mt-2 text-xs text-[var(--tc-muted)]" data-testid="import-errors-truncated">
                  Showing the first 50 of {shownErrors.length} issues. Download the error report for the complete list.
                </p>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
