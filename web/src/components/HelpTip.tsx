// HelpTip.tsx —— 字段旁的 "?" toggletip（自绘 SVG，无第三方依赖）。
// 交互：悬停/聚焦打开，点击固定或关闭，Esc 与点击外部关闭；触屏可点开（不依赖 hover）。
// 文本同时通过 aria-describedby 暴露给读屏，关闭时也可被读到。
// #1545：Esc 注册进 dialog-layer 栈（只关最上层提示、不静默关掉所在 Modal/离开编辑器），
// 并按实际内容高度/触发点位置在视口内翻转 + 限宽限高（375/390 与短视口不裁剪）。
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";

import { Icon } from "./icons";
import { useEscapeLayer } from "../lib/dialog-layer";

type Placement = { left: number; top: number; width: number };

export default function HelpTip({ text, label }: { text: string; label: string }) {
  const id = useId();
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const root = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLSpanElement>(null);
  const suppressFocusOpen = useRef(false);
  const open = hover || pinned;

  const close = () => {
    setPinned(false);
    setHover(false);
  };
  // Esc 由栈顶层独占：关闭提示并把焦点归还触发按钮；避免 focus() 触发 onFocus 又立刻重开。
  const handleEscape = () => {
    close();
    const trigger = triggerRef.current;
    if (trigger && document.activeElement !== trigger) {
      suppressFocusOpen.current = true;
      trigger.focus();
      window.setTimeout(() => {
        suppressFocusOpen.current = false;
      }, 0);
    }
  };
  useEscapeLayer(handleEscape, open);

  useLayoutEffect(() => {
    // 关闭时保留上次定位（不可见）；重新打开时本 effect 在绘制前重算并覆盖，避免 setState-in-effect。
    if (!open) return;
    const rootEl = root.current;
    const contentEl = contentRef.current;
    if (!rootEl || !contentEl || typeof window === "undefined") return;
    const position = () => {
      const rect = rootEl.getBoundingClientRect();
      const margin = 12;
      const gap = 4;
      const width = Math.min(288, window.innerWidth - margin * 2);
      // 首次渲染用 maxWidth 兜底测量高度；测量后按视口可用高度限高并允许内部滚动。
      const height = Math.min(contentEl.offsetHeight, window.innerHeight - margin * 2);
      const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
      const below = rect.bottom + gap;
      const above = rect.top - gap - height;
      const placeTop = below + height > window.innerHeight - margin && above >= margin;
      const top = Math.max(margin, Math.min(placeTop ? above : below, window.innerHeight - height - margin));
      setPlacement({ left: left - rect.left, top: top - rect.top, width });
    };
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) {
        setPinned(false);
        setHover(false);
      }
    };
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  const openStyle: CSSProperties | undefined = open
    ? {
        left: placement?.left ?? 0,
        top: placement?.top ?? 0,
        width: placement?.width ?? Math.min(288, typeof window !== "undefined" ? window.innerWidth - 24 : 288),
        maxWidth: "calc(100vw - 24px)",
        maxHeight: "calc(100dvh - 24px)",
        overflowY: "auto",
        visibility: placement ? "visible" : "hidden",
        zIndex: "var(--z-popover)",
      }
    : undefined;

  return (
    <span
      ref={root}
      className="relative inline-flex align-middle"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <button
        ref={triggerRef}
        type="button"
        data-testid="help-tip"
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        aria-describedby={id}
        data-mantine-stop-propagation={open ? "true" : undefined}
        className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[var(--tc-muted)] hover:text-[var(--tc-text)] focus-visible:text-[var(--tc-text)] focus-visible:outline focus-visible:outline-2"
        onFocus={() => {
          if (suppressFocusOpen.current) {
            suppressFocusOpen.current = false;
            return;
          }
          setHover(true);
        }}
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
        ref={contentRef}
        role="region"
        aria-label={label}
        data-testid="help-tip-content"
        data-mantine-stop-propagation={open ? "true" : undefined}
        style={openStyle}
        className={
          open
            ? "absolute rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface,#fff)] p-3 text-xs font-normal leading-relaxed text-[var(--tc-text)] shadow-lg"
            : "sr-only"
        }
      >
        {text}
      </span>
    </span>
  );
}
