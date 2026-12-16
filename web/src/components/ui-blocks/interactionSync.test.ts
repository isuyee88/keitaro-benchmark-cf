import { describe, expect, it } from 'vitest';
import {
  reconcileSelectedRecordId,
  resolveDataViewStateKind,
  shouldResetPageOnFilterChange,
} from './interactionSync';

describe('Issue #1641 Step 3-5 interaction sync helpers', () => {
  it('distinguishes loading, error, empty, and ready view states clearly', () => {
    expect(resolveDataViewStateKind({ isLoading: true, error: new Error('boom'), itemCount: 0 })).toBe(
      'loading',
    );
    expect(resolveDataViewStateKind({ isLoading: false, error: new Error('502'), itemCount: 0 })).toBe(
      'error',
    );
    expect(resolveDataViewStateKind({ isLoading: false, error: null, itemCount: 0 })).toBe('empty');
    expect(resolveDataViewStateKind({ isLoading: false, error: null, itemCount: 5 })).toBe('ready');
  });

  it('resets pagination only when filter signature changes', () => {
    expect(shouldResetPageOnFilterChange('range=7d&q=', 'range=30d&q=')).toBe(true);
    expect(shouldResetPageOnFilterChange('range=7d&q=', 'range=7d&q=')).toBe(false);
  });

  it('clears or preserves selected drawer record based on current list items', () => {
    const rows = [{ id: 'row-1' }, { id: 'row-2' }];
    expect(reconcileSelectedRecordId('row-2', rows)).toBe('row-2');
    expect(reconcileSelectedRecordId('row-9', rows)).toBeNull();
    expect(reconcileSelectedRecordId(null, rows)).toBeNull();
  });
});
