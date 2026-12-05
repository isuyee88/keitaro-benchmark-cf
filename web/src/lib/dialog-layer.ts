import { createContext, useContext, useLayoutEffect, useRef, type RefObject } from "react";

export const DialogDepth = createContext(0);
type Layer = { depth: number; element: RefObject<HTMLElement | null> };
let layers: Layer[] = [];
const layerListeners = new Set<() => void>();
const notifyLayerListeners = () => {
  for (const listener of layerListeners) listener();
};
export function hasActiveDialogLayer(): boolean {
  return layers.length > 0;
}
export function subscribeDialogLayers(listener: () => void): () => void {
  layerListeners.add(listener);
  return () => layerListeners.delete(listener);
}
const focusableSelector = "button, [href], input, select, textarea, [tabindex]";

function focusable(element: HTMLElement) {
  return Array.from(element.querySelectorAll<HTMLElement>(focusableSelector)).filter(
    (candidate) =>
      candidate.tabIndex >= 0 &&
      !candidate.matches(":disabled, [hidden]") &&
      candidate.getClientRects().length > 0 &&
      getComputedStyle(candidate).visibility !== "hidden",
  );
}

/** Only the top dialog owns Escape and keyboard focus, including children rendered in portals. */
export function useDialogLayer(
  element: RefObject<HTMLElement | null>,
  onClose: () => void,
  initialFocus?: RefObject<HTMLElement | null>,
  active = true,
) {
  const depth = useContext(DialogDepth) + 1;
  const close = useRef(onClose);
  useLayoutEffect(() => {
    close.current = onClose;
  }, [onClose]);
  useLayoutEffect(() => {
    if (!active) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const layer = { depth, element };
    layers = [...layers, layer].sort((a, b) => a.depth - b.depth);
    notifyLayerListeners();
    const isTop = () => layers.at(-1) === layer;
    const focusFirst = () => {
      const dialog = element.current;
      if (dialog) (initialFocus?.current ?? focusable(dialog)[0] ?? dialog).focus();
    };
    const onKey = (event: KeyboardEvent) => {
      if (!isTop()) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        close.current();
      } else if (event.key === "Tab" && element.current) {
        const items = focusable(element.current);
        const first = items[0];
        const last = items.at(-1);
        if (
          !first ||
          !element.current.contains(document.activeElement) ||
          (event.shiftKey ? document.activeElement === first : document.activeElement === last)
        ) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }
    };
    const onFocus = (event: FocusEvent) => {
      if (isTop() && element.current && !element.current.contains(event.target as Node)) focusFirst();
    };
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("focusin", onFocus);
    if (isTop()) focusFirst();
    return () => {
      const wasTop = isTop();
      layers = layers.filter((candidate) => candidate !== layer);
      notifyLayerListeners();
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("focusin", onFocus);
      const parent = layers.at(-1)?.element.current;
      if (wasTop && trigger?.isConnected && (!parent || parent.contains(trigger))) trigger.focus();
    };
  }, [depth, element, initialFocus, active]);
  return { depth, zIndex: 300 + depth * 10 };
}
