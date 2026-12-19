/**
 * @module web/src/components/TimezoneSelect
 * #947/#942：报表时区可搜索下拉（Combobox 原生，镜像 RelationSelect 模式）。
 * 用 Combobox 而非原生 select，是因为 IANA 时区 400+ 项，原生控件无法输入过滤。
 * 每个选项同时展示标准 UTC 偏移（如 "(UTC+8) Asia/Shanghai"），并支持直接按 "+8" / "UTC-5" / 城市名搜索。
 */
import { useContext, useMemo, useState } from "react";
import { Combobox, ScrollArea, TextInput, useCombobox } from "@mantine/core";
import { utcOffsetLabel } from "../lib/display-timezone";
import { DialogDepth, popupZIndex, useEscapeLayer } from "../lib/dialog-layer";

/** 将 IANA 时区名格式化为带 UTC 偏移前缀的展示文本。 */
export function formatTimezoneOption(zone: string): string {
  const offset = utcOffsetLabel(zone);
  return offset ? `(${offset}) ${zone}` : zone;
}

/** 可按城市名或 UTC 偏移过滤的时区 Combobox 选择器。 */
export default function TimezoneSelect({
  value,
  onChange,
  zones,
  testId,
  id,
  ariaLabel,
  placeholder = "Search timezone or UTC offset (e.g. +8, Tokyo)…",
}: {
  value: string;
  onChange: (zone: string) => void;
  zones: readonly string[];
  testId?: string;
  /** 透传到 input；传入时可由外部 <label htmlFor> 建立可访问名称关联（F-SETTINGS-04）。 */
  id?: string;
  /** 未提供外部 label 时的可访问名称；有 id 时缺省交给 label 元素。 */
  ariaLabel?: string;
  placeholder?: string;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const depth = useContext(DialogDepth);
  const close = () => {
    setOpen(false);
    setQuery("");
  };
  const combobox = useCombobox({
    opened: open,
    onDropdownClose: close,
  });
  // #1545：展开时注册到 dialog-layer 栈顶；Escape 只收起下拉，不关闭所在整页编辑器/Modal。
  useEscapeLayer(close, open);
  const labeled = useMemo(() => zones.map((z) => ({ zone: z, label: formatTimezoneOption(z) })), [zones]);
  const q = query.trim().toLowerCase();
  const matches = useMemo(
    () => (q ? labeled.filter((item) => item.label.toLowerCase().includes(q)) : labeled),
    [labeled, q],
  );
  const choose = (next: string) => {
    onChange(next);
    combobox.closeDropdown();
  };
  return (
    <Combobox store={combobox} withinPortal zIndex={popupZIndex(depth)} onOptionSubmit={(v) => choose(v)}>
      <Combobox.Target withExpandedAttribute>
        <TextInput
          id={id}
          size="xs"
          w={280}
          autoComplete="off"
          role="combobox"
          aria-autocomplete="list"
          aria-label={ariaLabel ?? (id ? undefined : "Timezone")}
          data-testid={testId}
          placeholder={placeholder}
          value={open ? query : formatTimezoneOption(value)}
          onFocus={() => {
            setOpen(true);
            setQuery("");
          }}
          onClick={() => setOpen(true)}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setOpen(true);
          }}
        />
      </Combobox.Target>
      <Combobox.Dropdown p={0}>
        <ScrollArea.Autosize mah={256} type="scroll">
          <Combobox.Options aria-label="Timezone options">
            {matches.map((item) => (
              <Combobox.Option key={item.zone} value={item.zone} active={item.zone === value}>
                {item.label}
              </Combobox.Option>
            ))}
            {matches.length === 0 && <Combobox.Empty>No matching timezone</Combobox.Empty>}
          </Combobox.Options>
        </ScrollArea.Autosize>
      </Combobox.Dropdown>
    </Combobox>
  );
}
