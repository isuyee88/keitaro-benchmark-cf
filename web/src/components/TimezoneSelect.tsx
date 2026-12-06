// TimezoneSelect.tsx —— #947/#942：报表时区可搜索下拉（Combobox 原生，镜像 RelationSelect 模式）。
// 用 Combobox 而非原生 <select>，是因为 IANA 时区 400+ 项、原生 select 无法输入过滤。
import { useMemo, useState } from "react";
import { Combobox, ScrollArea, useCombobox } from "@mantine/core";

export default function TimezoneSelect({
  value,
  onChange,
  zones,
  testId,
  placeholder = "Search timezone…",
}: {
  value: string;
  onChange: (zone: string) => void;
  zones: readonly string[];
  testId?: string;
  placeholder?: string;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const combobox = useCombobox({
    opened: open,
    onDropdownClose: () => {
      setOpen(false);
      setQuery("");
    },
  });
  const q = query.trim().toLowerCase();
  const matches = useMemo(() => (q ? zones.filter((z) => z.toLowerCase().includes(q)) : zones), [zones, q]);
  const choose = (next: string) => {
    onChange(next);
    combobox.closeDropdown();
  };
  return (
    <Combobox store={combobox} withinPortal keepMounted={false} onOptionSubmit={(v) => choose(v)}>
      <Combobox.Target>
        <input
          className="tc-input w-[220px]"
          autoComplete="off"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          data-testid={testId}
          placeholder={placeholder}
          value={open ? query : value}
          onFocus={() => {
            setOpen(true);
            setQuery("");
          }}
          onClick={() => setOpen(true)}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
        />
      </Combobox.Target>
      <Combobox.Dropdown p={0}>
        <ScrollArea.Autosize mah={256} type="scroll">
          <Combobox.Options aria-label="Timezone options">
            {matches.map((z) => (
              <Combobox.Option key={z} value={z} active={z === value}>
                {z}
              </Combobox.Option>
            ))}
            {matches.length === 0 && <Combobox.Empty>No matching timezone</Combobox.Empty>}
          </Combobox.Options>
        </ScrollArea.Autosize>
      </Combobox.Dropdown>
    </Combobox>
  );
}
