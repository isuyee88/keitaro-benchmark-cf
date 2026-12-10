import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { moveColumn } from "./column-order";

/** Pointer behavior shared by full table headers and selector rows. Each group is isolated. */
export function useColumnReorder<K extends string>(keys: readonly K[], onChange: (keys: K[]) => void) {
  const [over, setOver] = useState<K | null>(null);
  const cleanup = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);
  useEffect(() => () => cleanup.current?.(), []);

  const onPointerDown = (key: K, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    // A new press is intentional, including a checkbox after a drag released outside the group.
    suppressClick.current = false;
    if (!keys.includes(key)) return;
    if ((event.target as Element).closest('input,select,textarea,[role="separator"]')) return;
    const group = event.currentTarget.closest("[data-column-order-group]");
    if (!group) return;
    cleanup.current?.();
    const x = event.clientX;
    const y = event.clientY;
    let moved = false;
    const targetAt = (pointer: PointerEvent): K | undefined => {
      const target = document
        .elementFromPoint(pointer.clientX, pointer.clientY)
        ?.closest<HTMLElement>("[data-column-key]");
      if (!target || target.closest("[data-column-order-group]") !== group) return;
      const targetKey = target.dataset.columnKey as K;
      return keys.includes(targetKey) ? targetKey : undefined;
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", keydown);
      cleanup.current = null;
    };
    const move = (pointer: PointerEvent) => {
      if (pointer.pointerId !== event.pointerId) return;
      if (!moved && Math.hypot(pointer.clientX - x, pointer.clientY - y) < 5) return;
      moved = true;
      pointer.preventDefault();
      setOver(targetAt(pointer) ?? null);
    };
    const clearOnNativeClick = (clickEvent: globalThis.MouseEvent) => {
      window.removeEventListener("click", clearOnNativeClick, true);
      if (group.contains(clickEvent.target as Node)) {
        clickEvent.preventDefault();
        clickEvent.stopPropagation();
        suppressClick.current = false;
      }
    };
    const suppressReleaseClick = () => {
      suppressClick.current = true;
      window.addEventListener("click", clearOnNativeClick, true);
      window.setTimeout(() => {
        window.removeEventListener("click", clearOnNativeClick, true);
        suppressClick.current = false;
      }, 0);
    };
    const cancel = () => {
      stop();
      setOver(null);
      if (moved) {
        // Escape precedes pointerup by an arbitrary interval. Consume the release click,
        // and clear after pointerup so moving outside never leaks into the next click.
        suppressClick.current = true;
        window.addEventListener("click", clearOnNativeClick, true);
        const clearOnUp = () => {
          window.removeEventListener("pointerup", clearOnUp);
          window.setTimeout(() => {
            window.removeEventListener("click", clearOnNativeClick, true);
            suppressClick.current = false;
          }, 0);
        };
        window.addEventListener("pointerup", clearOnUp);
      }
    };
    const keydown = (keyboard: globalThis.KeyboardEvent) => {
      if (keyboard.key === "Escape") {
        keyboard.preventDefault();
        cancel();
      }
    };
    const finish = (pointer: PointerEvent) => {
      if (pointer.pointerId !== event.pointerId) return;
      stop();
      setOver(null);
      if (!moved) return;
      // A drag starting on a sortable label must not also change the row sort.
      suppressReleaseClick();
      const target = targetAt(pointer);
      if (target) onChange(moveColumn(keys, key, target));
    };
    cleanup.current = stop;
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", keydown);
  };
  const onClickCapture = (event: MouseEvent<HTMLElement>) => {
    if (!suppressClick.current) return;
    suppressClick.current = false;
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
    headerProps: (key: K) => ({
      "data-column-key": key,
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => onPointerDown(key, event),
      onClickCapture,
      style: { touchAction: "none", userSelect: "none" } as const,
    }),
    handleProps: (key: K) => ({ onKeyDown: (event: KeyboardEvent<HTMLElement>) => onKeyDown(key, event) }),
  };
}
