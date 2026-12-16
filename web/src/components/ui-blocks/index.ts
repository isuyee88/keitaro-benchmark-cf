/**
 * Issue #1641 Step 1：Mantine UI 隔离层与主题基线导出点。
 * 用于承载从 mantinedev/ui.mantine.dev 移植并对齐当前 Mantine v9 主题令牌的区块与契约。
 */

export type UiOverlayKind = 'inline' | 'collapse' | 'popover' | 'menu' | 'drawer' | 'modal';

export interface StyleConsistencyContract {
  /** 工具栏主操作与自定义列控件对齐基准 */
  toolbarAlign: 'end';
  /** 自定义列控件统一图标标识 */
  columnPickerIcon: 'columns';
  /** 创建/新增按钮统一尺寸基准 */
  createButtonSize: 'sm';
}

export const UI_1641_BASELINE_CONTRACT: StyleConsistencyContract = {
  toolbarAlign: 'end',
  columnPickerIcon: 'columns',
  createButtonSize: 'sm',
};

export function resolveUi1641OverlayPriority(kinds: ReadonlyArray<UiOverlayKind>): UiOverlayKind | null {
  if (kinds.includes('modal')) return 'modal';
  if (kinds.includes('drawer')) return 'drawer';
  if (kinds.includes('menu')) return 'menu';
  if (kinds.includes('popover')) return 'popover';
  if (kinds.includes('collapse')) return 'collapse';
  if (kinds.includes('inline')) return 'inline';
  return null;
}
