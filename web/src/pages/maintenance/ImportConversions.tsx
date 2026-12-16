// ImportConversions.tsx —— Maintenance → Import conversions（F7 #10）。
// CSV 上传 → 列映射 → 本地校验预览 → 服务端 dryRun/分片导入 → 错误报告下载。
// 服务端契约：POST /api/admin/conversions/import（≤200 行/请求，conversion_id 幂等）。
// #616：同页同实例按片保存「已确认」回执与原源行号；中断后区分已确认 / 已发送结果未知 /
// 未发送，显式从第一个未知片续传。任一输入（文件/映射）变化都递增代数（generation），
// 旧代 run 永久失效（即使指纹回退），旧请求的晚回执不能回灌。state 一律用新对象提交。
// 启动一次新文件读取即失效旧实例，只有最近一次选择的读取结果会更新视图。
import { Button, FileButton, NativeSelect, Textarea, UnstyledButton } from "@mantine/core";
import { useCallback, useMemo, useRef, useState } from "react";
import type { DataTableColumn } from "mantine-datatable";
import { useTranslation } from "react-i18next";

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
  const { t } = useTranslation();
  const importLabel = useCallback(
    (key: string, defaultValue: string, values?: Record<string, unknown>): string => t(key, defaultValue, values ?? {}),
    [t],
  );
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
  const resetFileRef = useRef<() => void>(null);
  const fieldLabel = (field: { key: string; label: string }) =>
    t(`maintenance.import.field.${field.key}`, { defaultValue: field.label });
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
  const localIssues = useMemo(() => validateRows(rows, importLabel), [rows, importLabel]);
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
        const mb = (f.size / 1024 / 1024).toFixed(1);
        reject(
          t("maintenance.import.fileTooLarge", {
            mb,
            defaultValue: `File is too large (${mb} MB); max 10 MB.`,
          }),
        );
        return;
      }
      const text = await f.text();
      if (seq !== selectSeqRef.current) return; // 只接受最近一次选择
      const parsed = parseImportText(text, importLabel);
      if (parsed.data.length === 0) {
        reject(
          t("maintenance.import.csvNeedsRows", {
            defaultValue: "CSV needs a header row and at least one data row.",
          }),
        );
        return;
      }
      if (parsed.data.length > MAX_DATA_ROWS) {
        const rowsText = formatNumber(parsed.data.length);
        reject(
          t("maintenance.import.tooManyRows", {
            rows: rowsText,
            max: formatNumber(MAX_DATA_ROWS),
            defaultValue: `Too many rows (${rowsText}); max ${formatNumber(MAX_DATA_ROWS)} per file.`,
          }),
        );
        return;
      }
      const nextFile = { name: f.name, headers: parsed.headers, data: parsed.data };
      const nextMapping = parsed.mapping;
      setFile(nextFile);
      setMapping(nextMapping);
      fingerprintRef.current = importFingerprint(nextFile, nextMapping);
    } catch (e: any) {
      reject(
        t("maintenance.import.cannotRead", {
          message: e?.message || t("common.unknown", { defaultValue: "unknown error" }),
          defaultValue: `Cannot read file: ${e?.message || "unknown error"}`,
        }),
      );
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
      const res = await importAll(
        rows,
        true,
        (done, total) =>
          setProgress(
            t("maintenance.import.progress", {
              done,
              total,
              defaultValue: `Processed ${done} / ${total} rows`,
            }),
          ),
        importLabel,
      );
      if (genRef.current === gen) setDry(res); // 输入已变则丢弃旧预检结果
    } catch (e: any) {
      if (genRef.current === gen)
        setError(e?.message || t("maintenance.import.validationFailed", { defaultValue: "Validation failed" }));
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
      current = createImportRun({
        rows,
        dryRun: false,
        fileName: file.name,
        fingerprint,
        generation: genRef.current,
        t: importLabel,
      });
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
        t: importLabel,
        onAdvance: commitRun,
        onProgress: (done, total) => {
          if (isActive())
            setProgress(
              t("maintenance.import.progress", {
                done,
                total,
                defaultValue: `Processed ${done} / ${total} rows`,
              }),
            );
        },
      });
    } catch (e: any) {
      if (e instanceof ImportAbortedError) {
        if (isActive())
          setError(
            t("maintenance.import.importPaused", {
              defaultValue:
                "Import paused: the file or mapping changed; completed chunks are kept but cannot be resumed.",
            }),
          );
      } else if (signal.aborted) {
        // 用户点取消 / 换文件取消：保持 unknown 状态供同代续传。
      } else if (isActive()) {
        setError(e?.message || t("maintenance.import.importFailed", { defaultValue: "Import failed" }));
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
      const parsed = parseImportText(pasteText, importLabel);
      const problem = importTextNeedsHeaderError(parsed, importLabel);
      if (problem) {
        setError(problem);
        return;
      }
      if (parsed.data.length > MAX_DATA_ROWS) {
        const rowsText = formatNumber(parsed.data.length);
        setError(
          t("maintenance.import.tooManyPasteRows", {
            rows: rowsText,
            max: formatNumber(MAX_DATA_ROWS),
            defaultValue: `Too many rows (${rowsText}); max ${formatNumber(MAX_DATA_ROWS)} per paste.`,
          }),
        );
        return;
      }
      applyTextInput(
        parsed.headerless
          ? t("maintenance.import.pastedRowsNoHeader", { defaultValue: "Pasted rows (no header)" })
          : t("maintenance.import.pastedRows", { defaultValue: "Pasted rows" }),
        parsed,
      );
    } catch (e: any) {
      setError(
        t("maintenance.import.cannotParsePaste", {
          message: e?.message || t("common.unknown", { defaultValue: "unknown error" }),
          defaultValue: `Cannot parse pasted rows: ${e?.message || "unknown error"}`,
        }),
      );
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
      ? t("maintenance.import.replayNote", {
          count: runSummary.replaySkipped,
          defaultValue: `${runSummary.replaySkipped} row(s) reported as skipped by a replayed request — they may already have existed or been duplicate input, and cannot be attributed to the original request.`,
        })
      : null;

  const busyLocked = busy !== null || reading;

  return (
    <section data-testid="maintenance-import">
      <header className="mb-4 flex items-center gap-4">
        <h1 className="page-title mb-0">{t("maintenance.import.title", { defaultValue: "Import conversions" })}</h1>
        <a
          className="tc-link"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            help.open("import");
          }}
        >
          {t("maintenance.import.help", { defaultValue: "How to import conversions?" })}
        </a>
      </header>

      <p className="mb-4 max-w-3xl text-sm text-[var(--tc-muted)]">
        {t("maintenance.import.intro", {
          defaultValue:
            "Paste rows from Excel/Google Sheets or upload a CSV/TSV file, map its columns, then validate before importing. Import is idempotent by Conversion ID, so re-running the same data only skips existing rows. Files larger than 200 rows are sent in chunks.",
        })}
      </p>

      <div
        className="mb-6 max-w-4xl rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-4"
        data-testid="import-paste-panel"
      >
        <div className="mb-2 flex flex-wrap items-center gap-3">
          <h2 className="text-base font-medium">
            {t("maintenance.import.pasteTitle", { defaultValue: "Paste conversion rows" })}
          </h2>
          <UnstyledButton
            type="button"
            className="tc-link"
            data-testid="import-sample"
            onClick={() => {
              setPasteText(IMPORT_SAMPLE_TEXT);
              setError("");
            }}
          >
            {t("maintenance.import.loadSample", { defaultValue: "Load sample" })}
          </UnstyledButton>
          <UnstyledButton
            type="button"
            className="tc-link"
            data-testid="import-template-download"
            onClick={downloadTemplate}
          >
            {t("maintenance.import.downloadSample", { defaultValue: "Download CSV sample" })}
          </UnstyledButton>
        </div>
        <ul className="mb-3 list-disc space-y-1 pl-5 text-xs text-[var(--tc-muted)]">
          <li>
            {t("maintenance.import.li1Before", { defaultValue: "Paste " })}
            <strong>{t("maintenance.import.li1Rows", { defaultValue: "10–50 rows" })}</strong>
            {t("maintenance.import.li1After", {
              defaultValue: " directly from Excel/Google Sheets (Tab-separated) or CSV text separated by ",
            })}
            <code>{t("maintenance.import.comma", { defaultValue: "comma" })}</code>
            {t("maintenance.import.or", { defaultValue: " or " })}
            <code>{t("maintenance.import.semicolon", { defaultValue: "semicolon" })}</code>.
          </li>
          <li>
            {t("maintenance.import.li2Required", { defaultValue: "Required columns: " })}
            <strong>{t("maintenance.import.li2ClickId", { defaultValue: "Click ID / Sub ID" })}</strong>
            {t("maintenance.import.li2And", { defaultValue: " and " })}
            <strong>{t("maintenance.import.li2Revenue", { defaultValue: "Revenue" })}</strong>
            {t("maintenance.import.li2Headers", { defaultValue: " (headers like " })}
            <code>click_id</code>, <code>subid</code>, <code>revenue</code>, <code>amount</code>
            {t("maintenance.import.li2AutoMapped", { defaultValue: " are auto-mapped)." })}{" "}
            <strong>{t("maintenance.import.li2Optional", { defaultValue: "Conversion ID is optional" })}</strong>
            {t("maintenance.import.li2Derived", {
              defaultValue: " — if omitted, a stable ID is derived from Click ID + status.",
            })}
          </li>
          <li>
            {t("maintenance.import.li3Optional", { defaultValue: "Optional columns: " })}
            <code>conversion_id</code>, <code>status</code>, <code>payout</code>
            {t("maintenance.import.li3Commission", { defaultValue: " (commission)" })}, <code>cost</code>,{" "}
            <code>currency</code>
            {t("maintenance.import.li3DefaultUsd", { defaultValue: " (default USD)" })}, <code>campaign_id</code>,{" "}
            <code>offer_id</code>, <code>flow_id</code>, <code>landing_id</code>, <code>source_id</code>,{" "}
            <code>unique</code>.
          </li>
          <li>
            {t("maintenance.import.li4", {
              defaultValue:
                "Amounts are plain numbers; negative values are allowed for rejected clawbacks. Without a header row the column order is: ",
            })}
            <code>click_id, revenue, status, payout, currency</code>.
          </li>
          <li>
            {t("maintenance.import.li5Before", {
              defaultValue: "Excel file? Copy the cells and paste here, or export/save as ",
            })}
            <strong>{t("maintenance.import.csvUtf8", { defaultValue: "CSV UTF-8" })}</strong>
            {t("maintenance.import.li5After", { defaultValue: " and upload below." })}
          </li>
        </ul>
        <pre
          className="mb-3 overflow-x-auto rounded border border-[var(--tc-border)] bg-[var(--tc-bg)] p-2 text-xs"
          data-testid="import-sample-format"
        >
          {IMPORT_SAMPLE_TEXT}
        </pre>
        <Textarea
          id="import-paste"
          label={t("maintenance.import.pasteLabel", { defaultValue: "Paste conversions" })}
          data-testid="import-paste"
          className="mb-3"
          classNames={{ input: "min-h-[120px] font-mono text-xs" }}
          value={pasteText}
          onChange={(e) => setPasteText(e.target.value)}
          placeholder={IMPORT_SAMPLE_TEXT}
        />
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="default"
            data-testid="import-paste-apply"
            disabled={reading || busyLocked}
            onClick={applyPaste}
          >
            {t("maintenance.import.usePasted", { defaultValue: "Use pasted rows" })}
          </Button>
          {pasteText && (
            <UnstyledButton type="button" className="tc-link" onClick={() => setPasteText("")}>
              {t("maintenance.import.clearPasted", { defaultValue: "Clear pasted text" })}
            </UnstyledButton>
          )}
        </div>
      </div>

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <FileButton
          resetRef={resetFileRef}
          accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
          inputProps={{ "data-testid": "import-file" } as React.InputHTMLAttributes<HTMLInputElement>}
          onChange={(picked) => {
            // #1547：选完即清空 input value，使同一文件再次选择也能触发 change 重新读取。
            resetFileRef.current?.();
            void onFile(picked ?? undefined);
          }}
        >
          {(props) => (
            <Button type="button" variant="default" {...props}>
              {t("maintenance.import.chooseFile", { defaultValue: "Choose CSV / TSV" })}
            </Button>
          )}
        </FileButton>
        {file && (
          <span className="text-sm text-[var(--tc-muted)]" data-testid="import-file-name">
            {t("maintenance.import.dataRows", {
              name: file.name,
              count: formatNumber(file.data.length),
              defaultValue: `${file.name} · ${file.data.length} data rows`,
            })}
          </span>
        )}
        {file && (
          <UnstyledButton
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
            {t("maintenance.import.clear", { defaultValue: "Clear" })}
          </UnstyledButton>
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
                  {fieldLabel(f)}
                  {f.required && <span className="text-[var(--tc-danger-accent)]"> *</span>}
                </span>
                <NativeSelect
                  aria-label={fieldLabel(f)}
                  data-testid={`import-map-${f.key}`}
                  className="w-full"
                  value={mapping[f.key] == null ? "" : String(mapping[f.key])}
                  onChange={(e) => {
                    const v = e.target.value;
                    const nextMapping = { ...mapping, [f.key]: v === "" ? undefined : Number(v) };
                    setMapping(nextMapping);
                    fingerprintRef.current = importFingerprint(file, nextMapping);
                    // 映射变化：结束旧代 run 快照（保留已确认汇总但清 running），允许新代合法导入。
                    invalidateInput();
                  }}
                  data={[
                    { value: "", label: t("maintenance.import.notMapped", { defaultValue: "— not mapped —" }) },
                    ...file.headers.map((h, i) => ({
                      value: String(i),
                      label: h || t("maintenance.import.columnN", { n: i + 1, defaultValue: `Column ${i + 1}` }),
                    })),
                  ]}
                />
              </label>
            ))}
          </div>

          {!mappedRequired && (
            <p className="mb-4 text-sm text-[var(--tc-danger-accent)]">
              {t("maintenance.import.mapRequired", {
                defaultValue: "Map both Click ID (Sub ID) and Revenue to continue.",
              })}
            </p>
          )}

          <div className="mb-4 overflow-x-auto" data-testid="import-preview">
            <TcDataTable<ImportInput & { __i: number }>
              rows={rows.slice(0, 5).map((r, i) => ({ ...r, __i: i }))}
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
              disabled={!mappedRequired || busyLocked}
              onClick={() => void runValidate()}
            >
              {busy === "validate"
                ? t("maintenance.import.validating", { defaultValue: "Validating…" })
                : t("maintenance.import.validate", { defaultValue: "Validate" })}
            </Button>
            <Button
              type="button"
              data-testid="import-run"
              disabled={!mappedRequired || busyLocked || run?.running === true}
              onClick={() => void runImport("auto")}
            >
              {busy === "import"
                ? t("maintenance.import.importing", { defaultValue: "Importing…" })
                : t("maintenance.import.import", { defaultValue: "Import" })}
            </Button>
            {resumeActive && (
              <Button
                type="button"
                variant="default"
                data-testid="import-continue"
                disabled={busyLocked || run?.running === true}
                onClick={() => void runImport("resume")}
              >
                {busy === "import"
                  ? t("maintenance.import.importing", { defaultValue: "Importing…" })
                  : t("maintenance.import.continueChunk", { defaultValue: "Continue from next chunk" })}
              </Button>
            )}
            {run?.running === true && (
              <UnstyledButton
                type="button"
                className="tc-link"
                data-testid="import-cancel"
                disabled={busy === null}
                onClick={cancelImport}
              >
                {t("common.cancel", { defaultValue: "Cancel" })}
              </UnstyledButton>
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
                  {t("maintenance.import.validatedPrefix", { defaultValue: "Validated: " })}
                  <strong>
                    {t("maintenance.import.valid", { count: dry!.valid, defaultValue: `${dry!.valid} valid` })}
                  </strong>{" "}
                  ·{" "}
                  <strong>
                    {t("maintenance.import.alreadyExist", {
                      count: dry!.skipped,
                      defaultValue: `${dry!.skipped} already exist`,
                    })}
                  </strong>{" "}
                  ·{" "}
                  <strong>
                    {t("maintenance.import.invalid", {
                      count: dry!.failed,
                      defaultValue: `${dry!.failed} invalid`,
                    })}
                  </strong>
                </p>
              ) : runSummary ? (
                runSummary.completed ? (
                  <p>
                    {t("maintenance.import.importedPrefix", { defaultValue: "Imported: " })}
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
                ) : (
                  <div className="space-y-1">
                    <p>
                      {t("maintenance.import.confirmedPrefix", { defaultValue: "Confirmed: " })}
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
                    {run?.interruptedReason && (
                      <p className="text-xs text-[var(--tc-muted)]">{run.interruptedReason}</p>
                    )}
                  </div>
                )
              ) : dry ? (
                <p>
                  {t("maintenance.import.validatedPrefix", { defaultValue: "Validated: " })}
                  <strong>
                    {t("maintenance.import.valid", { count: dry!.valid, defaultValue: `${dry!.valid} valid` })}
                  </strong>{" "}
                  ·{" "}
                  <strong>
                    {t("maintenance.import.alreadyExist", {
                      count: dry!.skipped,
                      defaultValue: `${dry!.skipped} already exist`,
                    })}
                  </strong>{" "}
                  ·{" "}
                  <strong>
                    {t("maintenance.import.invalid", {
                      count: dry!.failed,
                      defaultValue: `${dry!.failed} invalid`,
                    })}
                  </strong>
                </p>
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
          )}

          {shownErrors.length > 0 && (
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
                  onClick={() => downloadErrors(shownErrors)}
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
          )}
        </>
      )}
    </section>
  );
}
