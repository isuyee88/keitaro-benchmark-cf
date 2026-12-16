// #1641 Step 4：受控 dropdown 入栈的 Mantine MultiSelect 统一封装（与 StackedSelect 同型）。
// 展开时注册到 dialog-layer 栈顶：Escape 只收起下拉，不关闭所在 Modal/页面（否则 FilterDialog
// 会在下拉展开时被整层关掉并丢弃草稿）；下拉层级走 --z-popover / --z-modal-popover 语义 token。
import { useContext, useState } from "react";
import { MultiSelect, type MultiSelectProps } from "@mantine/core";
import { DialogDepth, popupZIndex, useEscapeLayer } from "../lib/dialog-layer";

export default function StackedMultiSelect({
  comboboxProps,
  onDropdownOpen,
  onDropdownClose,
  ...props
}: MultiSelectProps) {
  const depth = useContext(DialogDepth);
  const [open, setOpen] = useState(false);
  useEscapeLayer(() => setOpen(false), open);
  return (
    <MultiSelect
      {...props}
      dropdownOpened={open}
      onDropdownOpen={() => {
        setOpen(true);
        onDropdownOpen?.();
      }}
      onDropdownClose={() => {
        setOpen(false);
        onDropdownClose?.();
      }}
      comboboxProps={{ ...comboboxProps, zIndex: popupZIndex(depth) }}
    />
  );
}
