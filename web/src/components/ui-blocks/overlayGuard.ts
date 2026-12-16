/**
 * Issue #1641 浮层、键盘 Esc 优先级与焦点/滚动清理守卫：
 * 1. Esc 按键时按浮层层级从高到低关闭（modal > drawer > menu > popover > collapse），避免误关外层抽屉或弹窗。
 * 2. 统一关闭浮层时的焦点归还与 body 滚动锁定清理，防止“遮罩残留 / 滚动锁死”。
 */

import type { UiOverlayKind } from './index';

export interface EscCloseDecision {
  /** 应关闭的浮层层级；若返回 null 表示当前没有可响应 Esc 的浮层 */
  targetToClose: UiOverlayKind | null;
  /** 是否阻止外层容器继续处理该 Esc 事件 */
  stopPropagation: boolean;
}

const OVERLAY_CLOSE_ORDER: ReadonlyArray<UiOverlayKind> = [
  'modal',
  'drawer',
  'menu',
  'popover',
  'collapse',
];

export function resolveEscCloseDecision(activeLayers: ReadonlyArray<UiOverlayKind>): EscCloseDecision {
  for (const layer of OVERLAY_CLOSE_ORDER) {
    if (activeLayers.includes(layer)) {
      return {
        targetToClose: layer,
        stopPropagation: true,
      };
    }
  }
  return {
    targetToClose: null,
    stopPropagation: false,
  };
}

export interface OverlayCleanupAdapter {
  focusElement?: (el: HTMLElement | null | undefined) => void;
  unlockBodyScroll?: () => void;
}

export function cleanupOverlayReturnFocus(
  returnTarget: HTMLElement | null | undefined,
  adapter?: OverlayCleanupAdapter,
): void {
  if (adapter?.unlockBodyScroll) {
    adapter.unlockBodyScroll();
  } else if (typeof document !== 'undefined' && document.body) {
    document.body.style.removeProperty('overflow');
    document.body.removeAttribute('data-scroll-locked');
  }

  if (returnTarget && typeof returnTarget.focus === 'function') {
    if (adapter?.focusElement) {
      adapter.focusElement(returnTarget);
    } else {
      returnTarget.focus();
    }
  }
}
