import { describe, expect, it } from 'vitest';
import {
  resolveUi1641OverlayPriority,
  UI_1641_BASELINE_CONTRACT,
} from './index';

describe('Issue #1641 Step 1 UI baseline contract', () => {
  it('exposes consistent toolbar, column picker icon, and create button baseline tokens', () => {
    expect(UI_1641_BASELINE_CONTRACT).toEqual({
      toolbarAlign: 'end',
      columnPickerIcon: 'columns',
      createButtonSize: 'sm',
    });
  });

  it('resolves active overlay priority deterministically from modal down to inline', () => {
    expect(resolveUi1641OverlayPriority(['inline', 'popover', 'drawer', 'modal'])).toBe('modal');
    expect(resolveUi1641OverlayPriority(['inline', 'menu', 'drawer'])).toBe('drawer');
    expect(resolveUi1641OverlayPriority(['inline', 'collapse'])).toBe('collapse');
    expect(resolveUi1641OverlayPriority([])).toBeNull();
  });
});
