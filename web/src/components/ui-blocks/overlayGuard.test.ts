import { describe, expect, it, vi } from 'vitest';
import { cleanupOverlayReturnFocus, resolveEscCloseDecision } from './overlayGuard';

describe('Issue #1641 overlay Esc priority and cleanup guard', () => {
  it('closes highest-priority active overlay layer first and stops propagation', () => {
    expect(resolveEscCloseDecision(['popover', 'drawer'])).toEqual({
      targetToClose: 'drawer',
      stopPropagation: true,
    });
    expect(resolveEscCloseDecision(['collapse', 'menu', 'popover'])).toEqual({
      targetToClose: 'menu',
      stopPropagation: true,
    });
    expect(resolveEscCloseDecision(['inline'])).toEqual({
      targetToClose: null,
      stopPropagation: false,
    });
  });

  it('invokes custom or default focus/scroll cleanup safely', () => {
    const focus = vi.fn();
    const unlockBodyScroll = vi.fn();
    cleanupOverlayReturnFocus({ focus } as unknown as HTMLElement, { unlockBodyScroll });
    expect(unlockBodyScroll).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledTimes(1);
  });
});
