import { useMemo, useState } from "react";

import { offerRowIssues, parseOfferRows, serializeOfferRows, type OfferRowEntry } from "../lib/offer-rows-form";

/** 结构化行编辑网格：每行 name/value 输入 + Remove，行内校验错误就地定位到具体行。 */
export function OfferRowsGrid({
  rowLabel,
  rows,
  onChange,
  testId,
}: {
  rowLabel: string;
  rows: OfferRowEntry[];
  onChange: (next: OfferRowEntry[]) => void;
  testId?: string;
}) {
  const issuesByRow = useMemo(() => {
    const grouped = new Map<number, string[]>();
    for (const issue of offerRowIssues(rows)) {
      const list = grouped.get(issue.row) ?? [];
      list.push(issue.message);
      grouped.set(issue.row, list);
    }
    return grouped;
  }, [rows]);
  return (
    <div className="space-y-2" data-testid={testId}>
      {rows.map((row, idx) => {
        const issues = issuesByRow.get(idx + 1) ?? [];
        const issueId = issues.length > 0 ? `${testId ?? "rows"}-issue-${idx}` : undefined;
        return (
          <div
            key={idx}
            className={issues.length > 0 ? "space-y-1 rounded border border-[var(--tc-neg)] p-2" : "space-y-1"}
          >
            <div className="flex items-center gap-2">
              <input
                aria-label={`${rowLabel} name ${idx + 1}`}
                aria-invalid={issueId ? true : undefined}
                aria-describedby={issueId}
                className="tc-input w-[40%]"
                placeholder="name"
                value={row.name}
                onChange={(e) => onChange(rows.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r)))}
              />
              <input
                aria-label={`${rowLabel} value ${idx + 1}`}
                aria-invalid={issueId ? true : undefined}
                aria-describedby={issueId}
                className="tc-input min-w-0 flex-1"
                placeholder="value"
                value={row.value}
                onChange={(e) => onChange(rows.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)))}
              />
              <button
                type="button"
                aria-label={`Remove ${rowLabel} ${idx + 1}`}
                className="tc-btn"
                onClick={() => onChange(rows.filter((_, i) => i !== idx))}
              >
                Remove
              </button>
            </div>
            {issues.length > 0 && (
              <ul id={issueId} role="list" className="space-y-0.5">
                {issues.map((message, j) => (
                  <li
                    key={j}
                    role="alert"
                    data-testid={`${testId ?? "rows"}-issue`}
                    className="text-sm text-[var(--tc-neg)]"
                  >
                    {message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
      <button
        type="button"
        aria-label={`Add ${rowLabel} row`}
        className="tc-btn"
        onClick={() => onChange([...rows, { name: "", value: "" }])}
      >
        Add row
      </button>
    </div>
  );
}

/** 损坏历史 JSON 兜底：保留原文未清空，交由用户显式修复（对齐 CountryJsonField 行为）。 */
export function OfferRowsRepair({
  rowLabel,
  value,
  onChange,
}: {
  rowLabel: string;
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <div className="space-y-2">
      <p role="alert" className="text-sm text-[var(--tc-danger)]">
        {rowLabel} rows could not be read as JSON. Repair the original text below; it has not been cleared.
      </p>
      <textarea
        aria-label={`${rowLabel} rows JSON (repair)`}
        className="tc-input h-auto w-full py-2 font-mono text-xs"
        rows={4}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

export interface OfferSettingDto {
  fieldLabel: string;
  rowLabel: string;
  value: string;
  onChange: (next: string) => void;
  helpText: string;
  testId: string;
  gridTestId: string;
}

/** Offer Settings 结构化行编辑器：Settings 是 [{name, value}] 行，保存为与现状兼容的 JSON 数组。 */
export default function OfferSettingsEditor({
  fieldLabel,
  rowLabel,
  value,
  onChange,
  helpText,
  testId,
  gridTestId,
}: OfferSettingDto) {
  const parsed = useMemo(() => parseOfferRows(value), [value]);
  const [rows, setRows] = useState<OfferRowEntry[]>(() => (parsed.ok ? parsed.rows : []));
  const [prevValue, setPrevValue] = useState(value);
  // #84：props 变化重置行——渲染期重置模式（React 官方推荐，替代 effect 内 setState），保证保存/重开回显一致。
  if (prevValue !== value) {
    setPrevValue(value);
    setRows(parsed.ok ? parsed.rows : []);
  }
  const commit = (next: OfferRowEntry[]) => {
    setRows(next);
    onChange(serializeOfferRows(next));
  };
  return (
    <div className="space-y-2" data-testid={testId}>
      <span className="block text-sm text-[var(--tc-text)]">{fieldLabel}</span>
      {parsed.ok ? (
        <OfferRowsGrid rowLabel={rowLabel} rows={rows} onChange={commit} testId={gridTestId} />
      ) : (
        <OfferRowsRepair rowLabel={rowLabel} value={value} onChange={onChange} />
      )}
      <p className="text-xs text-[var(--tc-muted)]">{helpText}</p>
    </div>
  );
}
