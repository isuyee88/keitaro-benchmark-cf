// mantine-theme.ts —— #676 主题层：组件级 defaultProps 的单一真源。
// 让全应用统一的交互默认值（链接下划线、Badge 圆角、Modal 居中、Pagination/Tooltip 尺寸延迟、
// 供只读表格用的小型键值 Table 密度/描边）从这里下发，替代各页面各自 set border/hover/empty。
// 消费方：components/TcMantineProvider.tsx（每个懒加载页共享的 Mantine root）。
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
    Button: Button.extend({ defaultProps: { size: "sm", radius: "sm" } }),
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
