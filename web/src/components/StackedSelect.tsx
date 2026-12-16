// #1545：受控 dropdown 入栈的 Mantine Select 统一封装。
// 展开时注册到 dialog-layer 栈顶：Escape 只收起下拉，不惊动所在页面/Modal 的 Escape 处理；
// 下拉层级走 --z-dropdown / --z-modal-popover 语义 token（dropdownZIndex(depth)），不再写死数字。
import { useContext, useState } from "react";
import { Select, type SelectProps } from "@mantine/core";
import { DialogDepth, dropdownZIndex, useEscapeLayer } from "../lib/dialog-layer";

export default function StackedSelect({ comboboxProps, onDropdownOpen, onDropdownClose, ...props }: SelectProps) {
  const depth = useContext(DialogDepth);
  const [open, setOpen] = useState(false);
  useEscapeLayer(() => setOpen(false), open);
  return (
    <Select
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
      comboboxProps={{ ...comboboxProps, zIndex: dropdownZIndex(depth) }}
    />
  );
}
