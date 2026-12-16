// TemplateCombobox.tsx —— 模板字段的就地搜索下拉。
// Source「From template」/ Network「Template」直接在这里搜模板库（id/名称/参数摘要），
// 选中即套用参数行；不再需要单独的 Settings → Templates 页面。
// #1545：自研 absolute listbox 收敛到 Mantine Combobox（withinPortal + Floating UI），
// 补 aria-activedescendant / role=listbox / aria-selected；展开时注册到 dialog-layer 栈，
// Escape 只收起下拉，不关闭所在整页编辑器/Modal。筛选行为（query 过滤、清空项、键盘上下/Enter）保持不变。
import { useContext, useEffect, useId, useMemo, useState } from "react";
import { Combobox, ScrollArea, useCombobox } from "@mantine/core";
import { useTranslation } from "react-i18next";

import { filterTemplateOptions, type TemplateOption } from "../lib/template-options";
import { DialogDepth, popupZIndex, useEscapeLayer } from "../lib/dialog-layer";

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
  const { t } = useTranslation();
  const tr = (key: string, defaultValue: string, values?: Record<string, unknown>): string =>
    t(key, defaultValue, values ?? {});
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const depth = useContext(DialogDepth);
  const reactId = useId();
  const baseId = testId ?? `template-combobox-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const listboxId = `${baseId}-listbox`;
  const optionId = (index: number) => `${baseId}-option-${index}`;

  const current = options.find((o) => o.id === value);
  const items = useMemo(() => {
    const list = filterTemplateOptions(options, query);
    return query.trim() ? list : [CLEAR, ...list];
  }, [options, query]);

  const close = () => {
    setOpen(false);
    setQuery("");
    setActive(0);
  };
  const combobox = useCombobox({
    opened: open,
    onDropdownClose: close,
  });
  // 展开时作为栈顶浮层独占 Escape（不惊动下层整页编辑器/Modal）。
  useEscapeLayer(close, open);

  useEffect(() => {
    if (!open) return;
    document.getElementById(`${baseId}-option-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [open, active, baseId]);

  const pick = (id: string) => {
    onChange(id);
    close();
  };

  const visible = open;

  return (
    <Combobox
      store={combobox}
      withinPortal
      keepMounted={false}
      zIndex={popupZIndex(depth)}
      onOptionSubmit={(submitted) => pick(submitted === "__clear__" ? "" : submitted)}
    >
      <Combobox.Target withKeyboardNavigation={false} withAriaAttributes={false}>
        <input
          aria-label={label}
          role="combobox"
          aria-expanded={visible}
          aria-controls={listboxId}
          aria-activedescendant={visible && items[active] ? optionId(active) : undefined}
          aria-autocomplete="list"
          aria-haspopup="listbox"
          data-mantine-stop-propagation={visible ? "true" : undefined}
          autoComplete="off"
          className="tc-input w-full"
          data-testid={testId}
          placeholder={
            options.length
              ? tr("templateCombobox.search", "Search {{count}} templates…", { count: options.length })
              : tr("templateCombobox.empty", "No templates in library")
          }
          value={visible ? query : (current?.label ?? value)}
          onFocus={() => {
            setQuery("");
            setActive(0);
            setOpen(true);
          }}
          onClick={() => setOpen(true)}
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
                close();
              }
            }
          }}
        />
      </Combobox.Target>
      <Combobox.Dropdown p={0}>
        <ScrollArea.Autosize mah={256} type="scroll">
          <Combobox.Options
            id={listboxId}
            aria-label={tr("templateCombobox.optionsAria", "{{label}} options", { label })}
          >
            {items.length === 0 && (
              <Combobox.Empty>{tr("templateCombobox.noMatch", "No matching template")}</Combobox.Empty>
            )}
            {items.map((o, idx) => (
              <Combobox.Option
                key={o.id || "__clear"}
                id={optionId(idx)}
                value={o.id || "__clear__"}
                active={idx === active}
                selected={o.id === value}
                aria-selected={o.id === value}
                onMouseEnter={() => setActive(idx)}
                className={`flex w-full items-baseline justify-between gap-3 px-3 py-1.5 text-left ${
                  idx === active ? "bg-[var(--tc-active)]" : ""
                }`}
              >
                <span className={o.legacy ? "text-[var(--tc-text-muted)]" : undefined}>{o.label}</span>
                {o.hint && <span className="shrink-0 font-mono text-[13px] text-[var(--tc-text-muted)]">{o.hint}</span>}
              </Combobox.Option>
            ))}
          </Combobox.Options>
        </ScrollArea.Autosize>
      </Combobox.Dropdown>
    </Combobox>
  );
}
