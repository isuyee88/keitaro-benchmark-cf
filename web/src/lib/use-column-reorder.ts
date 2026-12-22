import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { moveColumn } from "./column-order";

/** 显式拖拽握柄：表头（.tc-drag-handle）与实体列面板（[data-drag-handle]）。 */
const DRAG_HANDLE_SELECTOR = ".tc-drag-handle, [data-drag-handle]";
/** 这些控件/分隔条永远不触发列重排拖拽（点击/拖拽有自己的语义）。 */
const DRAG_BLOCK_SELECTOR = 'input,select,textarea,[role="separator"]';

function prefersCoarsePointer(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches
  );
}

/**
 * #1541：判断一次 pointerdown 是否应启动列重排拖拽。
 * 桌面指针沿用「整行/整表头可拖」；粗指针或触摸/笔输入只允许从显式握柄开始，
 * 这样在列选择面板与表头上滑动仍走浏览器原生滚动，不再被 touch-action:none 抢占。
 */
export function canStartColumnDrag(
  target: Element | null,
  { coarse = false, pointerType = "mouse" }: { coarse?: boolean; pointerType?: string } = {},
): boolean {
  if (!target || typeof target.closest !== "function") return false;
  if (target.closest(DRAG_BLOCK_SELECTOR)) return false;
  if (coarse || pointerType === "touch" || pointerType === "pen") {
    return Boolean(target.closest(DRAG_HANDLE_SELECTOR));
  }
  return true;
}

/**
 * Bounding-box fallback when pointer drifts slightly out of inner header spans (e.g. into th padding or tbody).
 */
function findTargetKeyByRect<K extends string>(
  group: Element,
  keys: readonly K[],
  clientX: number,
  clientY: number,
): K | undefined {
  const nodes = Array.from(group.querySelectorAll<HTMLElement>("[data-column-key]")).filter(
    (node) => node.closest("[data-column-order-group]") === group && keys.includes(node.dataset.columnKey as K),
  );
  if (nodes.length === 0) return undefined;
  const rects = nodes.map((node) => ({
    key: node.dataset.columnKey as K,
    rect: (node.closest("th") ?? node).getBoundingClientRect(),
  }));
  const first = rects[0]!.rect;
  const last = rects[rects.length - 1]!.rect;
  const horizontal = Math.abs(last.left - first.left) >= Math.abs(last.top - first.top);
  const groupRect = group.getBoundingClientRect();
  if (horizontal) {
    if (clientY < groupRect.top - 48 || clientY > groupRect.bottom + 48) return undefined;
    const exact = rects.find(({ rect }) => clientX >= rect.left && clientX <= rect.right);
    return exact?.key;
  }
  if (clientX < groupRect.left - 48 || clientX > groupRect.right + 48) return undefined;
  const exact = rects.find(({ rect }) => clientY >= rect.top && clientY <= rect.bottom);
  return exact?.key;
}

/** Pointer behavior shared by full table headers and selector rows. Each group is isolated. */
export function useColumnReorder<K extends string>(keys: readonly K[], onChange: (keys: K[]) => void) {
  const [over, setOver] = useState<K | null>(null);
  const overRef = useRef<K | null>(null);
  const [coarse, setCoarse] = useState(prefersCoarsePointer);
  const cleanup = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);
  const updateOver = (next: K | null) => {
    if (overRef.current === next) return;
    overRef.current = next;
    setOver(next);
  };
  const suppressTimer = useRef<number | null>(null);
  const clearClickCleanup = useRef<(() => void) | null>(null);
  const resetSuppressClick = () => {
    suppressClick.current = false;
    if (suppressTimer.current !== null) {
      window.clearTimeout(suppressTimer.current);
      suppressTimer.current = null;
    }
    clearClickCleanup.current?.();
    clearClickCleanup.current = null;
  };
  useEffect(
    () => () => {
      cleanup.current?.();
      resetSuppressClick();
    },
    [],
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(pointer: coarse)");
    const sync = () => setCoarse(media.matches);
    sync();
    media.addEventListener?.("change", sync);
    return () => media.removeEventListener?.("change", sync);
  }, []);

  const onPointerDown = (key: K, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    // A new press is intentional, including a checkbox after a drag released outside the group.
    resetSuppressClick();
    if (!keys.includes(key)) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!canStartColumnDrag(target, { coarse, pointerType: event.pointerType })) return;
    const group = event.currentTarget.closest("[data-column-order-group]");
    if (!group) return;
    cleanup.current?.();
    const x = event.clientX;
    const y = event.clientY;
    let moved = false;
    let rafId = 0;
    let lastPointer: PointerEvent | null = null;
    let prevUserSelect: string | null = null;
    let prevCursor: string | null = null;
    const lockDragBodyStyle = () => {
      if (prevUserSelect !== null || typeof document === "undefined" || !document.body) return;
      prevUserSelect = document.body.style.userSelect;
      prevCursor = document.body.style.cursor;
      document.body.style.userSelect = "none";
      document.body.style.cursor = "grabbing";
    };
    const restoreDragBodyStyle = () => {
      if (prevUserSelect === null || typeof document === "undefined" || !document.body) return;
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor ?? "";
      prevUserSelect = null;
      prevCursor = null;
    };
    const targetAt = (pointer: PointerEvent): K | undefined => {
      const hit = document
        .elementFromPoint(pointer.clientX, pointer.clientY)
        ?.closest<HTMLElement>("[data-column-key]");
      if (hit && hit.closest("[data-column-order-group]") === group) {
        const targetKey = hit.dataset.columnKey as K;
        if (keys.includes(targetKey)) return targetKey;
      }
      return findTargetKeyByRect(group, keys, pointer.clientX, pointer.clientY);
    };
    const stop = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      lastPointer = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", keydown, true);
      restoreDragBodyStyle();
      cleanup.current = null;
    };
    const move = (pointer: PointerEvent) => {
      if (pointer.pointerId !== event.pointerId) return;
      if (!moved && Math.hypot(pointer.clientX - x, pointer.clientY - y) < 5) return;
      moved = true;
      lockDragBodyStyle();
      pointer.preventDefault();
      lastPointer = pointer;
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        if (lastPointer) updateOver(targetAt(lastPointer) ?? null);
      });
    };
    const clearOnNativeClick = (clickEvent: globalThis.MouseEvent) => {
      if (group.contains(clickEvent.target as Node)) {
        resetSuppressClick();
        clickEvent.preventDefault();
        clickEvent.stopPropagation();
      }
    };
    const attachClickSuppressor = () => {
      resetSuppressClick();
      suppressClick.current = true;
      window.addEventListener("click", clearOnNativeClick, true);
      clearClickCleanup.current = () => {
        window.removeEventListener("click", clearOnNativeClick, true);
      };
    };
    const scheduleClear = () => {
      if (suppressTimer.current !== null) window.clearTimeout(suppressTimer.current);
      suppressTimer.current = window.setTimeout(() => {
        resetSuppressClick();
      }, 250);
    };
    const suppressReleaseClick = () => {
      attachClickSuppressor();
      scheduleClear();
    };
    const cancel = () => {
      stop();
      updateOver(null);
      if (moved) {
        // Escape precedes pointerup by an arbitrary interval. Consume the release click,
        // and clear after pointerup so moving outside never leaks into the next click.
        attachClickSuppressor();
        const clearOnUp = (upEvent: PointerEvent) => {
          window.removeEventListener("pointerup", clearOnUp, true);
          if (!group.contains(upEvent.target as Node)) {
            resetSuppressClick();
            return;
          }
          scheduleClear();
        };
        window.addEventListener("pointerup", clearOnUp, true);
      }
    };
    const keydown = (keyboard: globalThis.KeyboardEvent) => {
      if (keyboard.key === "Escape") {
        keyboard.preventDefault();
        keyboard.stopPropagation();
        moved = true;
        cancel();
      }
    };
    const finish = (pointer: PointerEvent) => {
      if (pointer.pointerId !== event.pointerId) return;
      stop();
      updateOver(null);
      if (!moved) return;
      // A drag starting on a sortable label must not also change the row sort.
      suppressReleaseClick();
      const hitKey = targetAt(pointer);
      if (hitKey) onChange(moveColumn(keys, key, hitKey));
    };
    cleanup.current = () => {
      stop();
      updateOver(null);
    };
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", finish, true);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", keydown, true);
  };
  const onClickCapture = (event: MouseEvent<HTMLElement>) => {
    if (!suppressClick.current) return;
    resetSuppressClick();
    event.preventDefault();
    event.stopPropagation();
  };
  const onKeyDown = (key: K, event: KeyboardEvent<HTMLElement>) => {
    if (!event.altKey) return;
    const direction =
      event.key === "ArrowLeft" || event.key === "ArrowUp"
        ? -1
        : event.key === "ArrowRight" || event.key === "ArrowDown"
          ? 1
          : 0;
    if (!direction) return;
    event.preventDefault();
    const target = keys[keys.indexOf(key) + direction];
    if (target) onChange(moveColumn(keys, key, target));
  };
  return {
    over,
    onClickCapture,
    headerProps: (key: K) => ({
      "data-column-key": key,
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => onPointerDown(key, event),
      onClickCapture,
      // #1541：不再把 touch-action:none 铺满整行/整表头（会阻断滚动）；
      // 触摸滚动由浏览器接管，握柄自身用 CSS `.tc-drag-handle { touch-action: none }` 锁定手势。
      style: { userSelect: "none" } as const,
    }),
    handleProps: (key: K) => ({ onKeyDown: (event: KeyboardEvent<HTMLElement>) => onKeyDown(key, event) }),
  };
}
