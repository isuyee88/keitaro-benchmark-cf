import { useRef, useState, type FocusEvent } from "react";

export interface RowEntry {
  name: string;
  value: string;
}

/** 兼容三种存量形态：null/空串、[{name,value}]、{name: value} 对象。 */
export function parseRows(raw: string): RowEntry[] {
  if (!raw.trim()) return [];
  try {
    const o = JSON.parse(raw);
    if (Array.isArray(o)) {
      return o
        .filter((r) => r && typeof r === "object")
        .map((r) => ({ name: String(r.name ?? ""), value: String(r.value ?? "") }));
    }
    if (o && typeof o === "object") {
      return Object.entries(o).map(([k, v]) => ({ name: k, value: String(v ?? "") }));
    }
  } catch {
    /* 无效 JSON：保持空行，保存时由服务端校验兜底 */
  }
  return [];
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
  // 本地保留空行，避免“点 Add 后尚未命名就被序列化过滤掉”。
  const [rows, setRows] = useState<RowEntry[]>(() => parseRows(value));
  // #84：props 变化重置行——渲染期重置模式（React 官方推荐，替代 effect 内 setState）。
  const [prevValue, setPrevValue] = useState(value);
  // 记录最近聚焦的 value 输入行：宏点击追加到该行，避免总是塞进最后一行。
  const [activeIdx, setActiveIdx] = useState<number>(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  if (prevValue !== value) {
    setPrevValue(value);
    setRows(parseRows(value));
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
            aria-label={`${label} name ${idx + 1}`}
            className="tc-input w-[40%]"
            placeholder="name"
            value={row.name}
            onChange={(e) => commit(rows.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r)))}
          />
          <input
            aria-label={`${label} value ${idx + 1}`}
            className="tc-input min-w-0 flex-1"
            placeholder={urlValues ? "https://…" : "value"}
            value={row.value}
            onFocus={() => setActiveIdx(idx)}
            onChange={(e) => commit(rows.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)))}
          />
          <button
            type="button"
            aria-label={`Remove ${label} ${idx + 1}`}
            className="tc-btn"
            onClick={() => commit(rows.filter((_, i) => i !== idx))}
          >
            Remove
          </button>
        </div>
      ))}
      <button
        type="button"
        className="tc-btn"
        aria-label={`Add ${label}`}
        onClick={() => setRows([...rows, { name: "", value: "" }])}
      >
        Add row
      </button>
      {macros && macros.length > 0 && (
        <div
          className="flex flex-wrap items-center gap-1.5"
          data-testid={`macros-${label.toLowerCase().replace(/\s+/g, "-")}`}
        >
          <span className="text-xs text-[var(--tc-muted)]">Macros:</span>
          {macros.map((token) => (
            <button
              key={token}
              type="button"
              className="rounded border border-[var(--tc-border)] px-1.5 py-0.5 font-mono text-xs text-[var(--tc-text)] hover:bg-[var(--tc-hover)]"
              aria-label={`Append macro ${token}`}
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
