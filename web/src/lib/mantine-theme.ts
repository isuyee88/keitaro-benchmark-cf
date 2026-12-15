// mantine-theme.ts —— #676 主题层：组件级 defaultProps 的单一真源。
// 让全应用统一的交互默认值（链接下划线、Badge 圆角、Modal 居中、Pagination/Tooltip 尺寸延迟、
// 供只读表格用的小型键值 Table 密度/描边）从这里下发，替代各页面各自 set border/hover/empty。
// 消费方：components/TcMantineProvider.tsx（每个懒加载页共享的 Mantine root）。
// #881（Phase 1）设计 Token 三层化：本文件属「Component 层」——组件级映射的集中点之一，
// 与 styles.css 的 Component 层说明表、TcMantineProvider.tsx 的 Mantine CSS 变量 resolver 并列；
// 组件级色值一律经 Semantic（--tc-*）→ Base（--base-*）引用，不新增 hex 字面量。
// 基准缩放：`scale: 1` + styles.css `--mantine-scale: 1` + `--tc-font-*` 一道钉死 1rem=16px（1:1 口径）。
import {
  Anchor,
  Badge,
  Button,
  Modal,
  Pagination,
  SegmentedControl,
  Select,
  Table,
  TextInput,
  Tooltip,
  createTheme,
} from "@mantine/core";

/**
 * #1543：Mantine Button 的语义色覆盖（Button.extend 的 vars 优先于内置 variantColorResolver）。
 * - 默认 filled（无 color prop）：项目主色绿 + 深前景（--tc-primary + --tc-on-success，8.95:1），
 *   替代 accent 底白字（light 蓝 #1d94c4 仅 3.45:1）；hover/移动端 active 同步前景，避免退回白字。
 * - `color="red"` 的 filled（危险确认）：--tc-danger-filled + --tc-on-danger（6.47:1）。
 * - 非 filled / 显式色系（如 color="blue"）保持 Mantine 语义，不改变无关设计。
 * token 值来自 styles.css（单一真源），对应用例见 token-contrast.test.ts。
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
  if (!props.color && (props.variant === "action-primary" || filled)) {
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
  return { root: {} };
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
    Button: Button.extend({
      defaultProps: { size: "sm", radius: "sm" },
      // #1543：默认 filled / danger filled 走项目 AA 语义色；其余 variant 保持 Mantine 行为。
      vars: (_theme, props) => tcButtonVars(props),
    }),
    Select: Select.extend({ defaultProps: { size: "sm", radius: "sm", checkIconPosition: "right" } }),
    TextInput: TextInput.extend({ defaultProps: { size: "sm", radius: "sm" } }),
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
