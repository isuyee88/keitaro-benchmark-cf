// import-conversions.ts —— Maintenance → Import conversions 前端契约与纯函数。
// CSV 在浏览器解析 → 映射列 → 本地预校验（必填/金额/币种/重复）→ 分片调用服务端导入。
import { apiFetch } from "./api";
import { csvCell } from "./csv";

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
    required: true,
    aliases: ["conversionid", "conversion_id", "conversion id", "event id", "eventid", "tid", "transaction_id"],
  },
  { key: "clickId", label: "Click ID", required: true, aliases: ["clickid", "click_id", "click id", "click"] },
  { key: "status", label: "Status / type", aliases: ["status", "conversion type", "conversion_type", "type"] },
  { key: "revenue", label: "Revenue", aliases: ["revenue", "sale amount", "amount"] },
  { key: "payout", label: "Payout", aliases: ["payout"] },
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

export interface LocalIssue {
  row: number;
  conversionId: string;
  field?: string;
  message: string;
}

function moneyOk(v: string): boolean {
  if (v === "") return true;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0;
}

/** 本地预校验：与服务端 validateImportRow 同口径（必填/长度/金额/币种/布尔/文件内重复）。 */
export function validateRows(rows: ImportInput[]): LocalIssue[] {
  const issues: LocalIssue[] = [];
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    const row = i + 1;
    if (!r.conversionId) {
      issues.push({ row, conversionId: "", field: "conversionId", message: "conversionId is required" });
      return;
    }
    if (r.conversionId.length > 128) {
      issues.push({
        row,
        conversionId: r.conversionId,
        field: "conversionId",
        message: "conversionId max 128 characters",
      });
      return;
    }
    if (!r.clickId) {
      issues.push({ row, conversionId: r.conversionId, field: "clickId", message: "clickId is required" });
      return;
    }
    if (r.clickId.length > 512) {
      issues.push({ row, conversionId: r.conversionId, field: "clickId", message: "clickId max 512 characters" });
      return;
    }
    if (r.status.length > 64) {
      issues.push({ row, conversionId: r.conversionId, field: "status", message: "status max 64 characters" });
      return;
    }
    for (const [field, value] of [
      ["revenue", r.revenue],
      ["payout", r.payout],
      ["cost", r.cost],
    ] as const) {
      if (!moneyOk(value)) {
        issues.push({ row, conversionId: r.conversionId, field, message: `${field} must be a non-negative number` });
        return;
      }
    }
    if (r.currency && !/^[A-Za-z]{3}$/.test(r.currency)) {
      issues.push({
        row,
        conversionId: r.conversionId,
        field: "currency",
        message: "currency must be ISO-4217 (3 letters)",
      });
      return;
    }
    if (r.isUnique && !["true", "false", "1", "0", "yes", "no", "y", "n"].includes(r.isUnique.toLowerCase())) {
      issues.push({ row, conversionId: r.conversionId, field: "isUnique", message: "isUnique must be boolean" });
      return;
    }
    // 只有整行合法才登记重复，避免“前一行非法导致后一行被误报重复”。
    if (seen.has(r.conversionId)) {
      issues.push({
        row,
        conversionId: r.conversionId,
        field: "conversionId",
        message: "duplicate conversionId within file",
      });
      return;
    }
    seen.add(r.conversionId);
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

/** 单次请求导入/预检；服务端硬限 200 行。 */
export async function importChunk(rows: ImportInput[], dryRun: boolean): Promise<ImportResult> {
  return apiFetch<ImportResult>("/api/admin/conversions/import", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ rows, dryRun }),
    timeoutMs: 60_000,
  });
}

/** 分片串行执行；返回聚合计数，errors.row 还原为文件内全局行号。 */
export async function importAll(
  rows: ImportInput[],
  dryRun: boolean,
  onProgress?: (done: number, total: number) => void,
): Promise<ImportResult> {
  const out: ImportResult = { dryRun, total: rows.length, valid: 0, inserted: 0, skipped: 0, failed: 0, errors: [] };
  for (let i = 0; i < rows.length; i += IMPORT_CHUNK) {
    const part = await importChunk(rows.slice(i, i + IMPORT_CHUNK), dryRun);
    out.valid += part.valid;
    out.inserted += part.inserted;
    out.skipped += part.skipped;
    out.failed += part.failed;
    out.errors.push(...part.errors.map((e) => ({ ...e, row: e.row + i })));
    onProgress?.(Math.min(i + IMPORT_CHUNK, rows.length), rows.length);
  }
  return out;
}

/** 错误报告 CSV（公式注入防护复用 csvCell）。 */
export function errorsToCsv(errors: LocalIssue[]): string {
  const head = ["row", "conversion_id", "field", "message"].map(csvCell).join(",");
  const body = errors.map((e) => [e.row, e.conversionId, e.field ?? "", e.message].map(csvCell).join(","));
  return [head, ...body].join("\n");
}
