// mantine-theme.ts —— #676 主题层：组件级 defaultProps 的单一真源。
// 让全应用统一的交互默认值（链接下划线、Badge 圆角、Modal 居中、Pagination/Tooltip 尺寸延迟、
// 供只读表格用的小型键值 Table 密度/描边）从这里下发，替代各页面各自 set border/hover/empty。
// 消费方：components/TcMantineProvider.tsx（每个懒加载页共享的 Mantine root）。
// #881（Phase 1）设计 Token 三层化：本文件属「Component 层」——组件级映射的集中点之一，
// 与 styles.css 的 Component 层说明表、TcMantineProvider.tsx 的 Mantine CSS 变量 resolver 并列；
// 组件级色值一律经 Semantic（--tc-*）→ Base（--base-*）引用，不新增 hex 字面量。
// 基准缩放：`scale: 1` + styles.css `--mantine-scale: 1` + `--tc-font-*` 一道钉死 1rem=16px（1:1 口径）。
import {
  ActionIcon,
  Anchor,
  Badge,
  Button,
  Drawer,
  Menu,
  Modal,
  Pagination,
  Popover,
  ScrollArea,
  SegmentedControl,
  Select,
  Switch,
  Table,
  TextInput,
  Tooltip,
  createTheme,
} from "@mantine/core";

/**
 * #1543 + FE-P1b：Mantine Button 的动作意图（Button.extend 的 vars 优先于内置 variantColorResolver）。
 * 意图映射（业务页只传语义属性，不再叠写手写控件类）：
 * - primary：默认 filled（无 color）或 `variant="filled" color="green"` → --tc-primary + --tc-on-success
 *   （8.95:1），替代 accent 底白字（light 蓝 #1d94c4 仅 3.45:1）；hover/移动端 active 同步前景。
 * - secondary：`variant="default"` → --tc-surface/--tc-text/--tc-border（hover --tc-active）。
 * - danger 实底：`variant="filled" color="red"` → --tc-danger-filled + --tc-on-danger（6.47:1）。
 * - danger 柔和：`variant="light" color="red"` → --tc-danger-bg/--tc-danger-accent/--tc-danger。
 * - 其余 variant/color（如 subtle gray、light blue）保持 Mantine 语义，不改变无关设计。
 * 注意：secondary 与 danger 柔和作用于全应用所有对应 Mantine Button（含迁移前既有的
 * `variant="default"` 与 `light+red` 调用者）：dark 档 default 背景由 surface-muted 统一为
 * surface（与旧手写 secondary 一致），light+red 由 Mantine red 调色改为 tc danger 令牌。
 * token 值来自 styles.css（单一真源），对应用例见 action-intents.test.ts / token-contrast.test.ts。
 */
export function tcButtonVars(props: { color?: string; variant?: string }): { root: Record<string, string> } {
  const filled = !props.variant || props.variant === "filled";
  if (filled && props.color === "red") {
    return {
      root: {
        "--button-bg": "var(--tc-danger-filled)",
        "--button-hover": "color-mix(in srgb, var(--tc-danger-filled) 90%, black)",
        "--button-color": "var(--tc-on-danger)",
        "--button-hover-color": "var(--tc-on-danger)",
        "--button-bd": "1px solid var(--tc-danger-filled)",
      },
    };
  }
  if ((filled || props.variant === "action-primary") && (!props.color || props.color === "green")) {
    return {
      root: {
        "--button-bg": "var(--tc-primary)",
        "--button-hover": "color-mix(in srgb, var(--tc-primary) 96%, black)",
        "--button-color": "var(--tc-on-success)",
        "--button-hover-color": "var(--tc-on-success)",
        "--button-bd": "1px solid var(--tc-primary)",
      },
    };
  }
  if (props.variant === "default" && !props.color) {
    return {
      root: {
        "--button-bg": "var(--tc-surface)",
        "--button-color": "var(--tc-text)",
        "--button-bd": "1px solid var(--tc-border-strong)",
        "--button-hover": "var(--tc-active)",
        "--button-hover-color": "var(--tc-text)",
      },
    };
  }
  if (props.variant === "light" && props.color === "red") {
    return {
      root: {
        "--button-bg": "var(--tc-danger-bg)",
        "--button-color": "var(--tc-danger-accent)",
        "--button-bd": "1px solid var(--tc-danger)",
        // 90/10：hover 文本仍需 ≥4.5（85/15 在 light/soft 仅 4.38:1，见 token-contrast hover 用例）。
        "--button-hover": "color-mix(in srgb, var(--tc-danger-bg) 90%, var(--tc-danger))",
        "--button-hover-color": "var(--tc-danger-accent)",
      },
    };
  }
  return { root: {} };
}

/**
 * FE-P1b：ActionIcon 的语义色覆盖（与 Button 共用同一套 --tc-* 动作语义）。
 * - `variant="default"`：--tc-surface/--tc-text/--tc-border。
 * - `variant="light"|"default"` + `color="red"`：柔和危险（--tc-danger-bg/--tc-danger-accent/--tc-danger）。
 * - `subtle` 等保持 Mantine 默认（既有行内 subtle 图标按钮零影响）；既有 `variant="default"` 的
 *   图标按钮同步走 secondary 令牌（dark 档背景统一为 --tc-surface）。
 */
export function tcActionIconVars(props: { color?: string; variant?: string }): { root: Record<string, string> } {
  if ((props.variant === "light" || props.variant === "default") && props.color === "red") {
    return {
      root: {
        "--ai-bg": "var(--tc-danger-bg)",
        "--ai-color": "var(--tc-danger-accent)",
        "--ai-bd": "1px solid var(--tc-danger)",
        "--ai-hover": "color-mix(in srgb, var(--tc-danger-bg) 90%, var(--tc-danger))",
        "--ai-hover-color": "var(--tc-danger-accent)",
      },
    };
  }
  if (props.variant === "default" && !props.color) {
    return {
      root: {
        "--ai-bg": "var(--tc-surface)",
        "--ai-color": "var(--tc-text)",
        "--ai-bd": "1px solid var(--tc-border-strong)",
        "--ai-hover": "var(--tc-active)",
        "--ai-hover-color": "var(--tc-text)",
      },
    };
  }
  return { root: {} };
}

/**
 * #1651：Switch 与输入控件交互边框 / 开关状态对比度映射（全量走 --tc-* token，不写死 hex）。
 * - Switch：未选中态 track 边框使用 --tc-border-strong（>= 3.0:1），选中态使用 --tc-primary。
 * - TextInput / Select：default 变体边框收敛至 --tc-border-strong，focus 边框走 --tc-focus-ring。
 */
export function tcSwitchVars(): { root: Record<string, string> } {
  return {
    root: {
      "--switch-color": "var(--tc-primary)",
      "--switch-bg": "var(--tc-surface-muted2)",
      "--switch-off-bg": "var(--tc-surface-muted2)",
      "--switch-off-bd": "var(--tc-border-strong)",
      "--switch-thumb-bg": "var(--tc-surface)",
      "--switch-disabled-color": "var(--tc-surface-muted)",
    },
  };
}

export function tcInputVars(props: { variant?: string }): { wrapper: Record<string, string> } {
  if (!props.variant || props.variant === "default") {
    return {
      wrapper: {
        "--input-bd": "var(--tc-border-strong)",
        "--input-bg": "var(--tc-surface)",
        "--input-bd-focus": "var(--tc-focus-ring)",
      },
    };
  }
  return { wrapper: {} };
}

export const MANTINE_THEME = createTheme({
  fontFamily: "inherit",
  primaryColor: "blue",
  defaultRadius: "sm",
  scale: 1,
  components: {
    // EntityRefLink 与内联引用使用真实链接；hover 才给下划线（#677 的统一 Anchor 语义）。
    Anchor: Anchor.extend({ defaultProps: { underline: "hover" } }),
    // 状态徽标统一圆角（StatusBadge 渲染器）。
    Badge: Badge.extend({ defaultProps: { radius: "sm" } }),
    // FE-P1b：图标按钮语义（default / danger soft），其余 variant 保持 Mantine 默认。
    ActionIcon: ActionIcon.extend({ vars: (_theme, props) => tcActionIconVars(props) }),
    Button: Button.extend({
      defaultProps: { size: "sm", radius: "sm" },
      // #1543 + FE-P1b：primary/secondary/danger 走项目 AA 语义色；其余 variant 保持 Mantine 行为。
      vars: (_theme, props) => tcButtonVars(props),
    }),
    Select: Select.extend({
      defaultProps: { size: "sm", radius: "sm", checkIconPosition: "right" },
      vars: (_theme, props) => tcInputVars(props),
    }),
    Switch: Switch.extend({
      defaultProps: { size: "sm", withThumbIndicator: true },
      vars: () => tcSwitchVars(),
    }),
    TextInput: TextInput.extend({
      defaultProps: { size: "sm", radius: "sm" },
      vars: (_theme, props) => tcInputVars(props),
    }),
    SegmentedControl: SegmentedControl.extend({ defaultProps: { size: "xs", radius: "sm" } }),
    // #881 动效承载语义：统一 Operate 高频工作台短时长层级过渡（尊重 prefers-reduced-motion）。
    Modal: Modal.extend({
      defaultProps: {
        centered: true,
        overlayProps: { backgroundOpacity: 0.55 },
        transitionProps: { transition: "fade-up", duration: 160, timingFunction: "ease-out" },
      },
    }),
    Pagination: Pagination.extend({ defaultProps: { size: "sm" } }),
    ScrollArea: ScrollArea.extend({ defaultProps: { type: "auto", scrollbarSize: 10 } }),
    Drawer: Drawer.extend({
      defaultProps: {
        position: "right",
        overlayProps: { backgroundOpacity: 0.45 },
        transitionProps: { transition: "slide-left", duration: 160, timingFunction: "ease-out" },
      },
    }),
    Popover: Popover.extend({ defaultProps: { shadow: "md", radius: "sm", withinPortal: true } }),
    Menu: Menu.extend({ defaultProps: { shadow: "md", radius: "sm", withinPortal: true } }),
    Tooltip: Tooltip.extend({
      defaultProps: {
        openDelay: 400,
        position: "top",
        transitionProps: { transition: "fade", duration: 120 },
      },
    }),
    // 只读小型键值表（Settings/Maintenance/Integrations 等批量①）统一边框/描边/密度。
    Table: Table.extend({
      defaultProps: {
        striped: true,
        highlightOnHover: true,
        withTableBorder: true,
        withColumnBorders: true,
        verticalSpacing: "sm",
        horizontalSpacing: "md",
      },
    }),
  },
});

export type TcTheme = typeof MANTINE_THEME;
