import { useId, useRef, useState, type FocusEvent } from "react";
import { Textarea } from "@mantine/core";
import { useTranslation } from "react-i18next";

import { parseRowEntries, type RowEntry } from "../lib/entity-editor-json";

export type { RowEntry } from "../lib/entity-editor-json";

/** 宽松兼容：无法解析的存量返回空行集合；编辑器 UI 走 parseRowEntries 的 repair 态。 */
export function parseRows(raw: string): RowEntry[] {
  const parsed = parseRowEntries(raw);
  return parsed.ok ? parsed.rows : [];
}

export function rowsToJson(rows: RowEntry[]): string {
  const clean = rows.filter((r) => r.name.trim() !== "");
  return clean.length === 0 ? "" : JSON.stringify(clean.map((r) => ({ name: r.name.trim(), value: r.value })));
}

export function RowsEditor({
  label,
  urlValues,
  value,
  onChange,
  macros,
}: {
  label: string;
  urlValues?: boolean;
  value: string;
  onChange: (next: string) => void;
  /** 常用宏标记（如 {click_id}）：下方一键追加到“最近编辑”行的 value；无行时新建一行。 */
  macros?: string[];
}) {
  const { t } = useTranslation();
  const parsed = parseRowEntries(value);
  const repairErrorId = useId();
  // 本地保留空行，避免“点 Add 后尚未命名就被序列化过滤掉”。
  const [rows, setRows] = useState<RowEntry[]>(() => (parsed.ok ? parsed.rows : []));
  // #84：props 变化重置行——渲染期重置模式（React 官方推荐，替代 effect 内 setState）。
  const [prevValue, setPrevValue] = useState(value);
  // 记录最近聚焦的 value 输入行：宏点击追加到该行，避免总是塞进最后一行。
  const [activeIdx, setActiveIdx] = useState<number>(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  if (prevValue !== value) {
    setPrevValue(value);
    setRows(parsed.ok ? parsed.rows : []);
  }
  // 焦点真正离开整个编辑器才重置目标行；宏 chip / Add / Remove 都在容器内，
  // 点击时不触发重置（blur-before-click 时序下 onBlur 直接重置会让宏恒追加末行）。
  // relatedTarget 为 null（如 Safari 点击 button 不收焦）按"未知"保留目标行，避免误重置。
  const keepRowFocus = (e: FocusEvent<HTMLDivElement>) => {
    if (e.relatedTarget && !containerRef.current?.contains(e.relatedTarget as Node)) setActiveIdx(-1);
  };
  const commit = (next: RowEntry[]) => {
    setRows(next);
    onChange(rowsToJson(next));
  };
  const appendMacro = (token: string) => {
    const target = activeIdx >= 0 && activeIdx < rows.length ? activeIdx : rows.length - 1;
    if (target < 0) {
      const first = [{ name: "", value: token }];
      setRows(first);
      setActiveIdx(0);
      onChange(rowsToJson(first));
      return;
    }
    const next = rows.map((r, i) => (i === target ? { ...r, value: r.value + token } : r));
    setRows(next);
    onChange(rowsToJson(next));
  };
  // #1540/F-FORM-03：不可解析的存量 JSON 保留原文并显式修复，不再显示为空行列表后被首次编辑覆盖。
  if (!parsed.ok)
    return (
      <div className="space-y-2" data-testid={`rows-${label.toLowerCase().replace(/\s+/g, "-")}-repair`}>
        <p id={repairErrorId} role="alert" className="text-sm text-[var(--tc-danger)]">
          {t("rowField.repair", { label })}
        </p>
        <Textarea
          aria-label={t("rowField.repairAria", { label })}
          aria-invalid
          aria-describedby={repairErrorId}
          autosize
          minRows={4}
          styles={{ input: { fontFamily: "monospace", fontSize: "0.75rem" } }}
          value={value}
          onChange={(e) => onChange(e.currentTarget.value)}
        />
      </div>
    );
  return (
    <div
      ref={containerRef}
      onBlur={keepRowFocus}
      className="space-y-2"
      data-testid={`rows-${label.toLowerCase().replace(/\s+/g, "-")}`}
    >
      {rows.map((row, idx) => (
        <div key={idx} className="flex items-center gap-2">
          <input
            aria-label={t("rowField.nameAria", { label, n: idx + 1 })}
            className="tc-input w-[40%]"
            placeholder={t("rowField.placeholderName")}
            value={row.name}
            onChange={(e) => commit(rows.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r)))}
          />
          <input
            aria-label={t("rowField.valueAria", { label, n: idx + 1 })}
            className="tc-input min-w-0 flex-1"
            placeholder={urlValues ? "https://…" : t("rowField.placeholderValue")}
            value={row.value}
            onFocus={() => setActiveIdx(idx)}
            onChange={(e) => commit(rows.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)))}
          />
          <button
            type="button"
            aria-label={t("rowField.removeAria", { label, n: idx + 1 })}
            className="tc-btn"
            onClick={() => commit(rows.filter((_, i) => i !== idx))}
          >
            {t("common.remove")}
          </button>
        </div>
      ))}
      <button
        type="button"
        className="tc-btn"
        aria-label={t("rowField.addAria", { label })}
        onClick={() => setRows([...rows, { name: "", value: "" }])}
      >
        {t("rowField.addRow")}
      </button>
      {macros && macros.length > 0 && (
        <div
          className="flex flex-wrap items-center gap-1.5"
          data-testid={`macros-${label.toLowerCase().replace(/\s+/g, "-")}`}
        >
          <span className="text-xs text-[var(--tc-muted)]">{t("rowField.macros")}</span>
          {macros.map((token) => (
            <button
              key={token}
              type="button"
              className="rounded border border-[var(--tc-border)] px-1.5 py-0.5 font-mono text-xs text-[var(--tc-text)] hover:bg-[var(--tc-hover)]"
              aria-label={t("rowField.appendMacro", { token })}
              onClick={() => appendMacro(token)}
            >
              {token}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default RowsEditor;
