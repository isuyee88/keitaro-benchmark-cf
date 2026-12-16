// 仓库单测用经典 JSX 变换（见 cursor-pager.test.ts 等），组件需显式引入 React。
import React, { type ReactNode } from "react";

// FE-P1a：共享页面标题行（page-title + 帮助链接 + 行内控件 + 右侧动作槽）。
// 布局契约：
// - 默认 `flex-wrap` 允许窄屏换行；`lg:flex-nowrap` 保证桌面单行（避免移动端横向溢出）。
// - 右侧动作槽统一 `ml-auto` 右对齐；无动作时不渲染空槽。
// - 标题始终是唯一的 `h1.page-title`（e2e 与设计系统审计依赖该选择器）。
// - 既有事实：`.page-title` 定义在 @layer 之外，`mb-0`/`mr-2` 等工具类需 `!` 前缀才能覆盖其
//   margin（如 Trends 的 `!mb-0`）；本组件默认 `mb-0` 与迁移前各页写法等价，不改变既有渲染。
// 仅收口标题行结构，不改变各页按钮/控件的既有样式方案（按钮语义收敛见 FE-P1b）。
const DEFAULT_HEADER_CLASS = "mb-5 flex flex-wrap items-center gap-x-4 gap-y-2 lg:flex-nowrap";
const DEFAULT_ACTIONS_CLASS = "ml-auto flex flex-wrap items-center justify-end gap-2";

export interface PageHeaderProps {
  title: ReactNode;
  /** 帮助链接/帮助菜单，紧跟标题之后。 */
  help?: ReactNode;
  /** 标题行内的中间控件（如 Trends 的粒度组），位于标题/帮助之后、右侧动作槽之前。 */
  children?: ReactNode;
  /** 右侧动作槽（主按钮、刷新、筛选、列设置等）。 */
  actions?: ReactNode;
  /** 覆盖整行布局类（如 Trends 的紧凑 mb-3 gap-2）。 */
  className?: string;
  /** 追加到 `page-title` 之后的标题类（如 `!mb-0 mr-2 shrink-0`）。 */
  titleClassName?: string;
  /** 覆盖右侧动作槽布局类（如 SettingsShell 的 gap-3）。 */
  actionsClassName?: string;
}

export default function PageHeader({
  title,
  help,
  children,
  actions,
  className,
  titleClassName,
  actionsClassName,
}: PageHeaderProps) {
  return (
    <header className={className ?? DEFAULT_HEADER_CLASS}>
      <h1 className={`page-title mb-0${titleClassName ? ` ${titleClassName}` : ""}`}>{title}</h1>
      {help}
      {children}
      {actions ? <div className={actionsClassName ?? DEFAULT_ACTIONS_CLASS}>{actions}</div> : null}
    </header>
  );
}
