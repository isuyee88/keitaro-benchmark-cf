import { createContext, useContext, useLayoutEffect, useRef, type RefObject } from "react";

export const DialogDepth = createContext(0);

/**
 * #1545 z-index 语义 token（与 styles.css `--z-*` 一一对应，单测断言等值；CSS 是运行时真源，这里是 Mantine 数值入参的同步值）。
 * 顺序固定：dropdown < popover < modal < modal-popover < toast。
 * 说明：Modal 本体按 depth 叠加（modal + depth * 10，沿用 310/320…），"modal-popover" 是
 * 浮在 Modal 之上的下拉/日期/帮助层（再按所在 Modal 的 depth 叠加，保证嵌套 Modal 内的 Popover 仍在上层）。
 */
export const Z_INDEX = {
  dropdown: 200,
  popover: 250,
  modal: 300,
  modalPopover: 350,
  toast: 400,
} as const;

/** Modal / dialog 层的 z-index 步进（同层内按注册顺序由 dialog-layer 栈决定 Escape 归属）。 */
const Z_INDEX_STEP = 10;

/** dialog 栈第 depth 层（1 起）的 z-index：--z-modal + depth * 10（保持既有 310/320… 数值）。 */
export function layerZIndex(depth: number): number {
  return Z_INDEX.modal + depth * Z_INDEX_STEP;
}

/**
 * 浮层（Popover/Combobox/MultiSelect/HelpTip）的 z-index：
 * 页面级用 --z-popover；位于 Modal（dialogDepth > 0）内时用 --z-modal-popover 叠加所在深度，始终高于该 Modal。
 */
export function popupZIndex(dialogDepth: number): number {
  return dialogDepth > 0 ? Z_INDEX.modalPopover + dialogDepth * Z_INDEX_STEP : Z_INDEX.popover;
}

/** 菜单/下拉（Menu、Select 列表）的 z-index：页面级用 --z-dropdown，Modal 内仍压在所在 Modal 之上。 */
export function dropdownZIndex(dialogDepth: number): number {
  return dialogDepth > 0 ? Z_INDEX.modalPopover + dialogDepth * Z_INDEX_STEP : Z_INDEX.dropdown;
}

/**
 * 嵌套 Mantine 浮层的「自行消费 Escape」标记选择器。
 * Mantine 的 Combobox/MultiSelect/Menu 等在展开时会在目标或浮层上打 `data-mantine-stop-propagation="true"`，
 * 语义是：本次 Escape 由该浮层自己关闭（先收下拉），不应关闭外层 Modal/Drawer 并丢弃草稿。
 */
export const NESTED_POPUP_STOP_PROPAGATION = '[data-mantine-stop-propagation="true"]';

/**
 * 判断 Escape 事件目标是否落在声明自行消费 Escape 的嵌套浮层内（目标自身或祖先带标记）。
 * 纯判定逻辑，供 useDialogLayer 在 capture 阶段让出 Escape；不依赖 DOM，单测直接覆盖决策。
 */
export function isNestedPopupTarget(target: unknown): boolean {
  if (target === null || target === undefined || typeof target !== "object") return false;
  const candidate = target as { closest?: (selector: string) => unknown };
  if (typeof candidate.closest !== "function") return false;
  return candidate.closest(NESTED_POPUP_STOP_PROPAGATION) != null;
}

/** 浮层关闭意图：进行中（mutation/save pending）→ 忽略；有未保存草稿 → 需确认；否则直接关闭。 */
export type CloseIntent = "ignore" | "confirm" | "close";
export function closeIntent(blocked: boolean, dirty = false): CloseIntent {
  if (blocked) return "ignore";
  return dirty ? "confirm" : "close";
}

/**
 * 一个栈条目。两类消费者共用同一个「弹层栈」：
 * - dialog：有自身容器，独占 Escape 与焦点（Tab 循环、焦点回收）；
 * - popup：浮动面板（Combobox 下拉、日期面板等），只截获 Escape，不做焦点管理。
 * 共用同一栈的原因：Escape 必须由**最上层**可交互层消费（WAI-ARIA / 嵌套弹层惯例），
 * 否则下层（例如整页编辑器）的 window capture 监听会抢走上层下拉的 Escape 并直接关闭编辑器。
 */
type Layer = { depth: number; element: RefObject<HTMLElement | null> | null };
let layers: Layer[] = [];
const layerListeners = new Set<() => void>();
const notifyLayerListeners = () => {
  for (const listener of layerListeners) listener();
};

/**
 * 栈规则（纯函数，单测覆盖）：注册即压栈；depth 越大越靠上；同 depth 时稳定排序保留注册顺序，
 * 即「后打开的浮层在上」——同层内不需要调用方自报优先级。
 */
export function pushLayer<T extends { depth: number }>(stack: readonly T[], layer: T): T[] {
  return [...stack, layer].sort((a, b) => a.depth - b.depth);
}

/** 最上层：唯一有权消费 Escape 的层。 */
export function topLayer<T>(stack: readonly T[]): T | undefined {
  return stack.at(-1);
}

/** 是否存在打开的 dialog 层（popup 层不算：它没有需要回收焦点的容器）。 */
export function hasActiveDialogLayer(): boolean {
  return layers.some((layer) => layer.element !== null);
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
    const layer: Layer = { depth, element };
    layers = pushLayer(layers, layer);
    notifyLayerListeners();
    const isTop = () => topLayer(layers) === layer;
    const focusFirst = () => {
      const dialog = element.current;
      if (dialog) (initialFocus?.current ?? focusable(dialog)[0] ?? dialog).focus();
    };
    const onKey = (event: KeyboardEvent) => {
      if (!isTop()) return;
      if (event.key === "Escape") {
        // 嵌套 Mantine 浮层（MultiSelect/Combobox 下拉等）已声明自行消费 Escape：
        // 让出给该浮层先收起下拉，不关闭整个 dialog（#1641 Step 4：避免 FilterDialog 草稿丢失）。
        if (isNestedPopupTarget(event.target)) return;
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
      // 栈顶可能还压着 popup 层（element === null）：焦点回收应回到最近的 dialog 容器。
      const parent = [...layers].reverse().find((candidate) => candidate.element !== null)?.element?.current;
      if (wasTop && trigger?.isConnected && (!parent || parent.contains(trigger))) trigger.focus();
    };
  }, [depth, element, initialFocus, active]);
  return { depth, zIndex: layerZIndex(depth) };
}

/**
 * 把打开中的浮动面板（如 Combobox 下拉）注册为 dialog 栈里的更高层：只要它是最上层，Escape 就由它消费
 * （收起下拉并还原选中值），下面的 dialog 层不得再抢（#1148：整页编辑器的 capture 级 Escape 会把用户直接带离页面）。
 * 与 useDialogLayer 的区别：不做焦点陷阱 / 焦点回收 / z-index，输入框焦点与下拉定位仍归调用方。
 */
export function useEscapeLayer(onEscape: () => void, active = true) {
  const depth = useContext(DialogDepth) + 1;
  const close = useRef(onEscape);
  useLayoutEffect(() => {
    close.current = onEscape;
  }, [onEscape]);
  useLayoutEffect(() => {
    if (!active) return;
    const layer: Layer = { depth, element: null };
    layers = pushLayer(layers, layer);
    notifyLayerListeners();
    const isTop = () => topLayer(layers) === layer;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !isTop()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      layers = layers.filter((candidate) => candidate !== layer);
      notifyLayerListeners();
      window.removeEventListener("keydown", onKey, true);
    };
  }, [depth, active]);
}
