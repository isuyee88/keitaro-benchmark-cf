// import-conversions.ts —— Maintenance → Import conversions 前端契约与纯函数。
// CSV 在浏览器解析 → 映射列 → 本地预校验（必填/金额/币种/重复）→ 分片调用服务端导入。
import {
  validateImportRow,
  type ImportError as LocalIssue,
  type ImportLabelResolver,
} from "../../../shared/import-conversions";
import { apiFetch } from "./api";
import { csvCell } from "./csv";

export type { ImportLabelResolver } from "../../../shared/import-conversions";

function importMessage(
  t: ImportLabelResolver | undefined,
  key: string,
  fallback: string,
  values?: Record<string, unknown>,
): string {
  return t ? t(`importConversions.${key}`, fallback, values) : fallback;
}

export type ImportField =
  | "conversionId"
  | "clickId"
  | "status"
  | "revenue"
  | "payout"
  | "cost"
  | "currency"
  | "campaignId"
  | "offerId"
  | "flowId"
  | "landingId"
  | "sourceId"
  | "isUnique";

export interface ImportFieldSpec {
  key: ImportField;
  label: string;
  required?: boolean;
  aliases: string[];
}

export const IMPORT_FIELDS: ImportFieldSpec[] = [
  {
    key: "conversionId",
    label: "Conversion ID",
    aliases: ["conversionid", "conversion_id", "conversion id", "event id", "eventid", "tid", "transaction_id"],
  },
  {
    key: "clickId",
    label: "Click ID (Sub ID)",
    required: true,
    aliases: [
      "clickid",
      "click_id",
      "click id",
      "click",
      "subid",
      "sub_id",
      "sub id",
      "subid1",
      "sub_id_1",
      "sub id 1",
    ],
  },
  { key: "status", label: "Status / type", aliases: ["status", "conversion type", "conversion_type", "type"] },
  { key: "revenue", label: "Revenue", required: true, aliases: ["revenue", "sale amount", "amount"] },
  { key: "payout", label: "Payout", aliases: ["payout", "commission"] },
  { key: "cost", label: "Cost", aliases: ["cost"] },
  { key: "currency", label: "Currency", aliases: ["currency"] },
  { key: "campaignId", label: "Campaign ID", aliases: ["campaignid", "campaign_id", "campaign"] },
  { key: "offerId", label: "Offer ID", aliases: ["offerid", "offer_id", "offer"] },
  { key: "flowId", label: "Flow ID", aliases: ["flowid", "flow_id", "flow"] },
  { key: "landingId", label: "Landing ID", aliases: ["landingid", "landing_id", "landing", "landing page"] },
  { key: "sourceId", label: "Source ID", aliases: ["sourceid", "source_id", "source"] },
  { key: "isUnique", label: "Unique", aliases: ["unique", "isunique", "is_unique", "is unique"] },
];

export type ImportMapping = Partial<Record<ImportField, number>>;

/** 按表头名自动映射列（大小写/下划线/空格不敏感）；未命中留空由用户选择。 */
export function autoMap(headers: string[]): ImportMapping {
  const norm = headers.map((h) => h.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " "));
  const mapping: ImportMapping = {};
  for (const spec of IMPORT_FIELDS) {
    const alias = spec.aliases.map((a) => a.replace(/[_-]+/g, " ").replace(/\s+/g, " "));
    const idx = norm.findIndex((h) => alias.includes(h));
    if (idx >= 0) mapping[spec.key] = idx;
  }
  return mapping;
}

export type ImportInput = Record<ImportField, string>;

/** 把 CSV 数据行按映射转成 API 行对象；未映射字段留空串。 */
export function toImportRows(dataRows: string[][], mapping: ImportMapping): ImportInput[] {
  return dataRows.map((row) => {
    const out = {} as ImportInput;
    for (const f of IMPORT_FIELDS) {
      const idx = mapping[f.key];
      out[f.key] = idx == null ? "" : (row[idx] ?? "").trim();
    }
    return out;
  });
}

export type { ImportError as LocalIssue } from "../../../shared/import-conversions";

/** Whole-file validation uses the same row contract as the server. */
export function validateRows(rows: ImportInput[], t?: ImportLabelResolver): LocalIssue[] {
  const issues: LocalIssue[] = [];
  const seen = new Set<string>();
  rows.forEach((raw, i) => {
    const row = i + 1;
    const parsed = validateImportRow(raw, row, t);
    if ("error" in parsed) {
      issues.push(parsed.error);
      return;
    }
    const { conversionId } = parsed.rec;
    if (seen.has(conversionId)) {
      issues.push({
        row,
        conversionId,
        field: "conversionId",
        message: importMessage(t, "error.duplicateId", "duplicate conversionId within file"),
      });
      return;
    }
    seen.add(conversionId);
  });
  return issues;
}

export interface ImportResult {
  dryRun: boolean;
  total: number;
  valid: number;
  inserted: number;
  skipped: number;
  failed: number;
  errors: LocalIssue[];
}

export const IMPORT_CHUNK = 200;

/** 单次请求导入/预检；服务端硬限 200 行。signal 供取消/中断恢复场景中止在途请求。 */
export async function importChunk(rows: ImportInput[], dryRun: boolean, signal?: AbortSignal): Promise<ImportResult> {
  return apiFetch<ImportResult>("/api/admin/conversions/import", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ rows, dryRun }),
    timeoutMs: 60_000,
    signal,
  });
}

/** 参与分片的行；fileRow 是原 CSV 中 1 起的数据行号（不含表头）。 */
export interface PendingRow {
  row: ImportInput;
  fileRow: number;
}

/**
 * 构造待导入行：真实导入保留全部原行（服务端逐行校验/幂等）；dry-run 先剔除
 * 本地必填/金额/重复错误，避免同一文件重复计数（与旧 importAll 行为一致）。
 */
export function buildPending(rows: ImportInput[], dryRun: boolean, t?: ImportLabelResolver): PendingRow[] {
  const invalid = new Set(dryRun ? validateRows(rows, t).map((error) => error.row) : []);
  return rows.map((row, index) => ({ row, fileRow: index + 1 })).filter(({ fileRow }) => !invalid.has(fileRow));
}

export function chunkRows(pending: PendingRow[], chunkSize: number, index: number): PendingRow[] {
  return pending.slice(index * chunkSize, (index + 1) * chunkSize);
}

/** 第 index 片覆盖的原始文件数据行号（1 起）。 */
export function chunkFileRows(pending: PendingRow[], chunkSize: number, index: number): number[] {
  return chunkRows(pending, chunkSize, index).map((p) => p.fileRow);
}

/** 每片行数（末片可能不满 200）。与 pending 分片顺序一一对应。 */
export function chunkRowCounts(pending: PendingRow[], chunkSize: number): number[] {
  const counts: number[] = [];
  for (let i = 0; i < pending.length; i += chunkSize) counts.push(Math.min(chunkSize, pending.length - i));
  return counts;
}

/** 分片串行执行；返回聚合计数，errors.row 还原为文件内全局行号。 */
export async function importAll(
  rows: ImportInput[],
  dryRun: boolean,
  onProgress?: (done: number, total: number) => void,
  t?: ImportLabelResolver,
): Promise<ImportResult> {
  // Validate the complete file before chunking. Invalid/duplicate rows never
  // reach dry-run requests, so the server cannot count or report them twice.
  // Actual imports keep server-side idempotency (duplicates are skipped).
  const localErrors = dryRun ? validateRows(rows, t) : [];
  const invalidRows = new Set(localErrors.map((error) => error.row));
  const pending = buildPending(rows, dryRun, t);
  const out: ImportResult = {
    dryRun,
    total: rows.length,
    valid: 0,
    inserted: 0,
    skipped: 0,
    failed: localErrors.length,
    errors: [...localErrors],
  };
  for (let i = 0; i < pending.length; i += IMPORT_CHUNK) {
    const chunk = pending.slice(i, i + IMPORT_CHUNK);
    const part = await importChunk(
      chunk.map(({ row }) => row),
      dryRun,
    );
    out.valid += part.valid;
    out.inserted += part.inserted;
    out.skipped += part.skipped;
    out.failed += part.failed;
    out.errors.push(...part.errors.map((e) => ({ ...e, row: chunk[e.row - 1].fileRow })));
    onProgress?.(Math.min(i + chunk.length + localErrors.length, rows.length), rows.length);
  }
  if (pending.length === 0) onProgress?.(rows.length, rows.length);
  out.errors.sort((a, b) => a.row - b.row);
  return out;
}

// ---------------------------------------------------------------------------
// #616 中断恢复：同页同实例按片保存「已确认」回执与原始源行号，区分已确认 /
// 已发送结果未知 / 未发送，显式从第一个未知片续传，只重放原映射与原 tid。
// 续传依赖服务端 insert-only 幂等（重放 skipped = 重放时已存在，非首次来源）。
// ---------------------------------------------------------------------------

/** 单片回执：errors.row 已还原为原始文件数据行号。 */
export interface ChunkTally {
  inserted: number;
  skipped: number;
  failed: number;
  errors: LocalIssue[];
}

export type ChunkDisposition =
  | { kind: "confirmed"; tally: ChunkTally }
  | { kind: "unknown" } // 请求已发出、无已确认回执（写前故障 / 丢回执 / 部分提交均在此列）
  | { kind: "unsent" };

export interface ImportRunState {
  /** 实例标识：文件/映射每次变化都生成新实例，旧实例晚回执无法污染新实例。 */
  instanceId: string;
  /** 当前活跃代数：任一输入（文件/映射）变化即递增，旧代 run 永久失效（即使指纹回退）。 */
  generation: number;
  /** 文件内容+列映射指纹；指纹变化即废续传。 */
  fingerprint: string;
  fileName: string;
  chunkSize: number;
  pending: PendingRow[];
  /** 与 pending 分片顺序一一对应。 */
  chunks: ChunkDisposition[];
  confirmedInserted: number;
  confirmedSkipped: number;
  /** 重放片（发片前已是 unknown 的片）回执中的 skipped：仅可记为「重放时已有或片内重复输入」。 */
  replaySkipped: number;
  confirmedFailed: number;
  confirmedErrors: LocalIssue[];
  running: boolean;
  /** 中断原因（请求失败/取消/stale/坏回执），供页面提示，不参与计数。 */
  interruptedReason?: string;
}

export function createImportRun(input: {
  rows: ImportInput[];
  dryRun: boolean;
  fileName: string;
  fingerprint: string;
  generation: number;
  t?: ImportLabelResolver;
}): ImportRunState {
  const pending = buildPending(input.rows, input.dryRun, input.t);
  const chunkCount = Math.ceil(pending.length / IMPORT_CHUNK);
  return {
    instanceId: crypto.randomUUID(),
    generation: input.generation,
    fingerprint: input.fingerprint,
    fileName: input.fileName,
    chunkSize: IMPORT_CHUNK,
    pending,
    chunks: Array.from({ length: chunkCount }, () => ({ kind: "unsent" }) as ChunkDisposition),
    confirmedInserted: 0,
    confirmedSkipped: 0,
    replaySkipped: 0,
    confirmedFailed: 0,
    confirmedErrors: [],
    running: false,
  };
}

export interface ImportRunSummary {
  totalRows: number;
  confirmedInserted: number;
  confirmedSkipped: number;
  replaySkipped: number;
  confirmedFailed: number;
  confirmedErrors: LocalIssue[];
  unknownRows: number;
  unsentRows: number;
  completed: boolean;
}

export function summarizeRun(run: ImportRunState): ImportRunSummary {
  const counts = chunkRowCounts(run.pending, run.chunkSize);
  let unknownRows = 0;
  let unsentRows = 0;
  run.chunks.forEach((chunk, i) => {
    if (chunk.kind === "unknown") unknownRows += counts[i] ?? 0;
    else if (chunk.kind === "unsent") unsentRows += counts[i] ?? 0;
  });
  return {
    totalRows: run.pending.length,
    confirmedInserted: run.confirmedInserted,
    confirmedSkipped: run.confirmedSkipped,
    replaySkipped: run.replaySkipped,
    confirmedFailed: run.confirmedFailed,
    confirmedErrors: run.confirmedErrors,
    unknownRows,
    unsentRows,
    completed: run.chunks.every((chunk) => chunk.kind === "confirmed"),
  };
}

/** 文件/映射在当前实例中改变，续传被废弃时由 advanceRun 抛出。 */
export class ImportAbortedError extends Error {
  constructor() {
    super("import aborted: file or mapping changed");
    this.name = "ImportAbortedError";
  }
}

export interface AdvanceRunOptions {
  /** 发送一片原始行（原映射/原 tid）。signal 供取消/超时中止在途请求。 */
  send: (rows: ImportInput[], signal?: AbortSignal) => Promise<ImportResult>;
  signal?: AbortSignal;
  /** 返回 true 表示当前实例已失效（任一输入变化使代数过期），续传立即中止且不再改动。 */
  isStale?: () => boolean;
  /** 每次状态推进后回调最新 run（新对象），供 owner 以不可变方式提交到 React state。 */
  onAdvance?: (next: ImportRunState) => void;
  onProgress?: (done: number, total: number) => void;
  /** 可选本地化 resolver；不传时保持原有英文中断原因（兼容既有调用与单测）。 */
  t?: ImportLabelResolver;
}

function isNonNegativeInt(value: number | undefined): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && Number.isFinite(value);
}

/**
 * 校验单片 HTTP 回执的完整性。真实导入回执必须：dryRun=false、total 恰为该片行数、
 * inserted/skipped/failed 为非负整数且三者之和等于 total（全部行均已记账）、
 * 每个错误满足服务端单行契约：row 是片内 1 起、两两唯一、conversionId/message 为非空字符串。
 * 任何不符都视为坏回执：不确认该片（防把丢行的部分回执/损坏错误清单标成已完成），
 * 保留该片 unknown 并停止，交由显式续传自愈。
 */
export function isValidImportReceipt(result: ImportResult, chunkLength: number): boolean {
  if (result.dryRun !== false) return false;
  if (result.total !== chunkLength) return false;
  if (!isNonNegativeInt(result.inserted) || !isNonNegativeInt(result.skipped) || !isNonNegativeInt(result.failed)) {
    return false;
  }
  if (result.inserted + result.skipped + result.failed !== result.total) return false;
  if (!Array.isArray(result.errors) || result.errors.length !== result.failed) return false;
  const seenRows = new Set<number>();
  for (const error of result.errors) {
    if (
      !error ||
      typeof error.row !== "number" ||
      !Number.isInteger(error.row) ||
      error.row < 1 ||
      error.row > chunkLength ||
      seenRows.has(error.row)
    ) {
      return false;
    }
    // 共享服务端契约：缺失/超长 conversionId 会规范化为空字符串（合法值）。
    // 仍拒绝缺失（undefined/非对象缺字段）与非字符串。
    if (typeof error.conversionId !== "string") return false;
    if (typeof error.message !== "string" || error.message.length === 0) return false;
    seenRows.add(error.row);
  }
  return true;
}

type ChunkDispo = Extract<ChunkDisposition, { kind: "confirmed" }> | { kind: "unknown" } | { kind: "unsent" };

function setChunk(run: ImportRunState, index: number, disposition: ChunkDispo): ImportRunState {
  return { ...run, chunks: run.chunks.map((chunk, i) => (i === index ? disposition : chunk)) };
}

function setReason(run: ImportRunState, reason: string): ImportRunState {
  return { ...run, interruptedReason: reason };
}

function setConfirmed(run: ImportRunState, index: number, tally: ChunkTally, replay: boolean): ImportRunState {
  const skippedToReplay = replay ? tally.skipped : 0;
  return {
    ...run,
    chunks: run.chunks.map((chunk, i) => (i === index ? { kind: "confirmed", tally } : chunk)),
    confirmedInserted: run.confirmedInserted + tally.inserted,
    confirmedSkipped: run.confirmedSkipped + (replay ? 0 : tally.skipped),
    replaySkipped: run.replaySkipped + skippedToReplay,
    confirmedFailed: run.confirmedFailed + tally.failed,
    confirmedErrors: [...run.confirmedErrors, ...tally.errors].sort((a, b) => a.row - b.row),
  };
}

/**
 * 从第一个未确认片开始，按原顺序推进到此片的后续未发片。已确认片永不重放。
 * - 状态不可变推进：每次返回/回调都是一个新对象，绝不原地改 owner 的 React state。
 * - 发片前该片置为 unknown（已发送、无回执）；合法回执 → confirmed；坏回执/失败/取消 →
 *   保持 unknown 并停止，等待显式续传（幂等重放可自愈）。
 * - 若入参 run 已 running 返回原对象（模块级幂等；同页真正单飞由 owner 用同步 ref 锁承担）。
 */
export async function advanceRun(run: ImportRunState, opts: AdvanceRunOptions): Promise<ImportRunState> {
  if (run.running) return run;
  const startIdx = run.chunks.findIndex((chunk) => chunk.kind !== "confirmed");
  if (startIdx === -1) return run;
  if (opts.isStale?.()) throw new ImportAbortedError();
  const counts = chunkRowCounts(run.pending, run.chunkSize);
  let next: ImportRunState = {
    ...run,
    running: true,
    interruptedReason: undefined,
  };
  opts.onAdvance?.(next);
  try {
    for (let i = startIdx; i < next.chunks.length; i++) {
      if (next.chunks[i].kind === "confirmed") continue;
      if (opts.signal?.aborted) break;
      if (opts.isStale?.()) throw new ImportAbortedError();
      // 发片前已是 unknown 的片是「重放」：其回执中的 skipped 只可记为重放时已有/片内重复。
      const isReplay = next.chunks[i].kind === "unknown";
      // 发出请求即视为「已发送、结果未知」。
      next = setChunk(next, i, { kind: "unknown" });
      opts.onAdvance?.(next);
      const chunkRowsToSend = chunkRows(next.pending, next.chunkSize, i).map((p) => p.row);
      let result: ImportResult;
      try {
        result = await opts.send(chunkRowsToSend, opts.signal);
      } catch (cause: any) {
        // 请求已发出，服务端可能提交或未提交；保持 unknown，交由显式续传用幂等重放自愈。
        next = setReason(
          next,
          cause?.message || importMessage(opts.t, "interrupted.requestFailed", "request failed; result unknown"),
        );
        break;
      }
      if (opts.isStale?.()) throw new ImportAbortedError();
      if (!isValidImportReceipt(result, chunkRowsToSend.length)) {
        // 坏回执：counts 缺失/不一致/错误索引与必填字段损坏 → 行可能已丢，不确认，保持 unknown 停止。
        next = setReason(
          next,
          importMessage(
            opts.t,
            "interrupted.invalidReceipt",
            "server returned an invalid or partial receipt; rows remain unconfirmed",
          ),
        );
        break;
      }
      const fileRows = chunkFileRows(next.pending, next.chunkSize, i);
      const tally: ChunkTally = {
        inserted: result.inserted,
        skipped: result.skipped,
        failed: result.failed,
        errors: result.errors.map((e) => ({ ...e, row: fileRows[e.row - 1] ?? e.row })),
      };
      next = setConfirmed(next, i, tally, isReplay);
      opts.onAdvance?.(next);
      const done = counts.reduce((sum, count, ci) => (next.chunks[ci]?.kind === "confirmed" ? sum + count : sum), 0);
      opts.onProgress?.(done, next.pending.length);
    }
  } finally {
    next = { ...next, running: false };
    opts.onAdvance?.(next);
  }
  return next;
}

/** 稳定非加密指纹（FNV-1a 双种子）：本会话内比对文件内容+映射变化，不做安全用途。 */
export function hashString(value: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ code, 0x01000193) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}

/** 文件内容（表头+数据）+列映射指纹；任一变化都会让既有续传失效。 */
export function importFingerprint(file: { headers: string[]; data: string[][] }, mapping: ImportMapping): string {
  const headerPart = file.headers.map((h) => h.trim().toLowerCase()).join("\u0001");
  const dataPart = file.data.map((row) => row.join("\u0001")).join("\u0002");
  const mapPart = IMPORT_FIELDS.map((f) => `${f.key}=${mapping[f.key] ?? ""}`).join("\u0003");
  return hashString(headerPart + "\u0000" + dataPart + "\u0000" + mapPart);
}

/** 错误报告 CSV（公式注入防护复用 csvCell）。 */
export function errorsToCsv(errors: LocalIssue[]): string {
  const head = ["row", "conversion_id", "field", "message"].map(csvCell).join(",");
  const body = errors.map((e) => [e.row, e.conversionId, e.field ?? "", e.message].map(csvCell).join(","));
  return [head, ...body].join("\n");
}
