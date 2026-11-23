// HelpTip.tsx —— 字段旁的 "?" toggletip（自绘 SVG，无第三方依赖）。
// 交互：悬停/聚焦打开，点击固定或关闭，Esc 与点击外部关闭；触屏可点开（不依赖 hover）。
// 文本同时通过 aria-describedby 暴露给读屏，关闭时也可被读到。
import { useEffect, useId, useRef, useState } from "react";

import { Icon } from "./icons";

export default function HelpTip({ text, label }: { text: string; label: string }) {
  const id = useId();
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const open = hover || pinned;

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPinned(false);
        setHover(false);
      }
    };
    const onPointer = (event: PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) {
        setPinned(false);
        setHover(false);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  return (
    <span
      ref={root}
      className="relative inline-flex align-middle"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <button
        type="button"
        data-testid="help-tip"
        aria-label={label}
        aria-expanded={open}
        aria-describedby={id}
        className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[var(--tc-muted)] hover:text-[var(--tc-text)] focus-visible:text-[var(--tc-text)] focus-visible:outline focus-visible:outline-2"
        onFocus={() => setHover(true)}
        onBlur={() => setHover(false)}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setPinned((value) => !value);
        }}
      >
        <Icon name="help" width={15} height={15} aria-hidden="true" />
      </button>
      <span
        id={id}
        role="tooltip"
        data-testid="help-tip-content"
        className={
          open
            ? "absolute left-0 top-full z-50 mt-1 w-72 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface,#fff)] p-3 text-xs font-normal leading-relaxed text-[var(--tc-text)] shadow-lg"
            : "sr-only"
        }
      >
        {text}
      </span>
    </span>
  );
}
