import { describe, expect, it } from 'vitest';
import { LogPageFrame } from './LogPageFrame';
import { DataViewGuard, LogToolbarHeader } from './LogViewShell';

describe('Issue #1641 ClickLog and ConversionLog frame exports', () => {
  it('exports LogPageFrame, LogToolbarHeader, and DataViewGuard components', () => {
    expect(typeof LogPageFrame).toBe('function');
    expect(typeof LogToolbarHeader).toBe('function');
    expect(typeof DataViewGuard).toBe('function');
  });
});
