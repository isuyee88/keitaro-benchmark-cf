/**
 * @module web/src/components/HeaderMenu
 * Topbar APG menu-button primitive shared by Help, Account, and Notifications menus.
 */
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { ActionIcon } from "@mantine/core";
import { Icon, type IconName } from "./icons";
import { useEscapeLayer } from "../lib/dialog-layer";

/**
 * 顶栏菜单按钮（W3C APG menu-button）：箭头/Home/End/Esc 键盘循环、外点关闭、触发按钮还焦。
 * 由 AppShell 顶栏的 Help/Account/Notifications 共用；通知面板作为 lazy 子组件引用本件。
 */
export function HeaderMenu({
  label,
  icon,
  children,
  menu = true,
  badge,
  onOpen,
  menuClassName,
}: {
  label: string;
  icon: IconName;
  /** 是否声明菜单语义；通知等静态面板用 false（无 menuitem、不设 aria-haspopup）。 */
  menu?: boolean;
  /** 触发器内的角标（如通知未读数）；装饰性，计数在 aria-label 里表达。 */
  badge?: ReactNode;
  /** 菜单打开时回调（通知面板用于写入已读标记）。 */
  onOpen?: () => void;
  /** 追加到下拉容器的布局类（如通知面板在窄屏下的宽度约束）。 */
  menuClassName?: string;
  /** 第二参数为触发器 ref：帮助详情关闭后需还焦到仍挂载的顶栏按钮（菜单项会卸载）。 */
  children: (close: () => void, trigger: RefObject<HTMLButtonElement | null>) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const baseId = useId();
  const triggerId = `${baseId}-trigger`;
  const menuId = `${baseId}-menu`;
  // #611 C03：ArrowUp 打开时聚焦菜单末项（W3C APG menu-button）。
  const focusLastRef = useRef(false);
  const returnFocusRafRef = useRef<number | null>(null);

  const close = useCallback(() => setOpen(false), []);
  const openNow = useCallback(() => {
    if (returnFocusRafRef.current !== null) {
      cancelAnimationFrame(returnFocusRafRef.current);
      returnFocusRafRef.current = null;
    }
    onOpen?.();
    setOpen(true);
  }, [onOpen]);
  const toggle = useCallback(() => {
    if (open) setOpen(false);
    else openNow();
  }, [open, openNow]);
  const closeReturnFocus = useCallback(() => {
    setOpen(false);
    if (returnFocusRafRef.current !== null) cancelAnimationFrame(returnFocusRafRef.current);
    returnFocusRafRef.current = requestAnimationFrame(() => {
      returnFocusRafRef.current = null;
      triggerRef.current?.focus();
    });
  }, []);

  useEscapeLayer(closeReturnFocus, open);

  useEffect(() => {
    return () => {
      if (returnFocusRafRef.current !== null) cancelAnimationFrame(returnFocusRafRef.current);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  // #611 C03：打开后聚焦首项（ArrowUp 则为末项）；若子菜单为 lazy chunk，待 menuitem 挂载后补聚焦。
  useEffect(() => {
    if (!open) return;
    const focusEdge = () => {
      const container = menuRef.current;
      if (!container) return false;
      const items = container.querySelectorAll<HTMLElement>('[role="menuitem"]');
      if (items.length === 0) return false;
      // 异步内容到达时只在焦点仍在触发器/菜单内（或浏览器未把焦点放到按钮时的 body）才自动聚焦；
      // 用户已主动把焦点移到搜索框等外部目标时不抢焦点（F-SHELL-02）。
      const active = document.activeElement;
      const activeIsInside =
        active === triggerRef.current ||
        active === document.body ||
        active === document.documentElement ||
        (active instanceof Node && container.contains(active));
      if (!activeIsInside) {
        focusLastRef.current = false;
        return true;
      }
      items[focusLastRef.current ? items.length - 1 : 0].focus();
      focusLastRef.current = false;
      return true;
    };
    if (focusEdge() || !menuRef.current) return;
    const observer = new MutationObserver(() => {
      if (focusEdge()) observer.disconnect();
    });
    observer.observe(menuRef.current, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [open]);

  const menuitems = () => menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [];
  const moveFocus = (delta: number) => {
    const items = menuitems();
    if (items.length === 0) return;
    const current = document.activeElement;
    let idx = Array.prototype.indexOf.call(items, current);
    if (idx < 0) idx = delta > 0 ? -1 : items.length;
    items[(idx + delta + items.length) % items.length].focus();
  };

  const onTriggerKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      focusLastRef.current = e.key === "ArrowUp";
      openNow();
    } else if (e.key === "Escape") {
      setOpen(false);
    } else if (e.key === "Tab") {
      // 焦点将离开触发器：关闭菜单，不抢焦点（浏览器继续默认 Tab 顺序）。
      setOpen(false);
    }
  };

  const onMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      moveFocus(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      moveFocus(-1);
    } else if (e.key === "Home") {
      e.preventDefault();
      menuitems()[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      const items = menuitems();
      items[items.length - 1]?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeReturnFocus();
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div ref={ref} className="relative">
      <ActionIcon
        ref={triggerRef}
        id={triggerId}
        type="button"
        variant="subtle"
        size={40}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup={menu ? "menu" : undefined}
        aria-controls={open ? menuId : undefined}
        onClick={toggle}
        onKeyDown={onTriggerKeyDown}
        style={{ color: "var(--tc-topbar-text)" }}
        className="relative text-[var(--tc-topbar-text)] hover:bg-white/10"
      >
        <Icon name={icon} width={24} height={24} />
        {badge}
      </ActionIcon>
      {open && (
        <div
          id={menuId}
          ref={menuRef}
          role={menu ? "menu" : undefined}
          aria-labelledby={menu ? triggerId : undefined}
          onKeyDown={onMenuKeyDown}
          className={[
            "fixed inset-x-3 top-12 sm:absolute sm:inset-x-auto sm:right-0 sm:top-11 z-50 max-h-[calc(100dvh-56px)] min-w-56 overflow-y-auto overscroll-contain rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] py-1 text-sm text-[var(--tc-text)] shadow-lg",
            menuClassName ?? "",
          ].join(" ")}
        >
          {children(close, triggerRef)}
        </div>
      )}
    </div>
  );
}
