// TemplateCombobox.tsx —— 模板字段的就地搜索下拉。
// Source「From template」/ Network「Template」直接在这里搜模板库（id/名称/参数摘要），
// 选中即套用参数行；不再需要单独的 Settings → Templates 页面。
import { useEffect, useMemo, useRef, useState } from "react";

import { filterTemplateOptions, type TemplateOption } from "../lib/template-options";

const CLEAR: TemplateOption = { id: "", label: "—", hint: "", legacy: false };

export default function TemplateCombobox({
  label,
  value,
  options,
  onChange,
  testId,
}: {
  label: string;
  value: string;
  options: TemplateOption[];
  onChange: (id: string) => void;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  const current = options.find((o) => o.id === value);
  const items = useMemo(() => {
    const list = filterTemplateOptions(options, query);
    return query.trim() ? list : [CLEAR, ...list];
  }, [options, query]);

  // 点到组件外面就收起（不依赖失焦顺序，避免和选项的 onMouseDown 抢事件）。
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const pick = (id: string) => {
    onChange(id);
    setOpen(false);
    setQuery("");
    setActive(0);
  };

  const visible = open;

  return (
    <div ref={rootRef} className="relative">
      <input
        aria-label={label}
        role="combobox"
        aria-expanded={visible}
        aria-controls={testId ? `${testId}-listbox` : undefined}
        aria-autocomplete="list"
        autoComplete="off"
        className="tc-input w-full"
        data-testid={testId}
        placeholder={options.length ? `Search ${options.length} templates…` : "No templates in library"}
        value={visible ? query : (current?.label ?? value)}
        onFocus={() => {
          setQuery("");
          setActive(0);
          setOpen(true);
        }}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
            setActive((i) => Math.min(i + 1, items.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
          } else if (e.key === "Enter") {
            if (open && items[active]) {
              e.preventDefault();
              pick(items[active].id);
            }
          } else if (e.key === "Escape") {
            if (open) {
              e.stopPropagation();
              setOpen(false);
              setQuery("");
            }
          }
        }}
      />
      {visible && (
        <div
          role="listbox"
          id={testId ? `${testId}-listbox` : undefined}
          aria-label={`${label} options`}
          className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] py-1 text-sm shadow-lg"
        >
          {items.length === 0 && <p className="px-3 py-2 text-[var(--tc-muted)]">No matching template</p>}
          {items.map((o, idx) => (
            <button
              key={o.id || "__clear"}
              type="button"
              role="option"
              aria-selected={o.id === value}
              // 用 mousedown 抢在 input 失焦前选中，键盘路径走 Enter。
              onMouseDown={(e) => {
                e.preventDefault();
                pick(o.id);
              }}
              onMouseEnter={() => setActive(idx)}
              className={`flex w-full items-baseline justify-between gap-3 px-3 py-1.5 text-left ${
                idx === active ? "bg-[var(--tc-active)]" : ""
              }`}
            >
              <span className={o.legacy ? "text-[var(--tc-text-muted)]" : undefined}>{o.label}</span>
              {o.hint && <span className="shrink-0 font-mono text-[11px] text-[var(--tc-text-muted)]">{o.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
