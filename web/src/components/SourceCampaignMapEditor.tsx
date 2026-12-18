/**
 * SourceCampaignMapEditor.tsx —— 外部 campaign id → 内部 campaignId 映射编辑器（#1193 F2）。
 * 报表 overlay 只认内部 campaignId；未映射的平台花费不会写 overlay，因此这里同时给出未映射告警，
 * 让运营在同步结果里直接看到"哪些外部 campaign 还没绑定"（与后端 unmappedSpend 语义一致）。
 */
import { Textarea } from "@mantine/core";
import { useTranslation } from "react-i18next";

export interface UnmappedSummary {
  rows: number;
  spend: number;
  ids: string[];
}

export interface CampaignSyncResultLike {
  rows?: Array<{ externalCampaignId?: string; spend?: number }>;
  ledger?: { unmappedRows?: number; unmappedSpend?: number; unmappedCampaignIds?: string[] };
}

/** 配置对象 → 文本（每行 `external=internal`，按外部 id 排序保证往返稳定）。 */
export function formatCampaignMapText(map?: Record<string, string>): string {
  if (!map) return "";
  return Object.entries(map)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([externalId, internalId]) => `${externalId}=${internalId}`)
    .join("\n");
}

/** 文本 → 配置对象；空文本/纯注释 = 清空（value=undefined）；非法行明确报错而非静默丢弃。 */
export function parseCampaignMapText(
  text: string,
): { ok: true; value?: Record<string, string> } | { ok: false; error: string } {
  const out: Record<string, string> = {};
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line || line.startsWith("#")) continue;
    const sep = line.search(/[=:]/);
    const externalId = sep > 0 ? line.slice(0, sep).trim() : "";
    const internalId = sep > 0 ? line.slice(sep + 1).trim() : "";
    if (!externalId || !internalId) return { ok: false, error: `line ${index + 1}: expected external_id=internal_id` };
    out[externalId] = internalId;
  }
  return Object.keys(out).length > 0 ? { ok: true, value: out } : { ok: true };
}

/** 从同步结果推导未映射汇总：apply 用后端 ledger；preview 用返回行 + 当前映射现算。 */
export function unmappedFromSync(
  result: CampaignSyncResultLike | null,
  map: Record<string, string> | undefined,
): UnmappedSummary {
  if (!result) return { rows: 0, spend: 0, ids: [] };
  if (result.ledger) {
    return {
      rows: result.ledger.unmappedRows ?? 0,
      spend: result.ledger.unmappedSpend ?? 0,
      ids: result.ledger.unmappedCampaignIds ?? [],
    };
  }
  const ids = new Set<string>();
  let rows = 0;
  let spend = 0;
  for (const row of result.rows ?? []) {
    const externalId = row.externalCampaignId?.trim();
    if (!externalId || map?.[externalId]?.trim()) continue;
    rows += 1;
    spend += row.spend ?? 0;
    if (ids.size < 20) ids.add(externalId);
  }
  return { rows, spend: Number(spend.toFixed(6)), ids: [...ids] };
}

export function SourceCampaignMapEditor({
  value,
  onChange,
  unmapped,
}: {
  value: string;
  onChange: (value: string) => void;
  unmapped: UnmappedSummary;
}) {
  const { t } = useTranslation();
  const parsed = parseCampaignMapText(value);
  return (
    <div className="space-y-2" data-testid="source-campaign-map">
      <Textarea
        label={t("sourceConnector.campaignMap")}
        description={t("sourceConnector.campaignMapHint")}
        autosize
        minRows={3}
        maxRows={8}
        classNames={{ input: "font-mono text-xs" }}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
        data-testid="source-campaign-map-input"
      />
      {!parsed.ok && (
        <p role="alert" className="text-xs text-[var(--tc-neg)]" data-testid="source-campaign-map-error">
          {t("sourceConnector.campaignMapInvalid", { detail: parsed.error })}
        </p>
      )}
      {unmapped.rows > 0 && (
        <p role="alert" className="text-xs text-[var(--tc-neg)]" data-testid="source-campaign-map-unmapped">
          {t("sourceConnector.unmappedWarning", {
            rows: unmapped.rows,
            spend: unmapped.spend,
            ids: unmapped.ids.join(", ") || "-",
          })}
        </p>
      )}
    </div>
  );
}
